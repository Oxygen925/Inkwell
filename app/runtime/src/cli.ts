// 헤드리스 CLI. 서버 없이 같은 엔진을 쓴다. 서버가 그 작품을 열고 있으면 잠금 때문에 열리지 않는다.
// bun run cli <명령> <작품 id> [옵션]

import { join, resolve } from "node:path";
import { Engine, type StartOptions } from "./engine.ts";
import type { RoleModel } from "./core/types.ts";
import { formatBenchReport, runDraftBench } from "./modules/plot/draft-bench.ts";
import { measureBibleDir } from "./modules/plot/draft-lint.ts";

const USAGE = `사용법: bun run cli <명령> <작품 id> [옵션]

  init <id> [--sample]                 작품을 만든다 (app/works/<id>)
  draft-auto <id> --premise "..." [--finalize] [--scene] [--backend ...] [--model ...] [--effort ...] [--max-calls n]
  draft-lint <id>                      작품 bible/아웃라인의 1~2계층 정량 지표 출력
  draft-bench [--only id1,id2] [--no-scene] [--backend ...] [--model ...] [--effort ...] [--dir path]
  scene <id> [--count n] [--backend mock|siwc|openrouter] [--model m] [--effort e] [--max-calls n] [--direction "..."]
  resume <id> <runId>                  기다리거나 멈춘 실행을 이어 간다
  status <id>                          장면, 검토 대기, 최근 실행
  approve <id> contract|chapter|outline <target> [--reject]   (outline은 target을 생략하면 지금 내용)
  decide <id> <opId> approve|reject|edit [--value "고친 값"]
  reextract <id> <nodeId>              그 장면을 다시 추출한다 (결정은 같은 연산이면 유지)
  export <id> | import <id>`;

function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const n = argv[i + 1];
      if (n !== undefined && !n.startsWith("--")) {
        flags[a.slice(2)] = n;
        i++;
      } else flags[a.slice(2)] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

async function main() {
  const { pos, flags } = parse(process.argv.slice(2));
  const [cmd, id] = pos;
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  if (cmd === "draft-bench") {
    const benchDir = resolve(str("dir") ?? join(import.meta.dir, "../../../works-bench"));
    const only = str("only")?.split(",").map((s) => s.trim()).filter(Boolean);
    const report = await runDraftBench({
      root: benchDir,
      only,
      withScene: !flags["no-scene"],
      backend: str("backend") as RoleModel["backend"] | undefined,
      model: str("model"),
      effort: str("effort") as RoleModel["effort"],
      maxDraftCalls: str("max-calls") ? Number(str("max-calls")) : undefined,
    });
    console.log(formatBenchReport(report));
    return;
  }
  if (!cmd || !id) return console.log(USAGE);
  const engine = new Engine();
  const opts: StartOptions = {
    count: Number(str("count") ?? 1),
    direction: str("direction"),
    backend: str("backend") as RoleModel["backend"] | undefined,
    model: str("model"),
    effort: str("effort") as RoleModel["effort"],
    maxCalls: str("max-calls") ? Number(str("max-calls")) : undefined,
  };
  try {
    if (cmd === "init") {
      engine.createWork(id, { sample: !!flags.sample });
      return console.log(`만들었습니다: ${engine.root}\\${id}`);
    }
    if (cmd === "draft-lint") {
      const snap = engine.snapshot(id);
      const m = measureBibleDir(join(engine.root, id), { statusAttrs: snap.config.statusAttrs, factsPerEntity: snap.config.budget.factsPerEntity });
      return console.log(JSON.stringify(m, null, 2));
    }
    if (cmd === "draft-auto") {
      const premise = str("premise");
      if (premise) engine.draftStart(id, { premise, title: str("title"), genre: str("genre"), pov: str("pov") });
      engine.subscribe(id, (e) => {
        if (e.type === "setup.changed" && e.note) console.log(e.note);
        else if (e.type === "setup.failed") console.error(`실패: ${e.error}`);
      });
      engine.draftAuto(id, opts);
      await engine.wait(id);
      const view = engine.draftView(id);
      console.log(`문체 프리셋: ${view.voicePreset || "(없음)"} | 지표:`, JSON.stringify(view.metrics, null, 2));
      if (flags.finalize || flags.scene) {
        const fin = engine.draftFinalize(id, { autoApprove: true });
        if (!fin.ok) {
          console.error("확정 실패:", fin.problems.join("; "));
          process.exitCode = 1;
          return;
        }
        console.log(`확정 완료 (${fin.files.length}파일)`);
      }
      if (flags.scene) {
        engine.start(id, { ...opts, count: 1 });
        await engine.wait(id);
        const s = engine.snapshot(id);
        console.log(`첫 장면: ${s.scenes[0]?.body.length ?? 0}자 (상태: ${s.runs[0]?.status ?? "-"})`);
      }
      return;
    }
    const follow = async () => {
      engine.subscribe(id, (e) => {
        if (e.type === "log") console.log(e.text);
        else if (e.type === "llm.delta") process.stdout.write(e.text);
      });
      await engine.wait(id);
      const s = engine.snapshot(id);
      const r = s.runs[0];
      if (r) console.log(`\n실행 ${r.id}: ${r.status}${r.stopReason ? ` (${r.stopReason})` : ""}${r.gate ? ` 게이트 ${r.gate.kind} ${r.gate.target ?? ""}` : ""}`);
    };
    switch (cmd) {
      case "scene":
        engine.start(id, opts);
        return await follow();
      case "resume":
        engine.resume(id, pos[2]!, opts);
        return await follow();
      case "status": {
        const s = engine.snapshot(id);
        console.log(`${s.config.title}: 장면 ${s.scenes.length}개, 검토 대기 ${s.queue.length}, 현재 위치 ${s.head}`);
        for (const sc of s.scenes) console.log(`- ${sc.id} [${sc.chapter}] ${sc.by}${sc.flagged.length ? ` · 표시 ${sc.flagged.length}` : ""} ${sc.body.slice(0, 40).replace(/\n/g, " ")}…`);
        for (const q of s.queue) console.log(`  검토 ${q.opId} [${q.reason}] ${q.text}`);
        for (const r of s.runs.slice(0, 5)) console.log(`  실행 ${r.id}: ${r.status}${r.stopReason ? ` (${r.stopReason})` : ""} · 장면 ${r.scenes.length} · 호출 ${r.spent.calls}`);
        return;
      }
      case "approve": {
        const kind = pos[2] as "contract" | "chapter" | "outline";
        // 아웃라인은 대상을 생략하면 지금 내용으로 승인한다
        const target = pos[3] ?? (kind === "outline" ? engine.snapshot(id).outline.hash : undefined);
        if (!target) return console.log(USAGE);
        engine.approve(id, kind, target, flags.reject ? "reject" : "approve");
        return console.log("기록했습니다. resume으로 이어 가세요");
      }
      case "decide":
        engine.decide(id, pos[2]!, pos[3] as "approve" | "reject" | "edit", str("value") ? { value: str("value") } : undefined);
        return console.log("기록했습니다");
      case "reextract":
        engine.reextract(id, pos[2]!, opts);
        return await follow();
      case "export":
        return console.log(engine.exportManuscript(id));
      case "import":
        return console.log(engine.importEdits(id));
      default:
        console.log(USAGE);
    }
  } finally {
    engine.closeAll();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
