// 로컬 런타임 서버. 127.0.0.1 전용. 화면(app/web)은 이 서버의 /api만 쓴다.
// - Host 헤더가 127.0.0.1/localhost가 아니면 거절한다 (DNS rebinding 방지).
// - 바꾸는 요청은 x-harness 헤더를 요구한다. 다른 출처의 페이지는 preflight 없이 이 헤더를 붙일 수 없다.
// - LLM 자격 증명은 이 프로세스에만 있고 화면으로 보내지 않는다.

import { existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isStage } from "./modules/plot/draft-flow.ts";
import { defaultConfig } from "./core/sample.ts";
import { Lab, LabError } from "./core/style/lab.ts";
import { VOICE_PRESETS } from "./core/style/voices.ts";
import { Engine, HttpError } from "./engine.ts";

const port = Number(process.env.HARNESS_PORT ?? 8787);
const WEB_BUILD = resolve(import.meta.dir, "../../web/build");
const DEV_ORIGINS = new Set(["http://localhost:5173", "http://127.0.0.1:5173"]);

const engine = new Engine();
// 문체 실험의 기록은 작품 폴더 옆의 따로 둔 폴더에 쌓는다 (커밋하지 않는다)
const lab = new Lab(resolve(process.env.HARNESS_LAB ?? `${engine.root}-lab`));

function hostOk(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
}
function originOk(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const self = `http://${req.headers.get("host")}`;
  return origin === self || DEV_ORIGINS.has(origin);
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "JSON 본문을 읽지 못했습니다");
  }
}

function sse(id: string, req: Request): Response {
  let unsub = () => {};
  const stream = new ReadableStream({
    start(ctrl) {
      const enc = new TextEncoder();
      const send = (data: unknown) => ctrl.enqueue(enc.encode(`data: ${JSON.stringify(data)}\n\n`));
      send({ type: "hello", running: engine.isRunning(id), history: engine.recent(id) });
      unsub = engine.subscribe(id, send);
      const ping = setInterval(() => ctrl.enqueue(enc.encode(": ping\n\n")), 15000);
      req.signal.addEventListener("abort", () => {
        clearInterval(ping);
        unsub();
        try {
          ctrl.close();
        } catch {}
      });
    },
    cancel() {
      unsub();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });
}

async function api(req: Request, url: URL): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent); // api 다음부터
  const m = req.method;
  const mutating = m !== "GET";
  if (mutating && req.headers.get("x-harness") !== "1") throw new HttpError(403, "x-harness 헤더가 필요합니다");

  if (parts[0] === "health") return json({ ok: true });
  if (parts[0] === "style" && parts[1] === "presets" && m === "GET") {
    return json(VOICE_PRESETS.map((v) => ({ id: v.id, label: v.label, description: v.description })));
  }
  if (parts[0] === "lab") return labApi(req, parts.slice(1));
  if (parts[0] !== "works") throw new HttpError(404, "없는 경로입니다");
  if (parts.length === 1) {
    if (m === "GET") return json(engine.listWorks());
    const b = await body<{ id: string; sample?: boolean; title?: string }>(req);
    engine.createWork(b.id, { sample: !!b.sample, title: b.title });
    return json({ id: b.id });
  }
  const id = parts[1]!;
  const rest = parts.slice(2);
  const r0 = rest[0];
  if (r0 === "draft") return draftApi(req, id, rest.slice(1));
  if (!r0) return json(engine.snapshot(id));
  if (r0 === "events" && m === "GET") {
    engine.open(id);
    return sse(id, req);
  }
  if (r0 === "bible") {
    if (rest[1] === "file") {
      const path = url.searchParams.get("path") ?? "";
      if (m === "GET") return json({ path, text: engine.readBible(id, path) });
      const b = await body<{ text: string }>(req);
      return json(engine.writeBible(id, path, b.text));
    }
    return json(engine.bibleFiles(id));
  }
  if (r0 === "outline") {
    if (m === "GET") return json({ text: engine.readOutline(id), updates: engine.outlineUpdateLog(id) });
    const b = await body<{ text: string; base?: string }>(req);
    engine.writeOutline(id, b.text, typeof b.base === "string" ? b.base : undefined);
    return json({ ok: true });
  }
  if (r0 === "config" && m === "PUT") {
    engine.setConfig(id, await body(req));
    return json({ ok: true });
  }
  if (!mutating) throw new HttpError(404, "없는 경로입니다");
  const b = await body<Record<string, any>>(req);
  switch (r0) {
    case "runs":
      if (rest[1] && rest[2] === "resume") return json(engine.resume(id, rest[1], b));
      return json(engine.start(id, b));
    case "stop":
      return json(engine.stop(id));
    case "reroll":
      return json(engine.reroll(id, b.node, b));
    case "rewind":
      engine.rewind(id, b.node);
      return json({ ok: true });
    case "choose":
      engine.choose(id, b.node);
      return json({ ok: true });
    case "edit":
      return json(engine.edit(id, b.node, String(b.body ?? "")));
    case "decide":
      if (!["approve", "reject", "edit"].includes(b.decision)) throw new HttpError(400, "decision이 맞지 않습니다");
      engine.decide(id, b.opId, b.decision, b.patch);
      return json({ ok: true });
    case "reextract":
      return json(engine.reextract(id, b.node, b));
    case "thread":
      engine.threadOp(id, b as Parameters<Engine["threadOp"]>[1]);
      return json({ ok: true });
    case "approve":
      engine.approve(id, b.kind, b.target, b.decision);
      return json({ ok: true });
    case "clear":
      engine.clearFinding(id, b.node, b.finding);
      return json({ ok: true });
    case "export":
      return json(engine.exportManuscript(id));
    case "import":
      return json(engine.importEdits(id));
  }
  throw new HttpError(404, "없는 경로입니다");
}

/** 작품 초안 만들기 (8부 6절, 12절). 단계 이름은 정해진 목록에서만 받는다 (파일 이름이 된다) */
async function draftApi(req: Request, id: string, rest: string[]): Promise<Response> {
  const m = req.method;
  if (!rest.length) {
    if (m === "GET") return json(engine.draftView(id));
    if (m === "POST") return json(engine.draftStart(id, await body(req)));
    throw new HttpError(405, "GET이나 POST만 받습니다");
  }
  if (rest[0] === "auto" && rest.length === 1 && m === "POST") return json(engine.draftAuto(id, await body(req)));
  if (rest[0] === "finalize" && rest.length === 1 && m === "POST") {
    const b = await body<{ autoApprove?: boolean }>(req).catch(() => ({}));
    return json(engine.draftFinalize(id, b));
  }
  // 초안 작업 하나 멈추기 (모두 멈추기는 /stop)
  if (rest[0] === "jobs" && rest[1] && rest[2] === "stop" && m === "POST") return json(engine.stop(id, rest[1]));
  if (rest[0] !== "stages" || !rest[1]) throw new HttpError(404, "없는 경로입니다");
  const stage = rest[1];
  if (!isStage(stage)) throw new HttpError(404, `없는 단계입니다: ${stage}`);
  const action = rest.slice(2).join("/");
  if (m === "PUT" && !action) return json(engine.draftEdit(id, stage, (await body<{ value: unknown }>(req)).value));
  if (m !== "POST") throw new HttpError(404, "없는 경로입니다");
  const b = await body<Record<string, any>>(req);
  switch (action) {
    case "generate":
      return json(engine.draftGenerate(id, stage, b));
    case "approve":
      return json(engine.draftApprove(id, stage));
    case "restore":
      return json(engine.draftRestore(id, stage, Number(b.index)));
    case "chat":
      return json(engine.draftChat(id, stage, b));
    case "chat/clear":
      return json(engine.draftClearChat(id, stage));
  }
  throw new HttpError(404, "없는 경로입니다");
}

/** 문체 실험 (core/style/lab.ts). 글 만들기(generate)는 실험에 적힌 모델을 부른다 */
async function labApi(req: Request, rest: string[]): Promise<Response> {
  const m = req.method;
  if (!rest.length) {
    if (m === "GET") {
      const o = lab.overview();
      return json({ ...o, defaults: { ...o.defaults, model: defaultConfig("").models.write } });
    }
    if (m === "POST") return json({ id: lab.create(await body(req)).id });
    throw new HttpError(405, "GET이나 POST만 받습니다");
  }
  const id = rest[0]!;
  const action = rest.slice(1).join("/");
  if (m === "GET" && !action) return json(lab.view(id));
  // 집계는 평가 화면의 응답과 따로 준다 (안마다 센 것이 던진 표와 나란히 있으면 좌우가 드러난다)
  if (m === "GET" && action === "summary") return json(lab.summary(id));
  if (m !== "POST") throw new HttpError(404, "없는 경로입니다");
  switch (action) {
    case "generate":
      return json(lab.start(id));
    case "stop":
      lab.stop(id);
      return json({ ok: true });
    case "vote":
      lab.vote(id, await body(req));
      return json({ ok: true });
  }
  throw new HttpError(404, "없는 경로입니다");
}

function staticFile(url: URL): Response {
  if (!existsSync(WEB_BUILD)) return new Response("화면이 빌드되지 않았습니다. app/web에서 bun run build 하거나 bun run dev로 여세요.", { status: 404 });
  let p = resolve(WEB_BUILD, `.${decodeURIComponent(url.pathname)}`);
  if (!p.startsWith(WEB_BUILD + sep) && p !== WEB_BUILD) return new Response("forbidden", { status: 403 });
  if (!existsSync(p) || statSync(p).isDirectory()) p = join(WEB_BUILD, "200.html"); // SPA fallback
  return new Response(Bun.file(p));
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  idleTimeout: 0,
  async fetch(req) {
    if (!hostOk(req)) return new Response("bad host", { status: 421 });
    if (!originOk(req)) return new Response("bad origin", { status: 403 });
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return staticFile(url);
    try {
      return await api(req, url);
    } catch (e) {
      if (e instanceof HttpError || e instanceof LabError) return json({ error: e.message }, e.status);
      const msg = e instanceof Error ? e.message : String(e);
      return json({ error: msg }, 500);
    }
  },
});

console.log(`HARNESS_READY http://127.0.0.1:${server.port} (작품 폴더: ${engine.root})`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    engine.closeAll();
    process.exit(0);
  });
}
