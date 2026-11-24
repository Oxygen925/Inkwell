import "./harness.ts";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBanned } from "./core/bible.ts";
import { rewriteTask } from "./core/assemble/recipes.ts";
import { runChecks } from "./core/style/engine.ts";
import { runScenes } from "./core/kernel/loop.ts";
import { buildOps } from "./modules/memory/extract.ts";
import { mockScript } from "./core/mock.ts";
import { initWork } from "./core/sample.ts";
import { reAddTags, stripTags } from "./core/speech.ts";
import { computeState } from "./core/kernel/state.ts";
import { Work } from "./core/store.ts";

function sampleWork(): { work: Work; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  initWork(join(dir, "w"), { sample: true });
  return { work: new Work(join(dir, "w")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("화자 표식", () => {
  test("떼고 다시 붙이면 원래 글", () => {
    const src = `도현이 말했다. [[강도현>한서윤]] "가자."\n\n[[한서윤>혼잣말]] "같은 글씨야."`;
    const s = stripTags(src, (n) => ({ 강도현: "d", 한서윤: "s" })[n]);
    expect(s.text).toBe(`도현이 말했다. "가자."\n\n"같은 글씨야."`);
    expect(s.speech[0]).toMatchObject({ speaker: "d", listeners: ["s"] });
    expect(s.speech[1]?.aside).toBe(true);
    expect(reAddTags(s.text, s.speech)).toBe(src);
  });
});

describe("코드 검사", () => {
  const base = { speech: [], leaks: [], names: new Map(), address: [], recent: [], allowLatin: new Set<string>(), finish: "complete" as const, overrides: {} };
  test("작가 금지 표현은 hard이고 치환이 있다. 같은 자리의 기본 목록은 버린다", () => {
    const banned = [...parseBanned("- 심장이 쿵쾅거렸다 => 가슴이 뛰었다"), { pattern: /심장이 쿵쾅/g, label: "x", by: "default" as const }];
    const f = runChecks({ ...base, text: "그때 심장이 쿵쾅거렸다.", banned });
    const hits = f.filter((x) => x.rule.startsWith("style.banned"));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ rule: "style.banned.author", severity: "hard", fix: { replace: "가슴이 뛰었다" } });
  });
});

describe("문단 재작성 지시", () => {
  test("바로 앞뒤 문단을 따로 보여 주고 이미 일어난 일을 다시 쓰지 말라고 한다", () => {
    const t = rewriteTask("차가 출발했다.", ["탑승 과정이 없다"], { prev: "그는 운전석에 탔다.", next: "와이퍼가 움직였다." });
    expect(t).toContain("# 바로 앞 문단 (고치지 않는다)\n그는 운전석에 탔다.");
    expect(t).toContain("# 바로 뒤 문단 (고치지 않는다)\n와이퍼가 움직였다.");
    expect(t).toContain("이미 일어난 일");
    expect(t).toContain("과업: rewrite");
    expect(rewriteTask("x", ["y"])).not.toContain("# 바로 앞 문단");
  });
});

describe("문단 구성", () => {
  const base = { speech: [], leaks: [], names: new Map(), address: [], recent: [], allowLatin: new Set<string>(), finish: "complete" as const, overrides: {} };
  const narr = (n: number) => Array.from({ length: n }, (_, i) => `문장 ${i}이다.`).join(" ");
  test("대사가 늘 혼자이고 서술 문단이 2~4문장으로 고르면 soft로 센다", () => {
    const paras: string[] = [];
    for (let i = 0; i < 8; i++) paras.push(`"대사 ${i}."`, narr(2 + (i % 3)));
    const r = runChecks({ ...base, text: paras.join("\n\n"), banned: [] }).filter((f) => f.rule === "style.paragraph");
    expect(r.map((f) => [f.sub, f.severity])).toEqual([["대사 단독 문단", "soft"], ["서술 문단 길이 고름", "soft"]]);
  });
  test("대사와 행동이 섞이고 문단 길이가 다양하면 내지 않는다", () => {
    const paras: string[] = [];
    for (let i = 0; i < 8; i++) paras.push(`나는 고개를 들었다. "대사 ${i}." 그가 웃었다.`, narr(i % 2 ? 1 : 6));
    expect(runChecks({ ...base, text: paras.join("\n\n"), banned: [] }).some((f) => f.rule === "style.paragraph")).toBe(false);
  });
});

describe("bible", () => {
  test("예제 bible을 읽는다", () => {
    const { work, cleanup } = sampleWork();
    try {
      const b = work.bible();
      expect(b.warnings).toEqual([]);
      expect(b.entities.map((e) => e.id)).toContain("ent_seoyun");
      expect(b.facts.find((f) => f.id === "ent_seoyun.현재 위치")?.category).toBe("state");
      expect(b.facts.find((f) => f.id === "ent_jeongho.실종")?.category).toBe("event");
      expect(b.facts.find((f) => f.id === "ent_jeongho.목격")?.audience).toEqual(["ent_jeongho"]);
      expect(b.address.find((a) => a.speaker === "ent_dohyun" && a.listener === "ent_seoyun")?.register).toBe("반말");
      expect(b.banned.filter((x) => x.by === "author")).toHaveLength(3);
      expect(b.rules).toHaveLength(3);
    } finally {
      cleanup();
    }
  });
});

describe("추출 연산", () => {
  test("고정 범주를 바꾸면 검토, 계약에 없는 새 인물도 검토. 그 인물에 관한 사실은 보류된다", () => {
    const { work, cleanup } = sampleWork();
    try {
      const view = computeState(work, work.bible(), work.path());
      const node = { id: "n_x", by: "model" as const, via: "run" as const, created: "", body: "서윤은 스물일곱 살이 되었다. 낯선 남자 박기철이 포구에 서 있었다." };
      const { ops } = buildOps(view, node, {
        entities: [{ name: "박기철", kind: "person", quote: "낯선 남자 박기철이 포구에 서 있었다" }],
        facts: [
          { subject: "한서윤", attr: "나이", value: "27세", category: "trait", replaces: null, quote: "서윤은 스물일곱 살이 되었다" },
          { subject: "박기철", attr: "현재 위치", value: "포구", category: "state", replaces: null, quote: "낯선 남자 박기철이 포구에 서 있었다" },
          { subject: "한서윤", attr: "기분", value: "불안", category: "state", replaces: null, quote: "본문에 없는 문장" },
        ],
      }, {}, [], { reviewNewPeople: true });
      // 게이트가 꺼져 있으면 새 인물도 자동이다 (분류표 행 3)
      const off = buildOps(view, node, { entities: [{ name: "박기철", kind: "person", quote: "낯선 남자 박기철이 포구에 서 있었다" }] }, {}, []);
      expect(off.ops[0]?.route).toBe("auto");
      expect(ops.map((o) => [o.op, o.route, o.reason])).toEqual([
        ["entity.add", "review", "new-entity"],
        ["fact.assert", "review", "conflict"],
        ["fact.assert", "auto", undefined],
      ]);
      // 보류: 인물이 결정되기 전에는 상태에도 대기열에도 없고, 인물을 승인하면 함께 들어간다
      work.addNode({ ...node, parent: "n_first" });
      work.addDelta({ node: "n_x", run: "t", ops, kind: "extract" });
      const path = work.path("n_x");
      let v = computeState(work, work.bible(), path);
      expect(v.queue.map((q) => q.reason).sort()).toEqual(["conflict", "new-entity"]);
      expect(v.facts.some((f) => f.attr === "현재 위치" && f.value === "포구")).toBe(false);
      work.addDecision({ opId: ops[0]!.opId, decision: "approve", at: "" });
      v = computeState(work, work.bible(), path);
      expect(v.facts.some((f) => f.attr === "현재 위치" && f.value === "포구")).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("수리 사다리와 검토 (mock 대본)", () => {
  test("검수 hard가 안 풀리면 재생성 후 표시하고 수용한다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.review = () =>
      JSON.stringify({
        must: [{ id: "m1", status: "missing" }],
        findings: [
          { rule: "contract.mustnot", quote: "그럼 아버지는 왜 거기를 적어 두셨을까요?", basis: ["n1"], message: "금지 사항을 건드렸다" },
          { rule: "fact.contradiction", quote: "본문에 없는 인용", basis: ["f1"], message: "버려져야 한다" },
        ],
      });
    try {
      const logs: string[] = [];
      const run = await runScenes(work, { count: 1, override: { backend: "mock", model: "mock" }, log: (l) => logs.push(l) });
      expect(run.status).toBe("done");
      const text = logs.join("\n");
      expect(text).toContain("[수리 2단]");
      expect(text).toContain("[수리 3단]");
      expect(text).toContain("버렸습니다");
      const flagged = work.marks().filter((m) => m.node === run.scenes[0] && m.kind === "flagged").map((m) => m.finding?.rule);
      expect(flagged.sort()).toEqual(["contract.must", "contract.mustnot"]);
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });

  test("장면 안 모순은 앞 문장도 초안에 있어야 인정되고 hard로 수리한다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.review = () =>
      JSON.stringify({
        must: [],
        findings: [
          { rule: "scene.continuity", quote: "두 사람은 도현의 작은 배에 올랐다", against: "포구에는 강도현이 먼저 와 있었다", message: "동선이 어긋난다" },
          { rule: "scene.continuity", quote: "두 사람은 도현의 작은 배에 올랐다", against: "본문에 없는 문장", message: "버려져야 한다" },
          { rule: "scene.continuity", quote: "두 사람은 도현의 작은 배에 올랐다", message: "앞 문장이 없어 버려져야 한다" },
        ],
      });
    try {
      const logs: string[] = [];
      await runScenes(work, { count: 1, override: { backend: "mock", model: "mock" }, log: (l) => logs.push(l) });
      const text = logs.join("\n");
      expect(text).toContain('! scene.continuity: 동선이 어긋난다 (앞에서: "포구에는 강도현이 먼저 와 있었다")');
      expect(text).toContain("검수 지적 2건을 인용·근거 검증에서 버렸습니다");
      expect(text).toMatch(/\[수리 2단\] 문단 \d+ 재작성 \(scene\.continuity\)/);
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });

  test("검수의 style.tell은 soft로 남고 종류마다 장면당 1건으로 문체 집계에 들어간다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.review = () =>
      JSON.stringify({
        must: [],
        findings: [
          { rule: "style.tell", type: "설명", quote: "두 사람은 도현의 작은 배에 올랐다", message: "뜻을 풀어 짚는다" },
          { rule: "style.tell", type: "설명", quote: "포구에는 강도현이 먼저 와 있었다", message: "같은 종류 둘째" },
          { rule: "style.tell", type: "문체", quote: "두 사람은 도현의 작은 배에 올랐다", message: "종류가 틀려 버려져야 한다" },
        ],
      });
    try {
      const logs: string[] = [];
      const run = await runScenes(work, { count: 1, override: { backend: "mock", model: "mock" }, log: (l) => logs.push(l) });
      expect(logs.join("\n")).toContain("검수 지적 1건을 인용·근거 검증에서 버렸습니다");
      const node = run.scenes[0]!;
      expect(work.marks().some((m) => m.node === node && m.finding?.rule === "style.tell")).toBe(false);
      expect(work.countNotes().find((n) => n.node === node)?.counts["style.tell/설명"]).toBe(1);
    } finally {
      delete mockScript.review;
      cleanup();
    }
  });

  test("검토 연산은 승인하면 hard 사실이 된다", async () => {
    const { work, cleanup } = sampleWork();
    mockScript.extract = () =>
      JSON.stringify({
        entities: [],
        facts: [{ subject: "한서윤", attr: "나이", value: "27세", category: "trait", replaces: null, quote: "두 사람은 도현의 작은 배에 올랐다" }],
      });
    try {
      await runScenes(work, { count: 1, override: { backend: "mock", model: "mock" }, log: () => {} });
      const before = computeState(work, work.bible(), work.path());
      const op = before.queue.find((o) => o.reason === "conflict");
      expect(op).toBeDefined();
      expect(before.facts.find((f) => f.id === "ent_seoyun.나이")?.value).toBe("26세");
      work.addDecision({ opId: op!.opId, decision: "approve", at: "" });
      const after = computeState(work, work.bible(), work.path());
      const age = after.facts.find((f) => f.subject === "ent_seoyun" && f.attr === "나이");
      expect(age).toMatchObject({ value: "27세", origin: "approved", authority: "hard" });
      expect(after.queue.some((o) => o.opId === op!.opId)).toBe(false);
    } finally {
      delete mockScript.extract;
      cleanup();
    }
  });
});

describe("장면 한 바퀴 (mock)", () => {
  test("기획부터 상태 갱신까지", async () => {
    const { work, cleanup } = sampleWork();
    try {
      const logs: string[] = [];
      const run = await runScenes(work, { count: 1, override: { backend: "mock", model: "mock" }, log: (l) => logs.push(l) });
      expect(run.status).toBe("done");
      expect(run.scenes).toHaveLength(1);
      const node = work.nodes().find((n) => n.id === run.scenes[0])!;
      expect(work.head()).toBe(node.id);
      expect(node.parent).toBe("n_first");
      // 작가 금지 표현과 이중 피동은 1단에서 고쳐졌다
      expect(node.body).not.toContain("심장이 쿵쾅거렸다");
      expect(node.body).toContain("가슴이 뛰었다");
      expect(node.body).not.toContain("보여졌다");
      expect(node.body).not.toContain("[[");
      expect(node.speech?.length).toBeGreaterThan(0);
      expect(work.marks().filter((m) => m.node === node.id && m.kind === "flagged")).toHaveLength(0);
      // 상태: 서윤의 현재 위치가 바뀌었다
      const view = computeState(work, work.bible(), work.path());
      expect(view.facts.find((f) => f.subject === "ent_seoyun" && f.attr === "현재 위치")?.value).toBe("섬 북쪽 암초 근처 배 위");
      expect(work.summaries().some((s) => s.node === node.id)).toBe(true);
      expect(work.countNotes().find((n) => n.node === node.id)?.counts["style.banned.author"]).toBe(1);
    } finally {
      cleanup();
    }
  });
});
