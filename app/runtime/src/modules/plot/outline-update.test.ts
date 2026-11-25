// 아웃라인 갱신 (2026-11-25): 챕터가 닫히면 뒤 장의 항목을 지금까지의 이야기에 맞춰 고치고 기록한다. 실제 모델은 부르지 않는다.
import "../../harness.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScenes } from "../../core/kernel/loop.ts";
import { mockScript } from "../../core/mock.ts";
import { initWork } from "../../core/sample.ts";
import { Work } from "../../core/store.ts";
import { editNode } from "../../core/tree.ts";
import type { WorkConfig } from "../../core/types.ts";
import { applyOutlineEdit, outlineChapters, outlineUpdateView, outlineView } from "./outline.ts";
import { outlineUpdates } from "./outline-update.ts";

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
작가가 적어 둔 메모 줄
- 백순자가 입을 연다
- 서윤이 순자의 말을 믿지 않는다

# 4장 귀환
- 도현이 섬을 떠난다
`;

function sampleWork(cfg: Partial<WorkConfig> = {}, gates: Partial<WorkConfig["gates"]> = {}): { work: Work; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "harness-outline-update-"));
  initWork(join(dir, "w"), { sample: true });
  const w = new Work(join(dir, "w"));
  w.saveConfig({ ...w.config, chapterMaxScenes: 2, ...cfg, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false, ...gates } });
  writeFileSync(w.p("plan", "outline.md"), OUTLINE, "utf8");
  return { work: new Work(join(dir, "w")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const logged: string[] = [];
const run = (work: Work, count = 1) => runScenes(work, { count, override: MOCK, log: (l) => logged.push(l) });
// 호출이 하나도 없는 실행은 calls.jsonl이 없다
const callsOf = (work: Work, runId: string, recipe: string) =>
  (existsSync(work.p("runs", runId, "calls.jsonl")) ? readFileSync(work.p("runs", runId, "calls.jsonl"), "utf8") : "").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l) as { recipe: string; messages: { content: string }[] })
    .filter((c) => c.recipe === recipe).map((c) => c.messages.map((m) => m.content).join("\n"));
const outline = (work: Work) => readFileSync(work.p("plan", "outline.md"), "utf8");

afterEach(() => {
  delete mockScript.outline;
});

describe("아웃라인 갱신을 줄에 끼워 넣기", () => {
  test("바꾸는 장의 항목만 갈고, 버리는 항목은 지난 장에서 그 줄만 지운다. 나머지 줄은 그대로다", () => {
    const next = applyOutlineEdit(OUTLINE, 2, { changes: [{ chapter: 3, items: ["순자가 먼저 찾아온다"] }], drops: ["백순자가 포구에서 두 사람을 지켜본다"] });
    expect(next).toBe(
      OUTLINE.replace("- 백순자가 포구에서 두 사람을 지켜본다\n", "").replace("- 백순자가 입을 연다\n- 서윤이 순자의 말을 믿지 않는다", "- 순자가 먼저 찾아온다"),
    );
    expect(next).toContain("작가가 적어 둔 메모 줄\n- 순자가 먼저 찾아온다\n\n# 4장 귀환\n- 도현이 섬을 떠난다\n");
    expect(applyOutlineEdit(OUTLINE, 2, { changes: [], drops: [] })).toBe(OUTLINE);
    // 버리는 것은 지난 장의 줄만이다
    expect(applyOutlineEdit(OUTLINE, 1, { changes: [], drops: ["두 사람이 부표로 간다"] })).toBe(OUTLINE);
  });

  test("장 머리가 아닌 머리 아래의 줄은 항목이 아니다: 번호가 붙지 않고, 갱신이 지우지 않는다", () => {
    const withMemo = `${OUTLINE}\n# 메모\n- 작가가 적어 둔 줄\n`;
    // 4장의 항목을 갈아도 메모는 그대로다
    expect(applyOutlineEdit(withMemo, 2, { changes: [{ chapter: 4, items: ["도현이 섬에 남는다"] }], drops: [] })).toBe(withMemo.replace("- 도현이 섬을 떠난다", "- 도현이 섬에 남는다"));
    expect(outlineChapters(withMemo).chapters.find((c) => c.num === 4)!.items.map((x) => x.text)).toEqual(["도현이 섬을 떠난다"]);
    // 기획에서는 그 장에 딸린 글로 그대로 싣고 번호를 붙이지 않는다. 다음 장으로 넘기지도 않는다
    const v = outlineView(withMemo, "", "ch4");
    expect(v.text).toContain("# 메모\n- 작가가 적어 둔 줄");
    expect(Object.values(v.items)).not.toContain("작가가 적어 둔 줄");
    expect(Object.values(outlineView(withMemo, "", "ch5", { done: new Set(["도현이 섬을 떠난다"]), untracked: new Set() }).items)).not.toContain("작가가 적어 둔 줄");
  });

  test("갱신 호출에 보여 주는 아웃라인: 지난 장은 제목만, 뒤 장은 항목까지, 끝나지 않은 항목은 번호를 붙여 따로", () => {
    const v = outlineUpdateView(OUTLINE, 2, new Set([3, 4]), { done: new Set(["도현이 부표의 위치를 찾는다", "두 사람이 부표로 간다"]), untracked: new Set([1]) });
    expect(v.leftover).toEqual({ x1: "백순자가 포구에서 두 사람을 지켜본다" });
    expect(v.text).toContain("# 2장 부표 (지난 장)\n\n# 지난 장에서 끝나지 않은 항목");
    expect(v.text).toContain("# 3장 침묵 (고칠 수 있다)\n- 백순자가 입을 연다\n- 서윤이 순자의 말을 믿지 않는다");
    expect(v.text).toContain("# 4장 귀환 (고칠 수 있다)\n- 도현이 섬을 떠난다");
    expect(v.text).not.toContain("두 사람이 부표로 간다");
  });
});

describe("아웃라인 갱신 (2026-11-25)", () => {
  test("챕터가 닫히면 뒤 장의 항목을 고쳐 적용하고 기록한다. 고칠 수 없는 장과 모르는 번호는 뺀다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      // 1장 닫힘(작가 장면 + 모델 장면 1개): 기본 mock은 고칠 것이 없다고 답한다
      const r1 = await run(work);
      const u1 = callsOf(work, r1.id, "outline-update");
      expect(u1).toHaveLength(1);
      // 방금 닫힌 장의 마지막 장면까지 지난 이야기에 실린다. 뒤 장의 본문과 고칠 수 있다는 표시가 실린다
      expect(u1[0]).toContain("# 지난 이야기");
      expect(u1[0]).toContain("- 장면 2");
      expect(u1[0]).toContain("# 2장 부표 (고칠 수 있다)\n- 도현이 부표의 위치를 찾는다");
      expect(u1[0]).toContain("ch1가 방금 닫혔다");
      expect(u1[0]).not.toContain(`"dropped"`);
      expect(outline(work)).toBe(OUTLINE);
      expect(outlineUpdates(work).map((u) => u.status)).toEqual(["unchanged"]);

      // 2장: 첫 장면, 그리고 닫는 장면에서 3장을 고치고 넘어온 항목을 버린다
      await run(work);
      mockScript.outline = () =>
        JSON.stringify({
          changes: [
            { chapter: 3, items: ["- 순자가 먼저 등대로 찾아온다", "서윤이  순자의 말을 믿지 않는다"], reason: "순자가 이미 부표에서 두 사람을 보았다" },
            { chapter: 2, items: ["지난 장을 고친다"], reason: "고칠 수 없는 장" },
            { chapter: 4, items: ["도현이 섬을 떠난다"], reason: "그대로인 장" },
          ],
          dropped: [{ item: "[x1]", reason: "부표에서 이미 마주쳤다" }, { item: "x9", reason: "없는 번호" }],
          warnings: ["순자가 일찍 알게 되어 결말의 고백이 약해진다"],
        });
      const r3 = await run(work);
      const u3 = callsOf(work, r3.id, "outline-update")[0]!;
      expect(u3).toContain("- [x1] 백순자가 포구에서 두 사람을 지켜본다");
      expect(u3).toContain(`"dropped"`);
      expect(u3).toContain("# 3장 침묵 (고칠 수 있다)");
      expect(outline(work)).toBe(
        OUTLINE.replace("- 백순자가 포구에서 두 사람을 지켜본다\n", "").replace("- 백순자가 입을 연다\n- 서윤이 순자의 말을 믿지 않는다", "- 순자가 먼저 등대로 찾아온다\n- 서윤이 순자의 말을 믿지 않는다"),
      );
      const rec = outlineUpdates(work).pop()!;
      expect(rec).toMatchObject({
        status: "changed", chapter: "ch2", before: OUTLINE,
        changes: [{ chapter: 3, before: ["백순자가 입을 연다", "서윤이 순자의 말을 믿지 않는다"], after: ["순자가 먼저 등대로 찾아온다", "서윤이 순자의 말을 믿지 않는다"], reason: "순자가 이미 부표에서 두 사람을 보았다" }],
        dropped: [{ item: "백순자가 포구에서 두 사람을 지켜본다", reason: "부표에서 이미 마주쳤다" }],
        warnings: ["순자가 일찍 알게 되어 결말의 고백이 약해진다"],
      });
      expect(logged.join("\n")).toContain("3장: 항목 2개 → 2개 (순자가 이미 부표에서 두 사람을 보았다)");

      // 3장의 기획은 고친 아웃라인을 본다. 버린 항목은 넘어오지 않는다
      delete mockScript.outline;
      const r4 = await run(work);
      const p4 = callsOf(work, r4.id, "plan")[0]!;
      expect(p4).toContain("- [o1] 순자가 먼저 등대로 찾아온다");
      expect(p4).not.toContain("# 앞 장에서 넘어온 항목");
      // 같은 닫힘에 다시 부르지 않는다
      expect(callsOf(work, r4.id, "outline-update")).toHaveLength(0);
      expect(outlineUpdates(work)).toHaveLength(2);
    } finally {
      cleanup();
    }
  });

  test("답을 읽지 못해도 기록하고 다시 부르지 않는다. 끊긴 갱신은 따라잡기에서 돈다. 설정에서 끄면 돌지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      mockScript.outline = () => "고칠 것을 정하지 못했습니다";
      await run(work);
      expect(outline(work)).toBe(OUTLINE);
      expect(outlineUpdates(work).map((u) => [u.status, u.note])).toEqual([["failed", "JSON을 읽지 못했다"]]);
      const again = await run(work, 0);
      expect(callsOf(work, again.id, "outline-update")).toHaveLength(0);

      // 갱신 호출이 끊겨 기록이 없는 상태를 만든다: 따라잡기만 돌려도 갱신한다
      writeFileSync(work.p("plan", "outline-updates.jsonl"), "", "utf8");
      mockScript.outline = () => JSON.stringify({ changes: [{ chapter: 4, items: ["도현이 섬에 남는다"], reason: "도현이 떠날 까닭이 없어졌다" }] });
      const caught = await run(work, 0);
      expect(callsOf(work, caught.id, "outline-update")).toHaveLength(1);
      expect(outline(work)).toBe(OUTLINE.replace("- 도현이 섬을 떠난다", "- 도현이 섬에 남는다"));

      // 끄면 다음 닫힘에서 부르지 않는다
      work.saveConfig({ ...work.config, outlineUpdate: false });
      const off = new Work(work.dir);
      const r = await run(off, 2);
      expect(off.contracts().pop()!.closesChapter).toBe(true);
      expect(callsOf(off, r.id, "outline-update")).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  test("쓰기 시작한 장은 고치지 않는다. 옛 장의 장면을 고친 뒤에 돌려도 아웃라인은 그대로다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work, 4); // 1장 닫힘, 2장 두 장면(닫힘), 3장 첫 장면
      expect(outlineUpdates(work)).toHaveLength(2);
      const before = outline(work);
      mockScript.outline = () => JSON.stringify({ changes: [{ chapter: 3, items: ["쓰는 중인 장을 고친다"], reason: "고치면 안 된다" }, { chapter: 4, items: ["뒤 장을 고친다"], reason: "옛 장을 다시 마무리했다" }] });
      editNode(work, work.path()[0]!.id, "작가가 고친 첫 장면이다. 서윤은 등대에 있었다.");
      await run(work, 0);
      expect(outline(work)).toBe(before);
      expect(outlineUpdates(work)).toHaveLength(2);

      // 갱신 기록이 없어도 마찬가지다: 1장의 챕터 요약을 지워 따라잡기가 1장을 다시 마무리하게 한다.
      // 닫는 장면이 경로의 마지막 장면이 아니므로 갱신은 돌지 않는다 (돌면 4장이 바뀐다)
      writeFileSync(work.p("plan", "outline-updates.jsonl"), "", "utf8");
      const sums = work.p("memory", "summaries.jsonl");
      const kept = readFileSync(sums, "utf8").split("\n").filter(Boolean).filter((l) => !(JSON.parse(l).level === "chapter" && JSON.parse(l).chapter === "ch1"));
      writeFileSync(sums, `${kept.join("\n")}\n`, "utf8");
      const again = await run(new Work(work.dir), 0);
      expect(callsOf(work, again.id, "chapter-summary")).toHaveLength(1);
      expect(callsOf(work, again.id, "outline-update")).toHaveLength(0);
      expect(outline(work)).toBe(before);
    } finally {
      cleanup();
    }
  });

  test("아웃라인 승인 게이트가 켜져 있어도 멈추지 않는다: 바꾸기 전의 판이 승인되어 있으면 새 판도 승인으로 적는다", async () => {
    const { work, cleanup } = sampleWork({}, { outline: true });
    try {
      const waiting = await run(work);
      expect(waiting.gate?.kind).toBe("outline");
      work.addApproval({ kind: "outline", target: work.outlineHash()!, decision: "approve", at: "" });
      mockScript.outline = () => JSON.stringify({ changes: [{ chapter: 4, items: ["도현이 섬에 남는다"], reason: "도현이 떠날 까닭이 없어졌다" }] });
      const first = work.outlineHash();
      const r = await run(work, 2);
      expect(r.status).toBe("done");
      expect(r.scenes).toHaveLength(2);
      expect(work.outlineHash()).not.toBe(first);
      expect(work.approval("outline", work.outlineHash()!)).toBe("approve");
    } finally {
      cleanup();
    }
  });
});
