// 서사 상태 확장 (진술·지식·스레드·시계·편집 정합), 조립(예산·계단식 창·초과 재조립), 게이트·재주입·피드백·보존 테스트
import "./harness.ts";
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LLMError } from "./llm/types.ts";
import type { Ctx } from "./core/assemble/assemble.ts";
import { summaryZone } from "./modules/memory/summary.ts";
import { buildOps } from "./modules/memory/extract.ts";
import { readRun, runScenes, updateCoefficient } from "./core/kernel/loop.ts";
import { MOCK_SCENE, mockFinish, mockScript } from "./core/mock.ts";
import { initWork } from "./core/sample.ts";
import { stripTags } from "./core/speech.ts";
import { computeState, knows, threadRefs } from "./core/kernel/state.ts";
import { Work } from "./core/store.ts";
import { editNode, rewind } from "./core/tree.ts";
import type { Node, WorkConfig } from "./core/types.ts";

const MOCK = { backend: "mock" as const, model: "mock" };
type Cfg = Partial<Omit<WorkConfig, "gates">> & { gates?: Partial<WorkConfig["gates"]> };

function sampleWork(cfg: Cfg = {}): { work: Work; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  initWork(join(dir, "w"), { sample: true });
  const w = new Work(join(dir, "w"));
  w.saveConfig({ ...w.config, ...cfg, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false, ...cfg.gates } } as WorkConfig);
  return { work: new Work(join(dir, "w")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const run = (work: Work, extra: Partial<Parameters<typeof runScenes>[1]> = {}) => runScenes(work, { count: 1, override: MOCK, log: () => {}, ...extra });
const callsOf = (work: Work, runId: string) =>
  readFileSync(work.p("runs", runId, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { recipe: string; messages: { content: string }[]; assembly?: { blocks: { id: string; kept: boolean; why?: string }[]; zoneHash: string } });
const state = (work: Work) => computeState(work, work.bible(), work.path());

describe("예전 작품 호환", () => {
  test("예전 형식(가져온 변경분을 바꿔 적은 것, source 없는 사실)의 작품을 읽는다", () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-legacy-"));
    try {
      cpSync(join(import.meta.dir, "../test/fixtures/legacy"), dir, { recursive: true });
      const work = new Work(dir);
      expect(work.config.budget.contextLimit).toBe(128000);
      expect(work.config.gates.outline).toBe(false);
      const view = state(work);
      const scenes = work.path().filter((n) => n.body);
      expect(scenes.every((n) => view.extracted.has(n.id))).toBe(true);
      // 예전 사실은 서술·world로 읽힌다 (진술이나 고아가 아니다)
      expect(view.claims).toHaveLength(0);
      expect(view.queue.filter((q) => q.reason === "orphan")).toHaveLength(0);
      expect(view.facts.filter((f) => f.subject === "ent_seoyun" && f.attr === "현재 위치")).toHaveLength(1);
      const ctx: Ctx = { work, bible: work.bible(), view, path: work.path(), summaries: work.summaries() };
      expect(summaryZone(ctx).text).toContain("# 지난 이야기");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("진술과 지식", () => {
  test("대사 안의 진술은 모델이 서술이라 해도 claim이고, 화자 표식에서 화자를 찾는다", () => {
    const { work, cleanup } = sampleWork();
    try {
      const view = state(work);
      const s = stripTags(MOCK_SCENE, (n) => ({ 강도현: "ent_dohyun", 한서윤: "ent_seoyun" })[n]);
      const node: Node = { id: "n_x", by: "model", via: "run", created: "", body: s.text, speech: s.speech };
      const { ops } = buildOps(view, node, {
        facts: [{ subject: "강도현", attr: "7번 부표", value: "쓰지 않는 부표", category: "state", source: "narration", quote: "지금은 쓰지 않는 부표래" }],
      }, {}, []);
      const f = ops[0]!;
      expect(f.op === "fact.assert" && f.fact).toMatchObject({ standing: "claim", source: "speech", speaker: "ent_dohyun" });
      expect(f.route).toBe("auto");
    } finally {
      cleanup();
    }
  });

  test("추출 사실은 첫 근거 장면에 있던 인물만 안다. 출연 기록이 없으면 모두 안다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work);
      const view = state(work);
      const fact = view.facts.find((f) => f.subject === "ent_seoyun" && f.attr === "현재 위치")!;
      expect(knows(view, fact, "ent_seoyun")).toBe(true);
      expect(knows(view, fact, "ent_sunja")).toBe(false);
      expect(knows(view, { ...fact, validFrom: "n_none", evidence: { node: "n_none", quote: "" } }, "ent_sunja")).toBe(true);
      // 진술은 상태에 진술로 남는다
      expect(view.claims.some((c) => c.speaker === "ent_dohyun")).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("스레드와 이야기 시계", () => {
  test("추출이 줄기를 열고, 다음 계약이 번호로 지목하고, 모르는 번호는 뺀다. 작가가 내린 줄기는 추출을 가리지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work);
      let view = state(work);
      const [t1] = threadRefs(view);
      expect(t1?.thread.description).toContain("7번 부표");
      const logs: string[] = [];
      await run(work, { log: (l) => logs.push(l) });
      const c = work.contracts().pop()!;
      expect(c.threads?.move).toEqual([t1!.thread.id]);
      expect(logs.join("\n")).toContain("'t9'는 열린 줄기가 아니라");
      view = state(work);
      expect(view.threads.get(t1!.thread.id)?.status).toBe("advanced");
      // 작가 연산: 같은 노드에 붙어도 추출 변경분을 가리지 않는다
      const head = work.head()!;
      work.addDelta({ node: head, run: "user", kind: "manual", ops: [{ opId: "op_m", route: "auto", op: "thread.update", id: t1!.thread.id, status: "dropped" }] });
      view = state(work);
      expect(view.threads.get(t1!.thread.id)?.status).toBe("dropped");
      expect(view.extracted.has(head)).toBe(true);
      expect(view.presences.has(head)).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("시점: later는 타임라인 뒤에(되풀이되는 표지도 새 시점), 회상은 같은 표지의 기존 시점에. 앞선 새 시점은 검토", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work, { count: 2 });
      let view = state(work);
      // 첫 장면(따라잡기 추출)과 두 장면이 모두 later "다음 날 새벽": 시점 셋이 차례로 생긴다
      expect(view.moments.map((m) => m.label)).toEqual(["이야기의 시작", "다음 날 새벽", "다음 날 새벽", "다음 날 새벽"]);
      const scenes = work.path().filter((n) => n.body);
      expect(view.placement.get(scenes[1]!.id)).not.toBe(view.placement.get(scenes[2]!.id));
      mockScript.extract = () => JSON.stringify({ time: { label: "이야기의 시작", relation: "earlier", quote: "새벽 다섯 시" } });
      await run(work);
      view = state(work);
      const last = work.path().filter((n) => n.body).pop()!;
      expect(view.placement.get(last.id)).toBe("m_base");
      mockScript.extract = () => JSON.stringify({ time: { label: "열 살 무렵", relation: "earlier", quote: "새벽 다섯 시" } });
      await run(work);
      view = state(work);
      expect(view.queue.find((q) => q.reason === "time-placement")).toBeDefined();
    } finally {
      delete mockScript.extract;
      cleanup();
    }
  });

  test("계약에 없는 시간 도약은 soft로 잡는다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.plan = () => JSON.stringify({ gist: "g", cast: ["한서윤"], pov: "한서윤", must: ["서윤이 등대에 간다"], scenario: ["서윤이 등대에 간다"], time: { relation: "same" } });
    mockScript.write = () => `${MOCK_SCENE}\n\n이튿날 아침, 서윤은 다시 포구로 나갔다.`;
    try {
      const r = await run(work);
      const out = readFileSync(work.p("runs", r.id, "outputs.jsonl"), "utf8");
      expect(out).toContain("time.jump");
    } finally {
      delete mockScript.plan;
      delete mockScript.write;
      cleanup();
    }
  });
});

describe("편집 뒤 상태 정합", () => {
  test("가져온 변경분은 표식만 남기고 읽을 때 바꿔 읽는다. 고친 장면을 다시 추출해도 상태 사실이 겹치지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work, { count: 2 });
      const before = state(work);
      const path = work.path().filter((n) => n.body);
      editNode(work, path[1]!.id, "서윤은 혼자 포구로 내려갔다. 두 사람은 도현의 작은 배에 올랐다.");
      const carried = work.deltas().filter((d) => typeof d.carried === "object");
      expect(carried).toHaveLength(1);
      expect(carried[0]!.ops).toHaveLength(0);
      const after = state(work);
      const last = work.path().filter((n) => n.body)[2]!;
      // 다시 붙은 노드의 출연 기록은 새 노드 id로 읽힌다
      expect(after.presences.has(last.id)).toBe(true);
      expect(after.facts.filter((f) => f.attr === "현재 위치" && f.subject === "ent_seoyun")).toHaveLength(1);
      await run(work, { count: 0 }); // 고친 장면 추출
      const final = state(work);
      expect(final.facts.filter((f) => f.attr === "현재 위치" && f.subject === "ent_seoyun")).toHaveLength(1);
      expect(final.queue.filter((q) => q.reason === "orphan")).toHaveLength(0);
      expect(before.facts.length).toBeGreaterThan(0);
      expect(work.feedback().map((e) => e.kind)).toContain("edit");
    } finally {
      cleanup();
    }
  });

  test("고친 챕터의 챕터 요약은 stale로 가져오고, 따라잡기가 요약만 다시 만든다 (판정은 다시 하지 않는다)", async () => {
    const { work, cleanup } = sampleWork({ chapterMaxScenes: 2 });
    try {
      await run(work, { count: 2 });
      expect(work.judgeNotes()).toHaveLength(1);
      const path = work.path().filter((n) => n.body);
      editNode(work, path[0]!.id, "작가가 고친 첫 장면이다. 서윤은 등대에 있었다.");
      const stale = work.summaries().filter((s) => s.level === "chapter").pop()!;
      expect(stale.stale).toBe(true);
      const r = await run(work, { count: 0 });
      const recipes = callsOf(work, r.id).map((c) => c.recipe);
      expect(recipes).toContain("chapter-summary");
      expect(recipes).not.toContain("style-judge");
      expect(work.summaries().filter((s) => s.level === "chapter").pop()?.stale).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("바뀌지 않은 앞 장면을 다시 추출해도 상태가 같다 (줄기·사실·시점 id를 물려받는다)", async () => {
    const { work, cleanup } = sampleWork();
    const ser = () => {
      const v = state(work);
      return JSON.stringify({ f: v.facts.map((x) => [x.id, x.value]).sort(), c: v.claims.map((x) => x.id).sort(), t: [...v.threads.values()].map((t) => [t.id, t.status]), m: v.moments.map((m) => m.label), q: v.queue.length });
    };
    try {
      await run(work, { count: 3, maxCalls: 200 });
      const before = ser();
      const scenes = work.path().filter((n) => n.body);
      for (const n of [scenes[0]!, scenes[1]!]) {
        work.addMark({ node: n.id, kind: "reextract", by: "user", at: "" });
        await run(work, { count: 0 });
        expect(ser()).toBe(before);
      }
    } finally {
      cleanup();
    }
  });

  test("다시 추출하면 같은 연산은 예전 opId를 물려받아 결정이 유지된다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.extract = () => JSON.stringify({ facts: [{ subject: "한서윤", attr: "나이", value: "27세", category: "trait", quote: "두 사람은 도현의 작은 배에 올랐다" }] });
    try {
      await run(work);
      const q = state(work).queue.find((o) => o.reason === "conflict")!;
      work.addDecision({ opId: q.opId, decision: "edit", patch: { value: "28세" }, at: "" });
      expect(state(work).facts.find((f) => f.attr === "나이" && f.subject === "ent_seoyun")?.value).toBe("28세");
      work.addMark({ node: work.head()!, kind: "reextract", by: "user", at: "" });
      await run(work, { count: 0 });
      const after = state(work);
      expect(after.queue).toHaveLength(0);
      expect(after.facts.find((f) => f.attr === "나이" && f.subject === "ent_seoyun")?.value).toBe("28세");
    } finally {
      delete mockScript.extract;
      cleanup();
    }
  });
});

describe("조립", () => {
  test("예산이 작으면 낮은 블록부터 줄이거나 빼고 이유를 남긴다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      work.saveConfig({ ...work.config, budget: { ...work.config.budget, contextLimit: 6000, outputWrite: 3000, outputOther: 1000 } });
      const r = await run(work);
      const write = callsOf(work, r.id).find((c) => c.recipe === "write")!;
      const changed = write.assembly!.blocks.filter((b) => b.why);
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.every((b) => !b.kept || b.why!.includes("줄임"))).toBe(true);
      expect(write.assembly!.blocks.find((b) => b.id === "contract")?.kept).toBe(true);
      // 필수 블록만으로 넘치면 부르지 않고 overflow로 멈춘다
      work.saveConfig({ ...work.config, budget: { ...work.config.budget, contextLimit: 4000, outputWrite: 3500, outputOther: 1000 } });
      const r2 = await run(work);
      expect(r2.stopReason).toBe("overflow");
      expect(callsOf(work, r2.id).some((c) => c.recipe === "write")).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("요약 구역은 계단을 넘기 전까지 앞부분이 그대로이고, 넘으면 체크포인트를 남긴다", async () => {
    const { work, cleanup } = sampleWork({ chapterMaxScenes: 2 });
    try {
      work.saveConfig({ ...work.config, budget: { ...work.config.budget, summaryUpper: 200, summaryLower: 120 } });
      const r = await run(work, { count: 6, maxCalls: 200 });
      expect(r.status).toBe("done");
      const zones = callsOf(work, r.id).filter((c) => c.recipe === "write").map((c) => (c.messages[1]!.content.split("\n\n# 직전 장면")[0] ?? ""));
      // 연이은 두 조립에서 체크포인트가 없으면 앞 구역이 뒤 구역의 앞부분이다
      let prefix = 0;
      for (let i = 1; i < zones.length; i++) if (zones[i]!.startsWith(zones[i - 1]!)) prefix++;
      expect(prefix).toBeGreaterThan(0);
      expect(work.checkpoints().length).toBeGreaterThan(0);
      expect(zones.some((z) => z.includes("[챕터 ch1 요약]"))).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("한도 초과로 거절되면 줄여서 한 번 다시 부르고, 또 넘으면 overflow로 멈춘다. 429는 따로 멈춘다", async () => {
    const overflow = () => {
      throw new LLMError("context_length_exceeded: too long", { backend: "mock", code: "context_length_exceeded", retryable: false });
    };
    const { work, cleanup } = sampleWork();
    try {
      let n = 0;
      mockScript.write = (req) => (n++ === 0 ? overflow() : MOCK_SCENE) as string;
      const r = await run(work);
      expect(r.status).toBe("done");
      expect(callsOf(work, r.id).map((c) => c.recipe)).toContain("write-shrunk");
      mockScript.write = overflow as never;
      const r2 = await run(work);
      expect(r2.stopReason).toBe("overflow");
      mockScript.write = () => {
        throw new LLMError("limit", { backend: "mock", status: 429, retryable: false });
      };
      const r3 = await run(work);
      expect(r3.stopReason).toBe("backend-limit");
    } finally {
      delete mockScript.write;
      cleanup();
    }
  });

  test("글자당 토큰은 사용량으로 보정되고, mock 실행은 보정에 쓰지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      expect(work.tokensPerChar()).toBe(0.7);
      await run(work);
      expect(work.tokensPerChar()).toBe(0.7);
      updateCoefficient(work, { inputTokens: 500 }, 1000);
      expect(work.tokensPerChar()).toBe(0.66); // 0.7×0.8 + 0.5×0.2
    } finally {
      cleanup();
    }
  });

  test("이어 쓰기가 한도 초과로 거절되면 초안과 이어 쓰기 지시를 붙인 채 다시 조립한다", async () => {
    const { work, cleanup } = sampleWork();
    let n = 0;
    mockScript.write = () => "짧은 초안.";
    mockFinish.write = () => "incomplete"; // 이어 쓰기는 응답이 잘렸을 때만 돈다
    mockScript.continue = () => {
      if (n++ === 0) throw new LLMError("context_length_exceeded", { backend: "mock", code: "context_length_exceeded", retryable: false });
      return MOCK_SCENE;
    };
    try {
      const r = await run(work);
      const shrunk = callsOf(work, r.id).find((c) => c.recipe === "continue-shrunk")!;
      expect(shrunk).toBeDefined();
      expect(shrunk.messages.at(-2)!.content).toBe("짧은 초안.");
      expect(shrunk.messages.at(-1)!.content).toContain("과업: continue");
    } finally {
      delete mockScript.write;
      delete mockFinish.write;
      delete mockScript.continue;
      cleanup();
    }
  });

  test("static 구역에는 현행이 아닌 작가 설정과 상태 범주를 넣지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.extract = () => JSON.stringify({ facts: [{ subject: "한서윤", attr: "나이", value: "27세", category: "trait", quote: "두 사람은 도현의 작은 배에 올랐다" }] });
    try {
      await run(work);
      delete mockScript.extract;
      const q = state(work).queue.find((o) => o.reason === "conflict")!;
      work.addDecision({ opId: q.opId, decision: "approve", at: "" });
      // 직전 장면(원문 창)에서 나온 사실은 본문에 보이므로 빠진다. 한 장면 더 쓴 뒤의 조립을 본다
      const r = await run(work, { count: 2, maxCalls: 100 });
      const write = callsOf(work, r.id).filter((c) => c.recipe === "write").pop()!;
      expect(write.messages[0]!.content).not.toContain("나이: 26세");
      expect(write.messages[0]!.content).not.toContain("현재 위치:");
      expect(write.messages[1]!.content).toContain("27세");
    } finally {
      delete mockScript.extract;
      cleanup();
    }
  });
});

describe("게이트·재주입·피드백·보존", () => {
  test("아웃라인 게이트: 승인 전에는 기다리고, 내용이 바뀌면 다시 기다린다", async () => {
    const { work, cleanup } = sampleWork({ gates: { outline: true } });
    try {
      writeFileSync(work.p("plan", "outline.md"), "# 1장\n- 서윤이 부표를 찾는다\n", "utf8");
      const r = await run(work);
      expect(r.status).toBe("waiting");
      expect(r.gate?.kind).toBe("outline");
      expect(callsOf(work, r.id).map((c) => c.recipe)).not.toContain("plan"); // 따라잡기만 했다
      work.addApproval({ kind: "outline", target: r.gate!.target!, decision: "approve", at: "" });
      // 줄 끝 공백·CRLF만 바뀐 것은 같은 아웃라인이다
      writeFileSync(work.p("plan", "outline.md"), "# 1장\r\n- 서윤이 부표를 찾는다  \r\n", "utf8");
      expect((await run(work, { resume: readRun(work, r.id)! })).status).toBe("done");
      writeFileSync(work.p("plan", "outline.md"), "# 1장\n- 서윤이 부표를 찾고, 도현을 의심한다\n", "utf8");
      const r2 = await run(work);
      expect(r2.status).toBe("waiting");
      // 계약이 있는 장면의 리롤은 아웃라인을 읽지 않으므로 기다리지 않는다
      const r3 = await run(work, { reroll: work.path().filter((n) => n.body).pop()!.id });
      expect(r3.status).toBe("done");
    } finally {
      cleanup();
    }
  });

  test("voice.drift가 나온 인물의 설정을 다음 장면들에 다시 넣고, K장면 뒤에는 뺀다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.review = () =>
      JSON.stringify({ must: [{ id: "m1", status: "done" }], findings: [{ rule: "voice.drift", entity: "강도현", quote: "7번 부표는 섬 북쪽 암초 근처야", message: "도현답지 않게 수다스럽다" }] });
    try {
      await run(work);
      delete mockScript.review;
      expect(work.reinforceNotes()).toHaveLength(1);
      const r = await run(work);
      expect(callsOf(work, r.id).find((c) => c.recipe === "write")!.messages[1]!.content).toContain("# 인물 설정 다시 보기");
      work.saveConfig({ ...work.config, reinforce: { scenes: 1, maxChars: 1500 } });
      const r2 = await run(work);
      expect(callsOf(work, r2.id).find((c) => c.recipe === "write")!.messages[1]!.content).not.toContain("# 인물 설정 다시 보기");
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });

  test("스냅숏이 있어도 없을 때와 상태가 같다 (편집·리롤·결정 뒤에도)", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.extract = () =>
      JSON.stringify({
        facts: [
          { subject: "한서윤", attr: "현재 위치", value: `배 위 ${Math.random().toString(36).slice(2, 6)}`, category: "state", quote: "두 사람은 도현의 작은 배에 올랐다" },
          { subject: "한서윤", attr: "나이", value: "27세", category: "trait", quote: "두 사람은 도현의 작은 배에 올랐다" },
        ],
        presence: { cast: ["한서윤", "강도현"] },
      });
    const ser = (w: Work) => {
      const v = state(w);
      return JSON.stringify({
        e: [...v.entities.keys()].sort(), f: v.facts.map((x) => [x.id, x.value]).sort(), c: v.closed.map((x) => x.id).sort(),
        q: v.queue.map((x) => x.opId).sort(), x: [...v.extracted].sort(), t: [...v.threads.values()], m: v.moments, p: [...v.placement],
      });
    };
    const fresh = (w: Work) => {
      const plain = new Work(w.dir);
      plain.config = { ...plain.config, retention: { ...plain.config.retention, snapshotEvery: 0 } };
      return ser(plain);
    };
    try {
      work.saveConfig({ ...work.config, retention: { snapshotEvery: 2, keepRuns: 20 } });
      await run(work, { count: 4, maxCalls: 200 });
      const a = ser(work); // 스냅숏을 쓴다
      expect(existsSync(work.p("cache", "snapshots"))).toBe(true);
      expect(ser(work)).toBe(a); // 저장한 스냅숏에서 이어 계산
      expect(a).toBe(fresh(work));
      const q = state(work).queue[0]!;
      work.addDecision({ opId: q.opId, decision: "approve", at: "" });
      expect(ser(work)).toBe(fresh(work));
      const scenes = work.path().filter((n) => n.body);
      editNode(work, scenes[1]!.id, "서윤은 혼자 포구로 내려갔다. 두 사람은 도현의 작은 배에 올랐다.");
      expect(ser(work)).toBe(fresh(work));
      await run(work, { reroll: work.path().filter((n) => n.body)[2]!.id, maxCalls: 200 });
      expect(ser(work)).toBe(fresh(work));
    } finally {
      delete mockScript.extract;
      cleanup();
    }
  });

  test("오래된 실행은 호출 전문을 지운다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      work.saveConfig({ ...work.config, retention: { snapshotEvery: 20, keepRuns: 2 } });
      const r1 = await run(work);
      await run(work);
      await run(work);
      const calls = callsOf(work, r1.id);
      expect(calls.every((c) => c.messages.length === 0)).toBe(true);
      expect(readRun(work, r1.id)?.pruned).toBe(true);
      expect(existsSync(work.p("runs", r1.id, "run.json"))).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("시나리오와 길이 (2026-11-24)", () => {
  test("기획은 시나리오 없는 계약을 받지 않고 다시 받는다. 받은 단계는 계약과 집필·검수 지시에 실린다", async () => {
    const { work, cleanup } = sampleWork();
    // 첫 답만 시나리오가 없다. 두 번째부터는 mock의 기본 계약(시나리오 있음)
    mockScript.plan = () => {
      delete mockScript.plan;
      return JSON.stringify({ gist: "g", cast: ["한서윤"], pov: "한서윤", must: ["서윤이 등대에 간다"] });
    };
    try {
      const r = await run(work);
      expect(r.status).toBe("done");
      const calls = callsOf(work, r.id);
      const plans = calls.filter((c) => c.recipe === "plan");
      expect(plans).toHaveLength(2);
      expect(plans[1]!.messages.at(-1)!.content).toContain("scenario가 비었다");
      const contract = work.contracts().pop()!;
      expect(contract.scenario!.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
      expect(contract.length).toEqual({ target: 1500, max: 2500 });
      const write = calls.find((c) => c.recipe === "write")!.messages.at(-1)!.content;
      expect(write).toContain("시나리오 (이 순서로 일어난다):\n1. [s1] ");
      expect(write).toContain("계약의 시나리오 단계를 순서대로 빠짐없이");
      expect(write).toContain("길이: 목표 1500자, 최대 2500자");
      expect(calls.find((c) => c.recipe === "review")!.messages.at(-1)!.content).toContain(`"scenario": [{"id": "s1"`);
    } finally {
      delete mockScript.plan;
      cleanup();
    }
  });

  test("짧게 끝난 초안은 이어 쓰지 않고, 짧다는 검출도 내지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.write = () => `[[강도현>한서윤]] "7번 부표는 섬 북쪽 암초 근처야."`;
    try {
      const r = await run(work);
      expect(r.status).toBe("done");
      expect(callsOf(work, r.id).map((c) => c.recipe)).not.toContain("continue");
      expect(readFileSync(work.p("runs", r.id, "outputs.jsonl"), "utf8")).not.toContain("form.length");
    } finally {
      delete mockScript.write;
      cleanup();
    }
  });

  test("검수가 빠졌다고 한 시나리오 단계는 soft로 적고 수리하지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.review = () =>
      JSON.stringify({
        must: [{ id: "m1", status: "done", quote: "7번 부표는 섬 북쪽 암초 근처야" }],
        scenario: [{ id: "s1", status: "done" }, { id: "s2", status: "missing" }, { id: "s9", status: "missing" }],
        findings: [],
      });
    try {
      const r = await run(work);
      expect(r.status).toBe("done");
      const recipes = callsOf(work, r.id).map((c) => c.recipe);
      expect(recipes).not.toContain("rewrite");
      expect(recipes).not.toContain("regenerate");
      const found = readFileSync(work.p("runs", r.id, "outputs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { findings?: { rule: string; severity: string; basis?: { contract?: string[] } }[] })
        .flatMap((o) => o.findings ?? []).filter((f) => f.rule === "contract.scenario");
      // 계약에 없는 단계(s9)는 버린다
      expect(found.map((f) => [f.severity, f.basis?.contract?.[0]])).toEqual([["soft", "s2"]]);
      expect(work.marks().filter((m) => m.kind === "flagged")).toHaveLength(0);
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });
});

describe("시나리오로 돌아가기 (2026-11-24)", () => {
  const MUST = [{ id: "m1", status: "done", quote: "7번 부표는 섬 북쪽 암초 근처야" }];
  const flaw = (basis: string[]) => ({ rule: "scenario.flaw", quote: "두 사람은 도현의 작은 배에 올랐다", basis, message: "포구에 있던 두 사람이 설명 없이 배 위에 있다" });

  test("검수가 시나리오 단계의 오류를 지목하면 수리하지 않고 시나리오를 고쳐 쓴 뒤 다시 집필한다. 고친 계약은 게이트에서 다시 묻지 않는다", async () => {
    const { work, cleanup } = sampleWork({ gates: { contract: true } });
    let reviews = 0;
    mockScript.review = () => JSON.stringify({ must: MUST, findings: reviews++ === 0 ? [flaw(["s5"])] : [] });
    try {
      const waiting = await run(work);
      expect(waiting.gate?.kind).toBe("contract");
      const firstId = waiting.gate!.target!;
      work.addApproval({ kind: "contract", target: firstId, decision: "approve", at: "" });
      const r = await run(work, { resume: readRun(work, waiting.id)! });
      expect(r.status).toBe("done");
      const calls = callsOf(work, r.id);
      const recipes = calls.map((c) => c.recipe);
      expect(recipes.filter((x) => x === "plan")).toHaveLength(2);
      expect(recipes.filter((x) => x === "write")).toHaveLength(2);
      expect(recipes).not.toContain("rewrite");
      expect(recipes).not.toContain("regenerate");
      const replan = calls.filter((c) => c.recipe === "plan")[1]!.messages.at(-1)!.content;
      expect(replan).toContain("# 고칠 계약 (이 계약으로 쓴 초안에서 시나리오의 문제가 드러났다)");
      expect(replan).toContain(`- [s5] 포구에 있던 두 사람이 설명 없이 배 위에 있다 ("두 사람은 도현의 작은 배에 올랐다")`);
      expect(replan).toContain("위 '고칠 계약'을 고쳐서 다시 낸다");
      const revised = work.contracts().pop()!;
      expect(revised.revises).toBe(firstId);
      // 맡은 아웃라인 항목은 앞 계약에서 물려받는다 (고쳐 쓰는 기획에는 covers를 묻지 않는다)
      expect(revised.covers).toEqual([`서윤이 아버지의 일지에서 "7번 부표"를 발견한다. (완료)`]);
      expect(replan).not.toContain(`"covers"`);
      expect(work.approval("contract", revised.id)).toBe("approve");
      expect(work.node(r.scenes[0]!)!.contract).toBe(revised.id);
      expect(work.marks().filter((m) => m.kind === "flagged")).toHaveLength(0);
      // 버린 계약은 승인 기록이 남아 있어도 다시 쓰지 않는다: 같은 자리로 되감아 돌리면 새로 기획해 승인을 기다린다
      rewind(work, work.node(r.scenes[0]!)!.parent!);
      const again = await run(work);
      expect(again.gate?.kind).toBe("contract");
      expect([firstId, revised.id]).not.toContain(again.gate!.target!);
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });

  test("장면당 2번까지만 돌아간다. 그래도 남으면 수리해 보고 표시한 채 수용한다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.review = () => JSON.stringify({ must: MUST, findings: [flaw(["s5"])] });
    try {
      const r = await run(work);
      const recipes = callsOf(work, r.id).map((c) => c.recipe);
      expect(recipes.filter((x) => x === "plan")).toHaveLength(3);
      expect(recipes.filter((x) => x === "write")).toHaveLength(3);
      expect(recipes).toContain("regenerate");
      expect(r.scenes).toHaveLength(1);
      expect(work.marks().filter((m) => m.kind === "flagged").map((m) => m.finding?.rule)).toContain("scenario.flaw");
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });

  test("멈췄다 이어 가도 횟수는 장면 기준이다. 이미 두 번 고친 계약에서 시작하면 더 돌아가지 않는다", async () => {
    const { work, cleanup } = sampleWork({ gates: { contract: true } });
    mockScript.review = () => JSON.stringify({ must: MUST, findings: [flaw(["s5"])] });
    try {
      const waiting = await run(work);
      const first = work.contracts().pop()!;
      // 두 번 고친 뒤 집필 도중에 멈춘 상태를 만든다
      work.addApproval({ kind: "contract", target: first.id, decision: "approve", at: "" });
      work.addContract({ ...first, id: "c_rev1", revises: first.id });
      work.addApproval({ kind: "contract", target: "c_rev1", decision: "approve", at: "" });
      work.addContract({ ...first, id: "c_rev2", revises: "c_rev1" });
      work.addApproval({ kind: "contract", target: "c_rev2", decision: "approve", at: "" });
      const r = await run(work, { resume: readRun(work, waiting.id)! });
      expect(r.status).toBe("done");
      const recipes = callsOf(work, r.id).map((c) => c.recipe);
      expect(recipes.filter((x) => x === "plan")).toHaveLength(1);
      expect(recipes.filter((x) => x === "write")).toHaveLength(1);
      expect(work.node(r.scenes[0]!)!.contract).toBe("c_rev2");
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });

  test("단계 번호가 없는 지목은 버리고, 상한이 0이면 돌아가지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.review = () => JSON.stringify({ must: MUST, findings: [flaw([])] });
    try {
      const r = await run(work);
      expect(callsOf(work, r.id).map((c) => c.recipe).filter((x) => x === "plan")).toHaveLength(1);
      expect(work.marks().filter((m) => m.kind === "flagged")).toHaveLength(0);
      work.saveConfig({ ...work.config, limits: { ...work.config.limits, replanMax: 0 } });
      mockScript.review = () => JSON.stringify({ must: MUST, findings: [flaw(["s1"])] });
      const w2 = new Work(work.dir);
      const r2 = await run(w2);
      expect(callsOf(w2, r2.id).map((c) => c.recipe).filter((x) => x === "plan")).toHaveLength(1);
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });
});
