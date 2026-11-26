// 문체 실험 (2026-11-25): 두 변형으로 같은 고정 장면을 쓰게 하고 표를 변형에 쌓는다. 실제 모델은 부르지 않는다.
import "./harness.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOCK_VARIANT, mockScript } from "./core/mock.ts";
import { stripTags } from "./core/speech.ts";
import { Lab, LabError, type Pair } from "./core/style/lab.ts";
import { LAB_FIXTURES } from "./core/style/lab-fixtures.ts";
import { longestShared, normalizeSource } from "./core/style/lab-source.ts";
import { WRITING_RULES } from "./core/style/rules-prose.ts";

const MOCK = { backend: "mock" as const, model: "mock" };
const B_RULES = "# 기본 집필 원칙\n- 문장을 짧게 끊는다.\n- 감정을 직접 말하지 않는다.";

function lab(): { lab: Lab; root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "harness-lab-"));
  return { lab: new Lab(root), root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const make = (l: Lab, over: Record<string, unknown> = {}) =>
  l.create({ title: "짧은 문장", a: { name: "지금", rules: WRITING_RULES }, b: { name: "짧게", rules: B_RULES }, model: MOCK, repeats: 1, ...over });
async function generate(l: Lab, id: string) {
  l.start(id);
  await l.wait(id);
}
/** 실험 폴더의 집필 호출 전문 */
function writeCalls(root: string, id: string, scene: string): string[] {
  const runs = join(root, "experiments", id, "scenes", scene, "runs");
  return readdirSync(runs).sort().flatMap((r) =>
    readFileSync(join(runs, r, "calls.jsonl"), "utf8").split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as { recipe: string; messages: { content: string }[] })
      .filter((c) => c.recipe === "write").map((c) => c.messages.map((m) => m.content).join("\n")));
}
const rawPairs = (root: string, id: string) =>
  readFileSync(join(root, "experiments", id, "pairs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Pair);

afterEach(() => {
  for (const k of Object.keys(mockScript)) delete mockScript[k];
});

describe("문체 실험", () => {
  test("장면마다 두 변형의 글을 하나씩 만들고, 변형의 집필 원칙만 바꿔 끼운다", async () => {
    const { lab: l, root, cleanup } = lab();
    try {
      const exp = make(l);
      await generate(l, exp.id);
      const pairs = rawPairs(root, exp.id);
      expect(pairs.map((p) => p.scene).sort()).toEqual(["fantasy-1", "fantasy-2", "mystery-1", "mystery-2", "romance-1", "romance-2"]);
      for (const p of pairs) {
        expect(p.b.text).toBe(stripTags(MOCK_VARIANT).text.trim());
        expect(p.a.text).not.toBe(p.b.text);
        expect(p.a.text).not.toContain("[[");
        expect(p.a.complete).toBe(true);
      }
      // 호출은 쌍마다 둘이다. 하나는 A의 원칙, 하나는 B의 원칙으로 부른다
      const calls = writeCalls(root, exp.id, "mystery-2");
      expect(calls).toHaveLength(2);
      const callA = calls.find((c) => c.includes(WRITING_RULES))!;
      const callB = calls.find((c) => !c.includes(WRITING_RULES))!;
      expect(callA).toBeDefined();
      expect(callB).toContain("- 문장을 짧게 끊는다.");
      // 두 호출은 집필 원칙 말고는 글자 그대로 같다
      expect(callB.replace(B_RULES, WRITING_RULES)).toBe(callA);
      // 이어지는 장면에는 앞 장면의 글과 그 장르의 바이블이 들어간다
      expect(callA).toContain("창문은 모두 안쪽에서 걸쇠가 잠긴 채였다");
      expect(callA).toContain("장르: 미스터리");
      // 첫 장면은 앞 글 없이 쓴다
      expect(writeCalls(root, exp.id, "mystery-1")[0]).toContain("이야기의 첫 장면으로 쓴다");
      expect(l.overview().experiments[0]).toMatchObject({ id: exp.id, done: 6, total: 6, running: false, voted: 0 });
    } finally {
      cleanup();
    }
  });

  test("평가 화면에는 어느 쪽이 어느 변형인지 싣지 않고, 표는 변형에 쌓는다", async () => {
    const { lab: l, root, cleanup } = lab();
    try {
      const exp = make(l, { fixtures: ["mystery"] });
      await generate(l, exp.id);
      const raw = rawPairs(root, exp.id);
      const view = l.view(exp.id);
      expect(view.pairs).toHaveLength(2);
      for (const p of view.pairs) {
        const r = raw.find((x) => x.id === p.id)!;
        expect(p.items).toHaveLength(2);
        expect(p.items[0]!.text).toBe(r[r.left].text);
        expect(p.items[1]!.text).toBe(r[r.left === "a" ? "b" : "a"].text);
        expect(Object.keys(p).sort()).toEqual(["genre", "id", "items", "label", "round", "vote"]);
        expect(Object.keys(p.items[0]!).sort()).toEqual(["complete", "text"]);
      }
      // 왼쪽을 고르면 그 쌍에서 왼쪽에 놓였던 변형이 표를 받는다
      const first = raw[0]!;
      const leftText = first[first.left].text;
      const mark = leftText.slice(0, 12);
      const v = l.vote(exp.id, {
        pair: first.id, choice: "left",
        notes: [{ tags: ["style.judge.cliche", "없는.태그"], marks: [mark, "이 글에 없는 구절"] }, { tags: ["style.tell/설명"], marks: [] }],
      });
      const other = first.left === "a" ? "b" : "a";
      expect(v.winner).toBe(first.left);
      expect(v[first.left]).toEqual({ tags: ["style.judge.cliche"], marks: [mark] });
      expect(v[other]).toEqual({ tags: ["style.tell/설명"], marks: [] });
      // 화면에는 본 쪽 기준으로 돌려준다
      expect(l.view(exp.id).pairs[0]!.vote).toEqual({ choice: "left", notes: [v[first.left], v[other]] });
      // 평가 화면의 응답에는 안 기준으로 센 것이 없다. 집계가 던진 표와 나란히 실리면 그 쌍의 좌우가 드러난다
      const after = l.view(exp.id);
      expect(Object.keys(after).sort()).toEqual(["a", "b", "created", "diff", "fixtures", "id", "model", "pairs", "repeats", "status", "tags", "title", "voted"]);
      expect(Object.keys(after.a)).toEqual(["name", "rules"]);
      expect(after.voted).toBe(1);
      expect(JSON.stringify(after.pairs)).not.toContain("winner");
      // 같은 쌍에 다시 던지면 나중 것이 앞선다
      l.vote(exp.id, { pair: first.id, choice: "right" });
      const s = l.summary(exp.id);
      expect(s.voted).toBe(1);
      expect(s.overall[other]).toBe(1);
      expect(s.overall[first.left]).toBe(0);
      expect(s.tags[first.left]).toEqual({});
      expect(() => l.vote(exp.id, { pair: "pair_none", choice: "left" })).toThrow(LabError);
      expect(() => l.vote(exp.id, { pair: first.id, choice: "a" })).toThrow(LabError);
    } finally {
      cleanup();
    }
  });

  test("집계: 장르별로 세고, 표가 모자라거나 장르가 갈리면 옮길 만하다고 하지 않는다", async () => {
    const { lab: l, root, cleanup } = lab();
    try {
      const exp = make(l, { repeats: 2 });
      await generate(l, exp.id);
      const raw = rawPairs(root, exp.id);
      expect(raw).toHaveLength(12);
      const pick = (p: Pair, side: "a" | "b") => l.vote(exp.id, { pair: p.id, choice: p.left === side ? "left" : "right" });
      // 표 9개: 모자라다
      for (const p of raw.slice(0, 9)) pick(p, "b");
      expect(l.summary(exp.id).verdict).toMatchObject({ enough: false, winner: undefined });
      // '비슷하다'와 '둘 다 나쁘다'는 기준에 세지 않는다. 표가 12개여도 승패가 갈린 표는 9개다
      l.vote(exp.id, { pair: raw[9]!.id, choice: "same" });
      l.vote(exp.id, { pair: raw[10]!.id, choice: "neither" });
      l.vote(exp.id, { pair: raw[11]!.id, choice: "same" });
      expect(l.summary(exp.id)).toMatchObject({ voted: 12, decisive: 9, verdict: { enough: false, winner: undefined } });
      // 표 12개, 모든 장르에서 B
      for (const p of raw.slice(9)) pick(p, "b");
      const s = l.summary(exp.id);
      expect(s.overall).toEqual({ a: 0, b: 12, same: 0, neither: 0 });
      expect(Object.keys(s.byGenre).sort()).toEqual(["로맨스", "미스터리", "판타지"]);
      expect(s.verdict).toMatchObject({ enough: true, winner: "b" });
      // 한 장르가 A로 돌아서면 갈린 것이다
      for (const p of raw.filter((x) => x.genre === "로맨스")) pick(p, "a");
      const t = l.summary(exp.id);
      expect(t.byGenre["로맨스"]).toEqual({ a: 4, b: 0, same: 0, neither: 0 });
      expect(t.verdict.winner).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("만들다가 오류가 나면 멈추고, 다시 시작하면 남은 쌍만 만든다", async () => {
    const { lab: l, root, cleanup } = lab();
    try {
      const exp = make(l);
      let n = 0;
      mockScript.write = () => {
        if (++n === 4) throw new Error("subscription_sharing_usage_limit_exceeded");
        return "글.";
      };
      await generate(l, exp.id);
      // 넷째 호출(둘째 쌍의 B)에서 멈췄다. 다시 부르지 않았다
      expect(n).toBe(4);
      expect(rawPairs(root, exp.id)).toHaveLength(1);
      expect(l.view(exp.id).status).toMatchObject({ running: false, done: 1, total: 6 });
      expect(l.view(exp.id).status.error).toContain("subscription_sharing_usage_limit_exceeded");
      n = 100;
      await generate(l, exp.id);
      expect(n).toBe(110);
      const pairs = rawPairs(root, exp.id);
      expect(pairs).toHaveLength(6);
      expect(new Set(pairs.map((p) => p.scene)).size).toBe(6);
      expect(l.view(exp.id).status.error).toBeUndefined();
      // 다 만든 뒤에는 더 부르지 않는다
      expect(l.start(exp.id)).toEqual({ started: false, total: 0 });
    } finally {
      cleanup();
    }
  });

  test("사용자가 멈추면 오류로 적지 않고, 만든 쌍은 남는다", async () => {
    const { lab: l, root, cleanup } = lab();
    try {
      const exp = make(l);
      let n = 0;
      mockScript.write = () => {
        if (++n === 3) l.stop(exp.id);
        return "글.";
      };
      await generate(l, exp.id);
      expect(n).toBe(3);
      expect(rawPairs(root, exp.id)).toHaveLength(1);
      const st = l.view(exp.id).status;
      expect(st).toMatchObject({ running: false, done: 1, total: 6 });
      expect(st.error).toBeUndefined();
      await generate(l, exp.id);
      expect(rawPairs(root, exp.id)).toHaveLength(6);
    } finally {
      cleanup();
    }
  });

  test("원작 묶음: 첫 판에만 원작을 섞어 세 글로 놓고, 원작은 지시문에 들어가지 않는다", async () => {
    const { lab: l, root, cleanup } = lab();
    try {
      // 고르지 않으면 원작 묶음은 들어가지 않는다
      expect(make(l).fixtures).toEqual(["mystery", "romance", "fantasy"]);
      const info = l.overview().fixtures.find((x) => x.id === "kim-lover")!;
      expect(info).toMatchObject({ optIn: true, references: 2, referencesSeen: 0, genre: "로맨스" });
      expect(info.source).toMatchObject({ author: "김내성", year: 1954 });

      const exp = make(l, { fixtures: ["kim-lover"], repeats: 2 });
      await generate(l, exp.id);
      const raw = rawPairs(root, exp.id);
      expect(raw.map((p) => `${p.scene}#${p.round}:${p.ref ? 3 : 2}`).sort()).toEqual(["kim-lover-1#1:3", "kim-lover-1#2:2", "kim-lover-2#1:3", "kim-lover-2#2:2"]);
      const fixture = LAB_FIXTURES.find((x) => x.id === "kim-lover")!;
      const scene = fixture.scenes[0]!;
      const trio = raw.find((p) => p.scene === scene.id && p.ref)!;
      expect(trio.ref!.text).toBe(scene.reference!);
      expect([...trio.order!].sort()).toEqual(["a", "b", "ref"]);
      // mock의 글은 원작과 겹치지 않는다
      expect(trio.shared!.a).toBeLessThan(10);

      // 지시문: 앞 글과 문체 예문은 들어가고, 원작의 그 장면은 한 줄도 들어가지 않는다
      const calls = writeCalls(root, exp.id, scene.id);
      expect(calls).toHaveLength(4);
      for (const c of calls) {
        expect(c).toContain(scene.prior!.split("\n\n")[0]!);
        expect(c).toContain(fixture.files["voice.md"]!.split("\n\n")[0]!);
        expect(c).toContain("자주 치마의 학생");
        expect(c).toContain("목표 1000자");
        expect(c).toContain("숫자는 한글로 적는다");
        for (const para of scene.reference!.split("\n\n").filter((p) => p.length > 15)) expect(c).not.toContain(para);
      }
      // 계약과 설정이 원작의 문장을 흘리지도 않는다: 어느 원작 장면이든 지시문과 겹치는 구절은 스무 자가 안 된다
      for (const fx of LAB_FIXTURES.filter((x) => x.optIn && exp.fixtures.includes(x.id))) {
        for (const sc of fx.scenes) expect(longestShared(writeCalls(root, exp.id, sc.id)[0]!, sc.reference!)).toBeLessThan(20);
      }

      // 화면에는 놓인 순서의 글만 간다. 어느 것이 원작인지는 없다
      const p = l.view(exp.id).pairs.find((x) => x.id === trio.id)!;
      expect(p.items.map((i) => i.text)).toEqual(trio.order!.map((k) => trio[k]!.text));
      expect(Object.keys(p).sort()).toEqual(["genre", "id", "items", "label", "round", "vote"]);
      expect(JSON.stringify(p)).not.toContain("ref");
    } finally {
      cleanup();
    }
  });

  test("세 글의 표: 가장 나은 글과 가장 못한 글에서 A 대 B, 안 대 원작을 푼다", async () => {
    const { lab: l, root, cleanup } = lab();
    try {
      const exp = make(l, { fixtures: ["kim-lover"], repeats: 1 });
      await generate(l, exp.id);
      const [t1, t2] = rawPairs(root, exp.id) as [Pair, Pair];
      const at = (p: Pair, k: "a" | "b" | "ref") => p.order!.indexOf(k);
      // 원작이 가장 낫고 A가 가장 못하다: B가 A를 이기고, 두 안 모두 원작에 진다
      const v1 = l.vote(exp.id, { pair: t1.id, best: at(t1, "ref"), worst: at(t1, "a"), notes: t1.order!.map((k) => ({ tags: k === "ref" ? [] : ["style.judge.translationese"] })) });
      expect(v1).toMatchObject({ winner: "b", best: "ref", worst: "a" });
      expect(v1.refSeen).toBeUndefined();
      expect(v1.ref).toEqual({ tags: [], marks: [] });
      // 화면에는 놓인 자리로 돌려준다
      expect(l.view(exp.id).pairs[0]!.vote).toMatchObject({ best: at(t1, "ref"), worst: at(t1, "a") });
      // A가 가장 낫고 나머지 둘은 비슷하다: A가 B와 원작을 이기고, B와 원작은 비긴다
      const v2 = l.vote(exp.id, { pair: t2.id, best: at(t2, "a"), worst: null });
      expect(v2).toMatchObject({ winner: "a", best: "a" });
      expect(v2.worst).toBeUndefined();
      const s = l.summary(exp.id);
      expect(s.overall).toEqual({ a: 1, b: 1, same: 0, neither: 0 });
      expect(s.ref).toMatchObject({ trios: 2, counted: 2, seen: 0, best: 1, worst: 0, vs: { a: { win: 1, lose: 1, same: 0 }, b: { win: 0, lose: 1, same: 1 } } });
      expect(s.tags).toMatchObject({ a: { "style.judge.translationese": 1 }, b: { "style.judge.translationese": 1 }, ref: {} });
      // 원작이 가장 낫고 나머지 둘이 비슷하면 A 대 B는 비긴 것이다
      expect(l.vote(exp.id, { pair: t2.id, best: at(t2, "ref") }).winner).toBe("same");
      expect(() => l.vote(exp.id, { pair: t1.id, choice: "left" })).toThrow("가장 나은 글");
      expect(() => l.vote(exp.id, { pair: t1.id, best: 1, worst: 1 })).toThrow("같습니다");
      expect(() => l.vote(exp.id, { pair: t1.id, best: 3 })).toThrow(LabError);
      expect(() => l.vote(exp.id, { pair: t1.id, best: 0, worst: 7 })).toThrow("가장 못한 글");

      // 같은 원작 장면을 다른 실험에서 다시 보면, 그 표는 원작과의 대결에 세지 않는다 (A 대 B에는 센다)
      const again = make(l, { fixtures: ["kim-lover"], repeats: 1 });
      await generate(l, again.id);
      const r1 = rawPairs(root, again.id).find((p) => p.scene === t1.scene)!;
      expect(l.overview().fixtures.find((x) => x.id === "kim-lover")!.referencesSeen).toBe(2);
      const v3 = l.vote(again.id, { pair: r1.id, best: at(r1, "a"), worst: at(r1, "ref") });
      expect(v3.refSeen).toBe(true);
      const s2 = l.summary(again.id);
      expect(s2.overall.a).toBe(1);
      expect(s2.ref).toMatchObject({ trios: 1, counted: 0, seen: 1, vs: { a: { win: 0, lose: 0, same: 0 } } });
      // 처음 본 실험에서 다시 던진 표는 처음 본 것으로 남는다
      expect(l.vote(exp.id, { pair: t1.id, best: at(t1, "b") }).refSeen).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("원작 발췌의 겉모양 다듬기", () => {
    const raw = "== 제목(題目) ==\n\n철학교수 임학준(林學準)선생의 「연애강좌」(戀愛講座)가\n열렸읍니다.\n\n『알았읍니까? ─ 戀愛[연애]란 눈앞(眼前[안전])의 일이오.』\n\n“그림자가…….”";
    expect(normalizeSource(raw)).toBe("철학교수 임학준선생의 '연애강좌'가 열렸습니다.\n\n\"알았습니까? ─ 연애란 눈앞(안전)의 일이오.\"\n\n\"그림자가…….\"");
    // 저장소의 발췌에는 다듬은 뒤 한자, 옛 따옴표, 옛 맞춤법, 줄바꿈이 남지 않는다
    for (const fx of LAB_FIXTURES.filter((x) => x.optIn)) {
      for (const text of [fx.files["voice.md"]!, ...fx.scenes.flatMap((sc) => [sc.prior!, sc.reference!])]) {
        expect(text.length).toBeGreaterThan(200);
        expect(text).not.toMatch(/[\u4e00-\u9fff『』「」“”]|읍니다|^==/m);
        expect(text.split("\n\n").every((p) => !p.includes("\n"))).toBe(true);
      }
      // 원작 장면의 길이는 계약의 목표 길이와 비슷하다 (길이로 원작이 드러나지 않게)
      for (const sc of fx.scenes) expect(Math.abs(sc.reference!.length - sc.length!.target)).toBeLessThan(100);
    }
    expect(longestShared("가나다 라마바사", "아 나다  라마 자")).toBe(5);
    expect(longestShared("가나다", "라마바")).toBe(0);
  });

  test("실험을 만들 때의 검사", () => {
    const { lab: l, cleanup } = lab();
    try {
      expect(() => make(l, { title: " " })).toThrow("제목");
      expect(() => make(l, { b: { rules: `${WRITING_RULES}\n` } })).toThrow("같습니다");
      expect(() => make(l, { fixtures: ["없는장르"] })).toThrow("고정 장면");
      expect(() => make(l, { model: {} })).toThrow("백엔드");
      expect(() => make(l, { model: { backend: "siwc" } })).toThrow("모델 이름");
      expect(() => l.view("../x")).toThrow(LabError);
      expect(() => l.view("exp_none")).toThrow("없는 실험");
      expect(make(l, { repeats: 9 }).repeats).toBe(3);
      // 적지 않으면 장면마다 2쌍이다. 장면 6개에 12쌍이라야 채택 기준(10표)에 닿는다
      expect(make(l, { repeats: undefined }).repeats).toBe(2);
      expect(l.overview().defaults.repeats).toBe(2);
    } finally {
      cleanup();
    }
  });
});
