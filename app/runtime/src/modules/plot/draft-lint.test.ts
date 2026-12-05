import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultConfig } from "../../core/sample.ts";
import type { DraftContent } from "./draft.ts";
import type { CharactersValue, RelationsValue, StyleValue } from "./draft-flow.ts";
import { extractContentTokens, lintStage, lintStyleText, measureDraft, measureHomogeneity } from "./draft-lint.ts";

const FIX = resolve(import.meta.dir, "../../../test/fixtures");
const STATUS = defaultConfig("x").statusAttrs;
const haemudo = (): DraftContent => JSON.parse(readFileSync(join(FIX, "haemudo-draft.json"), "utf8"));

describe("draft-lint", () => {
  test("haemudo 견본은 유효성·경고 0건·예산 초과 0건을 통과한다", () => {
    const m = measureDraft(haemudo(), { statusAttrs: STATUS });
    expect(m.valid).toBe(true);
    expect(m.validationProblems).toEqual([]);
    expect(m.bibleWarnings).toEqual([]);
    expect(m.cohesion.factsBudgetOverflow).toEqual([]);
    expect(m.homogeneity.sharedKeywords).toEqual([]);
    expect(m.homogeneity.dialogueLengthStd).toBeGreaterThan(1);
    expect(m.style.defectCount).toBe(0);
  });

  test("인물 동질화(과반수 공유 키워드)를 감지하고 리롤 키를 지목한다", () => {
    const chars: CharactersValue = {
      pov: "1인칭",
      characters: [
        { id: "ent_a", name: "민수", aliases: [], major: true, summary: "수첩에 확인 기록", traits: [{ attr: "성격", value: "항상 신중하게 확인하고 단정하지 않는다" }] },
        { id: "ent_b", name: "영희", aliases: [], major: true, summary: "장부를 확인한다", traits: [{ attr: "성격", value: "매사 신중하게 확인하며 기록한다" }] },
        { id: "ent_c", name: "철수", aliases: [], major: true, summary: "노트를 확인한다", traits: [{ attr: "성격", value: "끝까지 신중하게 확인하고 물러선다" }] },
      ],
      picks: [],
    };
    const issues = lintStage("characters", chars);
    const hom = issues.find((i) => i.code === "cast.procedural" || i.code === "cast.homogeneity");
    expect(hom).toBeDefined();
    expect(hom!.code).toBe("cast.procedural");
    expect(hom!.key).toBe("characters:2");
    expect(hom!.message).toContain("확인");

    const tokens = extractContentTokens("항상 신중하게 확인하고 기록한다");
    expect(tokens).toContain("확인");
    const m = measureHomogeneity(chars.characters.map((c) => ({ name: c.name, text: `${c.summary} ${c.traits[0]!.value}` })));
    expect(m.sharedKeywords.some((k) => k.word === "확인")).toBe(true);
    expect(m.proceduralHits.some((k) => k.word === "확인" && k.count === 3)).toBe(true);
  });

  test("인물별 예시 대사 길이가 획일적이면 style.flat-dialogue를 잡아 리롤 키를 지목한다", () => {
    const flatStyle: StyleValue = {
      examples: [
        { character: "민수", scenes: [], lines: ["오늘 저녁에 식당에서 밥 먹자", "내일 아침에 시장에서 물건 사자"] },
        { character: "영희", scenes: [], lines: ["지금 당장 여기로 서류 들고 와", "아까 말한 자리로 다시 가자"] },
      ],
      principles: [],
    };
    const issues = lintStage("style", flatStyle);
    const flat = issues.find((i) => i.code === "style.flat-dialogue");
    expect(flat).toBeDefined();
    expect(flat!.key).toBe("examples:1");
  });

  test("기계적 호칭 시작(style.vocative-lead)과 명령문 편중(style.imperative-flat)을 잡고, 원형·개성 대사는 통과시킨다", () => {
    const stiff: StyleValue = {
      examples: [
        { character: "태식", scenes: [], lines: ["옥자 씨, 문 앞에서 비켜 주세요.", "장 대표님, 날짜 얘기 그만하세요.", "수진 씨, 서류부터 챙겨 두세요."] },
        { character: "기석", scenes: [], lines: ["태식아, 가게 열쇠 내놔.", "수진아, 그 서류 이리 둬.", "옥자야, 앞치마 내려놔."] },
      ],
      principles: [],
    };
    const stiffIssues = lintStage("style", stiff);
    expect(stiffIssues.some((i) => i.code === "style.vocative-lead" && i.key === "examples:0")).toBe(true);
    expect(stiffIssues.some((i) => i.code === "style.imperative-flat")).toBe(true);

    const expressive: StyleValue = {
      examples: [
        { character: "세실리아", scenes: [], lines: ["어머, 가문의 문장도 없이 연회장에 드시다니. 요즘 북부에서는 예법보다 배짱부터 가르치시나 봐요?", "…지금 뭐라고 하셨지요?", "글쎄요, 경비병이 그 종이를 알아봐 줄지는 모르겠군요."] },
        { character: "루나", scenes: [], lines: ["하아? 방금 그걸 마법이라고 쏜 거야?", "진짜 어이없네, 그 실력으로 결투를 걸다니.", "…잠깐, 너 방금 웃었어? 뭐가 웃긴데!"] },
      ],
      principles: [],
    };
    const expIssues = lintStage("style", expressive);
    expect(expIssues.some((i) => i.code === "style.vocative-lead" || i.code === "style.imperative-flat")).toBe(false);
  });

  test("단계별 lintStage가 중복 속성·관계 과다·문체 결함을 정확한 키로 잡는다", () => {
    const rels: RelationsValue = {
      relations: [
        { a: "민수", b: "영희", text: "동료" },
        { a: "영희", b: "민수", text: "중복 쌍" },
        { a: "민수", b: "없는사람", text: "유령" },
      ],
      secrets: [],
      address: [],
      picks: [],
    };
    const charInput: CharactersValue = {
      pov: "1인칭",
      characters: [
        { name: "민수", aliases: [], major: true, summary: "", traits: [] },
        { name: "영희", aliases: [], major: true, summary: "", traits: [] },
      ],
      picks: [],
    };
    const rIssues = lintStage("relations", rels, { characters: charInput });
    expect(rIssues.some((i) => i.code === "rel.dup" && i.key === "relations:1")).toBe(true);
    expect(rIssues.some((i) => i.code === "ref.unknown" && i.key === "relations:2")).toBe(true);

    const styleVal: StyleValue = {
      examples: [
        { character: "민수", scenes: [], lines: ["그녀에 대해 생각하지 않을 수 없었다. 되어진 일이다."] },
      ],
      principles: [],
    };
    const sIssues = lintStage("style", styleVal, { characters: charInput });
    expect(sIssues.some((i) => i.code === "style.defect" && i.severity === "error" && i.key === "examples:0")).toBe(true);

    const defects = lintStyleText("그것은 단순한 우연이 아니라 필연이었다. 되어진 일에 대해 의문을 가지다.");
    expect(defects.some((d) => d.rule === "style.passive")).toBe(true);
    expect(defects.some((d) => d.rule === "style.translationese")).toBe(true);
  });

  test("아웃라인에 등장하지 않는 인물과 비주요 인물 예산 초과를 잡아낸다", () => {
    const c = haemudo();
    c.characters.push({
      id: "ent_extra",
      name: "미등장인물",
      aliases: [],
      major: false,
      summary: "유령 인물",
      traits: Array.from({ length: 9 }, (_, i) => ({ attr: `특성${i}`, value: `값${i}` })),
    });
    const m = measureDraft(c, { statusAttrs: STATUS, factsPerEntity: 8 });
    expect(m.cohesion.unusedCharacters).toContain("미등장인물");
    expect(m.cohesion.factsBudgetOverflow).toEqual([{ name: "미등장인물", count: 9, limit: 8 }]);
    expect(m.pass).toBe(false);
  });
});
