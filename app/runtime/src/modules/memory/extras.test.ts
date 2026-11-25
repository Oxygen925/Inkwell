// 엑스트라 명부 (2026-11-25): 추출로 생긴 인물을 주요 인물과 따로 싣는다. 실제 모델은 부르지 않는다.
import "../../harness.ts";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runScenes } from "../../core/kernel/loop.ts";
import { computeState, extrasOf } from "../../core/kernel/state.ts";
import { mockScript } from "../../core/mock.ts";
import { initWork } from "../../core/sample.ts";
import { Work } from "../../core/store.ts";
import { rewind } from "../../core/tree.ts";

const MOCK = { backend: "mock" as const, model: "mock" };
const QUOTE = "포구에는 강도현이 먼저 와 있었다";
const FACTS = [{ subject: "한서윤", attr: "현재 위치", value: "포구", category: "state", replaces: null, quote: QUOTE }];
const TIME = { label: "다음 날 새벽", relation: "later", quote: "새벽 다섯 시, 갈매기섬 등대의 회전등이 꺼졌다" };

function sampleWork(): { work: Work; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "harness-extras-"));
  initWork(join(dir, "w"), { sample: true });
  const w = new Work(join(dir, "w"));
  w.saveConfig({ ...w.config, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false } });
  return { work: new Work(join(dir, "w")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const run = (work: Work) => runScenes(work, { count: 1, override: MOCK, log: () => {} });
const callsOf = (work: Work, runId: string, recipe: string) =>
  readFileSync(work.p("runs", runId, "calls.jsonl"), "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l) as { recipe: string; messages: { content: string }[] })
    .filter((c) => c.recipe === recipe).map((c) => c.messages.map((m) => m.content).join("\n"));
const roster = (work: Work) => extrasOf(computeState(work, work.bible(), work.path()), work.path());

describe("엑스트라 명부 (2026-11-25)", () => {
  test("추출로 생긴 인물을 명부에 따로 싣는다. 다시 나오면 횟수가 늘고, 언급만 된 인물도 싣고, 되감으면 명부도 돌아간다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      // 장면 2: 새 인물 둘(하나는 언급만), 새 사물 하나
      mockScript.extract = () =>
        JSON.stringify({
          entities: [
            { name: "박 씨", kind: "person", role: "포구  가게 주인", quote: QUOTE },
            { name: "최 순경", kind: "person", quote: QUOTE },
            { name: "물새호", kind: "object", role: "도현의 배", quote: QUOTE },
          ],
          facts: FACTS, presence: { cast: ["한서윤", "강도현", "박 씨"], location: null }, threads: [], time: TIME,
        });
      const r1 = await run(work);
      expect(callsOf(work, r1.id, "extract")[0]).toContain(`"role": "인물이면 누구인지 한 줄, 아니면 null"`);
      expect(callsOf(work, r1.id, "plan")[0]).not.toContain("# 엑스트라 명부");
      // 장면 3: 박 씨가 다시 나온다
      mockScript.extract = () => JSON.stringify({ entities: [], facts: [], presence: { cast: ["한서윤", "박 씨"], location: null }, threads: [], time: { label: null, relation: "same", quote: null } });
      const r2 = await run(work);
      const p2 = callsOf(work, r2.id, "plan")[0]!;
      expect(p2).toContain("# 엑스트라 명부 (작품 설정에 없이 본문에서 생긴 인물.");
      expect(p2).toContain("- 박 씨: 포구 가게 주인 (1번 나옴. 장면 2)");
      expect(p2).toContain("- 최 순경: 역할 기록 없음 (나온 적 없음. 언급만 됨)");
      // 엔티티 목록에서는 엑스트라만 빠진다. 추출로 생긴 사물은 그대로 있고 역할은 적지 않는다
      const ents = p2.slice(p2.indexOf("# 등장할 수 있는 엔티티"), p2.indexOf("# 엑스트라 명부"));
      expect(ents).toContain("- 한서윤 (person");
      expect(ents).toContain("- 물새호 (object");
      expect(ents).not.toContain("박 씨");
      expect(ents).not.toContain("최 순경");
      // 집필에는 명부를 싣지 않는다
      expect(callsOf(work, r2.id, "write")[0]).not.toContain("엑스트라 명부");

      // 장면 4의 기획: 횟수와 마지막 장면이 바뀐다. 엑스트라를 출연진에 적어도 계약 검증을 지난다
      mockScript.plan = () =>
        JSON.stringify({
          gist: "서윤이 박 씨의 가게에 들른다", cast: ["한서윤", "박 씨"], pov: "한서윤", introduces: [], mentions: ["최 순경"],
          must: ["서윤이 박 씨에게 부표 이야기를 꺼낸다"], scenario: ["서윤이 가게 문을 연다", "박 씨가 말을 돌린다"], mustNot: [], closesChapter: false,
        });
      const r3 = await run(work);
      expect(callsOf(work, r3.id, "plan")[0]).toContain("- 박 씨: 포구 가게 주인 (2번 나옴. 처음 장면 2, 마지막 장면 3)");
      const c = work.contracts().pop()!;
      const byName = new Map(roster(work).map((x) => [x.entity.name, x]));
      expect(c.cast).toContain(byName.get("박 씨")!.entity.id);
      expect(c.mentions).toEqual([byName.get("최 순경")!.entity.id]);
      expect(roster(work).map((x) => [x.entity.name, x.count, x.first?.scene, x.last?.scene])).toEqual([["박 씨", 3, 2, 4], ["최 순경", 0, undefined, undefined]]);

      // 명부는 경로에서 계산한다
      rewind(work, r1.scenes[0]!);
      expect(roster(work).map((x) => [x.entity.name, x.count])).toEqual([["박 씨", 1], ["최 순경", 0]]);
      rewind(work, "n_first");
      expect(roster(work)).toEqual([]);
    } finally {
      delete mockScript.extract;
      delete mockScript.plan;
      cleanup();
    }
  });
});
