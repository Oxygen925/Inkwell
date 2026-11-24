// 아웃라인 진도: 항목 번호, 끝남 표시, 지난 장, 넘어온 항목 (2026-11-24). 실제 모델은 부르지 않는다.
import "../../harness.ts";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScenes } from "../../core/kernel/loop.ts";
import { mockScript } from "../../core/mock.ts";
import { initWork } from "../../core/sample.ts";
import { Work } from "../../core/store.ts";
import { editNode, rewind } from "../../core/tree.ts";
import type { WorkConfig } from "../../core/types.ts";
import { outlineProgress, outlineView } from "./outline.ts";

const MOCK = { backend: "mock" as const, model: "mock" };
const OUTLINE = `# 줄거리 뼈대
- 시작: 일지를 찾는다

# 1장 일지
- 서윤이 일지를 찾는다

# 2장 부표
- 도현이 부표의 위치를 찾는다
- 두 사람이 부표로 간다
- 백순자가 포구에서 두 사람을 지켜본다

# 3장 침묵
- 백순자가 입을 연다
`;

function sampleWork(outline: string, cfg: Partial<WorkConfig> = {}): { work: Work; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "harness-outline-"));
  initWork(join(dir, "w"), { sample: true });
  const w = new Work(join(dir, "w"));
  w.saveConfig({ ...w.config, ...cfg, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false } });
  writeFileSync(w.p("plan", "outline.md"), outline, "utf8");
  return { work: new Work(join(dir, "w")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const run = (work: Work, count = 1) => runScenes(work, { count, override: MOCK, log: () => {} });
const plansOf = (work: Work, runId: string) =>
  readFileSync(work.p("runs", runId, "calls.jsonl"), "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l) as { recipe: string; messages: { content: string }[] })
    .filter((c) => c.recipe === "plan").map((c) => c.messages.map((m) => m.content).join("\n"));

describe("아웃라인을 기획에 싣는 모양", () => {
  test("끝나지 않은 항목에 번호를 붙이고, 끝난 항목은 표시하고, 지난 장은 제목만 싣는다", () => {
    const v = outlineView(OUTLINE, "", "ch2", { done: new Set(["도현이 부표의 위치를 찾는다"]), untracked: new Set() });
    expect(v.text).toContain("- 시작: 일지를 찾는다");
    expect(v.text).toContain("# 1장 일지 (지난 장. 실제로 일어난 일은 요약을 따른다)");
    expect(v.text).toContain("- (끝남) 도현이 부표의 위치를 찾는다");
    expect(v.text).toContain("- [o2] 두 사람이 부표로 간다");
    expect(v.text).toContain("# 3장 침묵 (뒤 장. 제목만)");
    expect(v.text).not.toContain("백순자가 입을 연다");
    // 1장의 항목은 끝나지 않았으므로 넘어온다. 번호는 넘어온 것부터 붙는다
    expect(v.text).toContain("# 앞 장에서 넘어온 항목");
    expect(v.items).toEqual({ o1: "서윤이 일지를 찾는다", o2: "두 사람이 부표로 간다", o3: "백순자가 포구에서 두 사람을 지켜본다" });
    expect(v.carried).toBe(1);
    expect(v.text.indexOf("# 앞 장에서 넘어온 항목")).toBeLessThan(v.text.indexOf("# 2장 부표"));
  });

  test("기록 없는 장면이 낀 장: 지난 장이면 넘기지 않고, 지금 장이면 판단하라고 적는다", () => {
    const past = outlineView(OUTLINE, "", "ch2", { done: new Set(), untracked: new Set([1]) });
    expect(past.carried).toBe(0);
    expect(past.text).not.toContain("서윤이 일지를 찾는다");
    const cur = outlineView(OUTLINE, "", "ch2", { done: new Set(), untracked: new Set([2]) });
    expect(cur.text).toContain("# 2장 부표\n(이 장에는 맡은 항목을 적지 않은 장면이 있다.");
    expect(Object.keys(cur.items)).toHaveLength(4);
  });

  test("지금 장의 항목이 모두 끝났으면 allDone, 아웃라인의 끝을 넘어가면 넘어온 항목을 끝에 싣는다", () => {
    const done = new Set(["서윤이 일지를 찾는다", "도현이 부표의 위치를 찾는다", "두 사람이 부표로 간다", "백순자가 포구에서 두 사람을 지켜본다"]);
    const v = outlineView(OUTLINE, "", "ch2", { done, untracked: new Set() });
    expect(v.allDone).toBe(true);
    expect(v.items).toEqual({});
    const beyond = outlineView(OUTLINE, "# 반전과 결말\n- 결말", "ch4", { done, untracked: new Set() });
    expect(beyond.text).toContain("# 3장 침묵 (지난 장.");
    expect(beyond.text).toContain("- [o1] 백순자가 입을 연다");
    expect(beyond.text).toContain("- 결말");
    // 장 머리가 없는 아웃라인은 진도를 세지 않는다
    const free = outlineView("- 자유롭게 쓴 줄", "", "ch1");
    expect(free).toMatchObject({ text: "- 자유롭게 쓴 줄", items: {}, structured: false });
  });
});

describe("아웃라인 진도 (2026-11-24)", () => {
  test("장면이 수용되면 맡은 항목이 끝난다. 상한에서 닫힌 장의 남은 항목은 다음 장으로 넘어간다. 되감으면 진도도 돌아간다", async () => {
    // 1장은 작가가 쓴 장면(계약 없음)이 있어 기록 없는 장이다. 상한 2라 모델의 첫 장면이 1장을 닫는다
    const { work, cleanup } = sampleWork(OUTLINE, { chapterMaxScenes: 2 });
    try {
      const r1 = await run(work);
      expect(plansOf(work, r1.id)[0]).toContain("(이 장에는 맡은 항목을 적지 않은 장면이 있다.");
      // 2장 첫 장면: 1장의 남은 항목은 넘어오지 않는다(기록 없음). 첫 항목을 맡는다
      const r2 = await run(work);
      const p2 = plansOf(work, r2.id)[0]!;
      expect(p2).toContain("# 1장 일지 (지난 장.");
      expect(p2).not.toContain("# 앞 장에서 넘어온 항목");
      expect(p2).toContain("- [o1] 도현이 부표의 위치를 찾는다");
      expect(p2).toContain(`"covers": [`);
      expect(work.contracts().pop()!.covers).toEqual(["도현이 부표의 위치를 찾는다"]);
      // 2장 둘째 장면: 첫 항목은 끝남. 상한에 닿아 닫는다. 남은 항목은 넘긴다고 알린다
      const r3 = await run(work);
      const p3 = plansOf(work, r3.id)[0]!;
      expect(p3).toContain("- (끝남) 도현이 부표의 위치를 찾는다");
      expect(p3).toContain("- [o1] 두 사람이 부표로 간다");
      expect(p3).toContain("이 장면에 담지 못한 항목은 다음 챕터로 넘어간다");
      const c3 = work.contracts().pop()!;
      expect(c3).toMatchObject({ chapter: "ch2", closesChapter: true, covers: ["두 사람이 부표로 간다"] });
      // 3장 첫 장면: 2장에서 못 쓴 항목이 넘어온다
      const r4 = await run(work);
      const p4 = plansOf(work, r4.id)[0]!;
      expect(p4).toContain("# 앞 장에서 넘어온 항목");
      expect(p4).toContain("- [o1] 백순자가 포구에서 두 사람을 지켜본다");
      expect(p4).toContain("- [o2] 백순자가 입을 연다");
      expect(p4).not.toContain("두 사람이 부표로 간다");
      expect(work.contracts().pop()).toMatchObject({ chapter: "ch3", covers: ["백순자가 포구에서 두 사람을 지켜본다"] });
      // 작가가 앞 장면을 고쳐도 진도는 그대로다 (고친 장면과 그 뒤에 다시 붙은 장면이 계약을 물려받는다)
      const before = outlineProgress(work, work.path());
      editNode(work, work.path()[0]!.id, "작가가 고친 첫 장면이다. 서윤은 등대에 있었다.");
      const edited = outlineProgress(work, work.path());
      expect([...edited.done]).toEqual([...before.done]);
      expect([...edited.done]).toHaveLength(4);
      expect([...edited.untracked]).toEqual([1]);
      // 진도는 경로에서 계산한다: 2장 첫 장면 뒤로 되감으면 그 뒤에 끝난 항목이 다시 남는다
      rewind(work, work.path()[2]!.id);
      const back = outlineProgress(work, work.path());
      expect([...back.done]).toEqual(["서윤이 일지를 찾는다", "도현이 부표의 위치를 찾는다"]);
      expect([...back.untracked]).toEqual([1]);
    } finally {
      cleanup();
    }
  });

  test("기획이 맡은 항목을 적지 않으면 기록 없는 장면으로 둔다. 모르는 번호는 뺀다", async () => {
    const { work, cleanup } = sampleWork(OUTLINE.replace("# 1장 일지\n- 서윤이 일지를 찾는다\n\n", "").replace("# 2장", "# 1장").replace("# 3장", "# 2장"), { chapterMaxScenes: 6 });
    const base = {
      gist: "서윤과 도현이 부표를 확인한다", cast: ["한서윤", "강도현"], pov: "한서윤", introduces: [], must: ["두 사람이 부표의 위치를 확인한다"],
      scenario: ["서윤이 등대를 내려온다", "도현이 기록부를 건넨다"], mustNot: [], closesChapter: false,
    };
    try {
      mockScript.plan = () => JSON.stringify({ ...base, covers: ["o9", "[o2]"] });
      await run(work);
      expect(work.contracts().pop()!.covers).toEqual(["두 사람이 부표로 간다"]);
      mockScript.plan = () => JSON.stringify(base);
      await run(work);
      expect(work.contracts().pop()!.covers).toBeUndefined();
      delete mockScript.plan;
      const r = await run(work);
      const p = plansOf(work, r.id)[0]!;
      expect(p).toContain("(이 장에는 맡은 항목을 적지 않은 장면이 있다.");
      expect(p).toContain("- (끝남) 두 사람이 부표로 간다");
    } finally {
      delete mockScript.plan;
      cleanup();
    }
  });
});
