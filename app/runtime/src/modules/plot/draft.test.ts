import "../../harness.ts";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadBible, type Bible } from "../../core/bible.ts";
import type { Ctx } from "../../core/assemble/assemble.ts";
import { writeMessages } from "../../core/assemble/recipes.ts";
import { draftToBible, validateDraft, writeDraftFiles, type DraftContent } from "./draft.ts";
import { defaultConfig, initWork } from "../../core/sample.ts";
import { computeState } from "../../core/kernel/state.ts";
import { planMessages } from "./plan.ts";
import { Work } from "../../core/store.ts";
import type { SceneContract } from "../../core/types.ts";

const FIX = resolve(import.meta.dir, "../../../test/fixtures");
const STATUS = defaultConfig("x").statusAttrs;
const haemudo = (): DraftContent => JSON.parse(readFileSync(join(FIX, "haemudo-draft.json"), "utf8"));

function convert(c: DraftContent): { bible: Bible; files: Record<string, string>; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "draft-"));
  const { files, problems } = draftToBible(c);
  expect(problems).toEqual([]);
  writeDraftFiles(dir, files);
  return { bible: loadBible(join(dir, "bible"), STATUS), files, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** 줄 위치처럼 변환과 상관없는 것을 빼고 견줄 모양으로 만든다 */
function shape(b: Bible) {
  const byKey = <T>(xs: T[], key: (x: T) => string) => [...xs].sort((a, z) => key(a).localeCompare(key(z)));
  return {
    entities: byKey(b.entities.map((e) => ({ id: e.id, kind: e.kind, name: e.name, aliases: e.aliases, major: !!e.major })), (e) => e.id),
    facts: byKey(b.facts.map((f) => ({ id: f.id, value: f.value, category: f.category, object: f.object, audience: f.audience })), (f) => f.id),
    address: byKey(b.address.map((a) => ({ id: a.id, terms: a.terms, register: a.register })), (a) => a.id),
    examples: b.examples,
    rules: b.rules.map((r) => r.text),
    notes: byKey(b.notes.map((n) => ({ entity: n.entity, text: n.text, audience: n.audience })), (n) => n.entity + n.text),
  };
}

describe("초안을 bible로 바꾸기", () => {
  test("haemudo: 손으로 옮긴 bible과 사실, 호칭, 비밀의 아는 사람, 예시가 같고 경고가 없다", () => {
    const { bible, cleanup } = convert(haemudo());
    try {
      const ref = loadBible(join(FIX, "haemudo-bible", "bible"), STATUS);
      expect(ref.warnings).toEqual([]);
      expect(bible.warnings).toEqual([]);
      expect(shape(bible)).toEqual(shape(ref));
      // 비밀의 아는 사람: 아무도 모름, 본인만, 두 사람
      const aud = (id: string) => bible.facts.find((f) => f.id === id)?.audience;
      expect(aud("ent_yunha.과거")).toEqual([]);
      expect(aud("ent_okseon.은폐")).toEqual(["ent_okseon"]);
      expect(aud("ent_dohyun.마지막 만남")).toEqual(["ent_dohyun", "ent_jeongho"]);
      expect(bible.instructions).toContain("- 장르: 미스터리·심리 스릴러");
      expect(bible.instructions).toContain("- 호칭 변화: 도현은");
    } finally {
      cleanup();
    }
  });

  test("비밀과 속마음은 그것을 모르는 시점 인물의 집필 프롬프트에 실리지 않는다", () => {
    const c = haemudo();
    c.characters[2]!.inner = "윤하를 지키고 싶지만 공범이라는 죄책감에 눌려 있다";
    // 다른 인물의 이름이 든 비밀: 관계로 읽히더라도 아는 사람이 앞선다
    c.secrets.push({ owner: "ent_okseon", attr: "약점", text: "서윤하가 그날 현장에 있었다는 것을 안다", knownTo: ["ent_okseon"] });
    const dir = mkdtempSync(join(tmpdir(), "draft-"));
    try {
      initWork(dir, { sample: false, title: c.title });
      const { files, problems } = draftToBible(c, STATUS);
      expect(problems).toEqual([]);
      writeDraftFiles(dir, files);
      const work = new Work(dir);
      const bible = work.bible();
      expect(bible.warnings).toEqual([]);
      const ctx: Ctx = { work, bible, view: computeState(work, bible, []), path: [], summaries: [] };
      const prompt = (pov: string) => {
        const contract: SceneContract = {
          id: "sc_t", chapter: "ch1", index: 1, gist: "선착장에서 만난다", cast: ["ent_yunha", "ent_dohyun", "ent_okseon"], pov,
          introduces: [], must: [{ id: "m1", text: "만난다" }], mustNot: [], length: { min: 1000, target: 1500, max: 2500 },
        };
        return writeMessages(ctx, contract).messages.map((m) => m.content).join("\n");
      };
      const yunha = prompt("ent_yunha");
      expect(yunha).toContain("볼펜 클립"); // 드러난 특성은 실린다
      expect(yunha).not.toContain("공범이라는 죄책감에 눌려");
      expect(yunha).not.toContain("그날 현장에 있었다는 것을 안다");
      expect(yunha).not.toContain("은폐에 관여했다");
      expect(yunha).not.toContain("기억이 흐릿하다"); // 아무도 모르는 사실은 본인 시점에도 없다
      const dohyun = prompt("ent_dohyun");
      expect(dohyun).toContain("공범이라는 죄책감에 눌려"); // 본인 시점에는 속마음이 실린다
      expect(dohyun).toContain("정호가 사라지기 직전 그를 만났다");
      expect(dohyun).not.toContain("그날 현장에 있었다는 것을 안다");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("기획 프롬프트는 주요 인물의 특성이 많아도 비밀을 싣고, 위에 실린 특성을 되풀이하지 않는다", () => {
    const c = haemudo();
    for (const ch of c.characters) {
      ch.inner = `속내_${ch.id}`;
      for (let i = 0; i < 6; i++) ch.traits.push({ attr: `덧${i}`, value: `덧값_${ch.id}_${i}` });
    }
    const dir = mkdtempSync(join(tmpdir(), "draft-"));
    try {
      initWork(dir, { sample: false, title: c.title });
      writeDraftFiles(dir, draftToBible(c, STATUS).files);
      const work = new Work(dir);
      const bible = work.bible();
      const ctx: Ctx = { work, bible, view: computeState(work, bible, []), path: [], summaries: [] };
      const plan = planMessages(ctx, { chapter: "ch1", index: 1 }).messages.map((m) => m.content).join("|");
      const secrets = bible.facts.filter((f) => f.audience);
      expect(secrets.length).toBe(8);
      for (const f of secrets) expect(plan).toContain(String(f.value));
      expect(plan.split("덧값_ent_yunha_0")).toHaveLength(2); // 주요 인물 설정에 한 번만
      // 첫 장면: 장면 나누기와 도입 지시 (2026-11-20)
      expect(plan).toContain("다음 항목 하나만 담고");
      expect(plan).toContain("이야기의 첫 장면이다");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("줄바꿈, 줄 머리의 표지, 겹따옴표를 정리하고 속마음은 본인만 알게 쓴다", () => {
    const c = haemudo();
    c.characters[2]!.inner = "윤하를 지키고 싶은 마음과\n공범이라는 죄책감 사이에서 흔들린다.";
    c.characters[0]!.traits.push({ attr: "취미", value: "낡은 사전을\n모은다" });
    c.examples[0]!.scenes.push("- 나는 수첩을 덮었다.");
    c.examples[0]!.lines.push("\"그건 제가 판단할게요.\"");
    c.secrets.push({ owner: "ent_okseon", attr: "장부", text: "마을 장부를 따로 갖고 있다", knownTo: ["ent_okseon"] });
    c.chapters = [{ title: "귀향", points: ["윤하가 섬에 도착한다.", "도현이 질문을 피한다."] }];
    c.voice = "안개가 낮게 깔린 아침이었다.\r\n\r\n나는 걸음을 늦췄다.";
    c.banned = [{ phrase: "심장이 쿵쾅거렸다", replace: "가슴이 뛰었다" }, { phrase: "알 수 없는 감정" }];
    const { bible, files, cleanup } = convert(c);
    try {
      expect(bible.warnings).toEqual([]);
      const inner = bible.facts.find((f) => f.id === "ent_dohyun.속마음");
      expect(inner?.value).toBe("윤하를 지키고 싶은 마음과 공범이라는 죄책감 사이에서 흔들린다.");
      expect(inner?.audience).toEqual(["ent_dohyun"]);
      expect(bible.facts.find((f) => f.id === "ent_yunha.취미")?.value).toBe("낡은 사전을 모은다");
      expect(bible.notes.some((n) => n.text === "나는 수첩을 덮었다.")).toBe(true);
      expect(bible.examples.ent_yunha).toContain("\"그건 제가 판단할게요.\"");
      // 아는 사람이 같은 비밀은 한 구역에 모인다
      expect(files["bible/entities/okseon.md"]!.match(/## 비밀/g)).toHaveLength(1);
      // 빈 textB는 text로 돌아간다
      const c2 = haemudo();
      c2.relations[1]!.textB = " ";
      expect(draftToBible(c2).files["bible/entities/dohyun.md"]).toContain("- 서윤하: 옛 친구. 협력하면서도 거짓말을 의심한다\n");
      expect(bible.facts.find((f) => f.id === "ent_okseon.장부")?.audience).toEqual(["ent_okseon"]);
      expect(files["plan/outline.md"]).toContain("# 줄거리 뼈대\n- 귀향: 윤하가");
      expect(files["plan/outline.md"]).toContain("# 1장 귀향\n- 윤하가 섬에 도착한다.\n- 도현이 질문을 피한다.");
      expect(files["bible/voice.md"]).toBe("안개가 낮게 깔린 아침이었다.\n\n나는 걸음을 늦췄다.\n");
      expect(bible.banned.filter((b) => b.by === "author").map((b) => [b.label, b.replace])).toEqual([["심장이 쿵쾅거렸다", "가슴이 뛰었다"], ["알 수 없는 감정", undefined]]);
    } finally {
      cleanup();
    }
  });
});

describe("초안 검사", () => {
  const broken = (edit: (c: DraftContent) => void) => {
    const c = haemudo();
    edit(c);
    return validateDraft(c).join("\n");
  };
  test("견본은 문제가 없다", () => {
    expect(validateDraft(haemudo())).toEqual([]);
  });
  test("bible이 조용히 틀리게 읽을 것을 막는다", () => {
    expect(broken((c) => (c.characters[1]!.aliases = ["윤하"]))).toContain("이름 '윤하'가 다른 항목과 겹칩니다");
    expect(broken((c) => (c.characters[0]!.name = "서윤하(26)"))).toContain("쉼표, 괄호, 쌍점을 쓸 수 없습니다");
    expect(broken((c) => (c.characters[0]!.id = "윤하"))).toContain("ent_ 뒤에 영문 소문자");
    expect(broken((c) => c.characters[0]!.traits.push({ attr: "나이", value: "27세" }))).toContain("속성 '나이'가 겹칩니다");
    expect(broken((c) => c.characters[0]!.traits.push({ attr: "별명: 둘", value: "x" }))).toContain("쌍점을 쓸 수 없습니다");
    expect(broken((c) => c.secrets.push({ owner: "ent_yunha", attr: "나이", text: "x", knownTo: [] }))).toContain("속성 '나이'가 겹칩니다");
    expect(broken((c) => (c.secrets[1]!.knownTo = ["ent_none"]))).toContain("아는 사람 ent_none가 없습니다");
    expect(broken((c) => (c.relations[0]!.b = "ent_haemudo"))).toContain("없는 인물을 가리킵니다");
    expect(broken((c) => c.relations.push({ a: "ent_jeongho", b: "ent_yunha", text: "부녀" }))).toContain("두 번 적혔습니다");
    expect(broken((c) => { c.characters[0]!.inner = "x"; c.secrets.push({ owner: "ent_yunha", attr: "속마음", text: "y", knownTo: [] }); })).toContain("속성 '속마음'이 겹칩니다");
    expect(broken((c) => (c.address[0]!.register = undefined))).toContain("호칭도 높임도 없습니다");
    expect(broken((c) => (c.address[1]!.terms = ["윤하야, 아가"]))).toContain("쉼표를 쓸 수 없습니다");
    expect(broken((c) => c.address.push({ from: "ent_yunha", to: "ent_dohyun", terms: ["도현아"] }))).toContain("두 번 적혔습니다");
    expect(broken((c) => c.characters.forEach((x) => (x.major = false)))).toContain("주요 인물이 한 명은 있어야 합니다");
    expect(broken((c) => (c.pov = " "))).toContain("시점이 비어 있습니다");
    expect(broken((c) => (c.beats = []))).toContain("줄거리가 비어 있습니다");
  });
  test("상태 속성 이름을 가진 비밀은 막는다", () => {
    const c = haemudo();
    c.secrets.push({ owner: "ent_jeongho", attr: "건강", text: "지병을 숨기고 있다", knownTo: ["ent_jeongho"] });
    expect(validateDraft(c, STATUS).join("\n")).toContain("비밀 '건강'은 상태 속성 이름이라 쓸 수 없습니다");
    expect(validateDraft(c)).toEqual([]);
  });
  test("금지 표현: 너무 짧거나 치환 표지, 정규식 꼴이면 막는다", () => {
    expect(broken((c) => (c.banned = [{ phrase: "해" }]))).toContain("너무 짧아");
    expect(broken((c) => (c.banned = [{ phrase: "문득", replace: "갑자기" }]))).toContain("2자 표현에는 바꿔 쓸 말을 붙일 수 없습니다");
    // 2자는 치환 없이만 받는다
    const two = haemudo();
    two.banned = [{ phrase: "문득" }, { phrase: "눈동자가 떨렸다", replace: "눈을 피했다" }];
    expect(validateDraft(two)).toEqual([]);
    expect(draftToBible(two).files["bible/banned.md"]).toBe("# 금지 표현\n- 문득\n- 눈동자가 떨렸다 => 눈을 피했다\n");
  });
  test("제목은 비어 있어도 된다", () => {
    const c = haemudo();
    c.title = "";
    expect(validateDraft(c)).toEqual([]);
    expect(broken((c) => (c.banned = [{ phrase: "가 => 나" }]))).toContain("'=>'를 쓸 수 없습니다");
    expect(broken((c) => (c.banned = [{ phrase: "/눈동자가 떨렸다/" }]))).toContain("정규식 꼴");
  });
});
