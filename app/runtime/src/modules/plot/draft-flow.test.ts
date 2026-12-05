// 작품 초안 만들기의 단계 엔진을 mock으로 끝까지 돌린다 (8부 8절 3단계)

import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBible } from "../../core/bible.ts";
import { chatMessages, draftMessages, normalizeValue, shufflePicks, type DraftPick, type StageId } from "./draft-flow.ts";
import { DRAFT_SYSTEM, DRAFT_TASKS, taskText } from "./draft-prompts.ts";
import { mockScript } from "../../core/mock.ts";
import { mockDraftReply } from "./mock-draft.ts";
import { defaultConfig } from "../../core/sample.ts";
import { Engine } from "../../engine.ts";

const root = mkdtempSync(join(tmpdir(), "draftflow-"));
const engine = new Engine(root);
const STATUS = defaultConfig("x").statusAttrs;
const FIX = join(import.meta.dir, "..", "..", "..", "test", "fixtures");
afterAll(() => {
  engine.closeAll();
  rmSync(root, { recursive: true, force: true });
});

const PREMISE = { premise: "실종된 아버지를 찾아 고향 섬에 돌아온 딸이 마을의 오래된 침묵과 부딪친다", title: "안개가 삼킨 섬", genre: "미스터리·심리 스릴러", pov: "딸의 1인칭" };

async function gen(id: string, stage: StageId, part?: string) {
  engine.draftGenerate(id, stage, { backend: "mock", part });
  await engine.wait(id);
}
const stageOf = (id: string, stage: StageId) => engine.draftView(id).stages.find((s) => s.id === stage)!;
/** 모든 후보에서 첫 번째를 고른다 (mock의 첫 번째가 haemudo의 원래 값) */
function pickFirst(id: string, stage: StageId) {
  const v = structuredClone(stageOf(id, stage).value) as { picks: DraftPick[] };
  for (const p of v.picks) p.answer = p.options[0]!;
  engine.draftEdit(id, stage, v);
}
async function throughStage(id: string, stage: StageId) {
  if (stage === "plot") {
    await gen(id, "plot", "beats");
    pickFirst(id, "plot");
    await gen(id, "plot", "chapters");
  } else if (stage === "style") {
    // 말투와 문체는 예시와 서술 원칙 한 부분뿐이고 후보가 없다 (사용자 결정 2026-11-26)
    await gen(id, "style", "examples");
  } else {
    await gen(id, stage);
    pickFirst(id, stage);
  }
  engine.draftApprove(id, stage);
}

test("전제부터 확정까지 mock으로 돌면 손으로 옮긴 haemudo bible과 같고 경고가 없다", async () => {
  const id = "d1";
  engine.draftStart(id, PREMISE);
  // 확정 전에는 집필 실행을 막는다
  expect(() => engine.start(id, { backend: "mock" })).toThrow(/초안을 확정하기 전/);
  for (const s of ["questions", "world", "characters", "relations", "plot", "style"] as StageId[]) await throughStage(id, s);
  const view = engine.draftView(id);
  expect(view.stages.map((s) => s.status)).toEqual(Array(7).fill("approved"));

  const r = engine.draftFinalize(id);
  expect(r).toMatchObject({ ok: true });
  const statusAttrs = STATUS;
  const made = loadBible(join(root, id, "bible"), statusAttrs);
  const ref = loadBible(join(FIX, "haemudo-bible", "bible"), statusAttrs);
  expect(made.warnings).toEqual([]);
  const shape = (b: typeof made) => ({
    entities: b.entities.map((e) => [e.id, e.name, e.kind, e.aliases, !!e.major]).sort(),
    facts: b.facts.map((f) => [f.id, f.value, f.category, f.object ?? "", (f.audience ?? []).join(",")]).sort(),
    address: b.address.map((a) => [a.speaker, a.listener, a.terms.join(","), a.register ?? ""]).sort(),
    rules: b.rules.map((x) => x.text),
  });
  expect(shape(made)).toEqual(shape(ref));
  expect(readFileSync(join(root, id, "plan", "outline.md"), "utf8")).toContain("# 1장 귀향");
  expect(readFileSync(join(root, id, "draft", "calls.jsonl"), "utf8").split("\n").filter(Boolean).length).toBe(7);
  // 문체 예문과 금지 표현은 초안이 만들지 않는다. 작품을 만들 때의 빈 파일 그대로다 (사용자 결정 2026-11-26)
  expect(r.ok && r.files.some((f) => f.endsWith("voice.md") || f.endsWith("banned.md"))).toBe(false);
  expect(readFileSync(join(root, id, "bible", "voice.md"), "utf8")).toBe("");
  expect(readFileSync(join(root, id, "bible", "banned.md"), "utf8")).toBe("# 금지 표현\n");
  expect(stageOf(id, "style").parts.map((p) => p.name)).toEqual(["examples"]);
  // \uBC18\uC804\uACFC \uACB0\uB9D0\uC740 outline.md\uAC00 \uC544\uB2C8\uB77C ending.md\uC5D0 (\uC0AC\uC6A9\uC790 \uACB0\uC815 2026-11-19)
  const ending = readFileSync(join(root, id, "plan", "ending.md"), "utf8");
  expect(ending).toContain("# \uBC18\uC804\uACFC \uACB0\uB9D0");
  expect(readFileSync(join(root, id, "plan", "outline.md"), "utf8")).not.toContain(ending.split("\n")[1]!.slice(2, 30));

  // 확정한 뒤에는 초안을 고치지 못하고, 집필 실행은 된다
  expect(() => engine.draftApprove(id, "style")).toThrow(/확정한 초안/);
  engine.start(id, { backend: "mock", count: 1 });
  await engine.wait(id);
  // mock 기획은 예제 작품의 인물을 내므로 장면까지 가지 않는다. 실행이 시작되었는지만 본다
  expect(engine.snapshot(id).runs).toHaveLength(1);
});

test("전제와 질문 다음은 순서 자유: 승인한 단계를 모두 입력으로 쓰고, 바뀌면 그것을 쓴 단계에만 표시한다", async () => {
  const id = "d-order";
  engine.draftStart(id, PREMISE);
  // 질문 전에는 어느 자유 단계도 만들지 못한다
  expect(() => engine.draftGenerate(id, "style", { backend: "mock", part: "examples" })).toThrow(/질문.*먼저 승인/);
  await throughStage(id, "questions");
  // 인물 없이 문체부터 만들 수 있다. 막지 않고 경고만 한다
  expect(stageOf(id, "style").recommend).toEqual(["characters"]);
  expect(stageOf(id, "world").recommend).toEqual([]);
  await throughStage(id, "style");
  await throughStage(id, "characters");
  expect(stageOf(id, "style").recommend).toEqual([]);
  // 인물을 승인한 뒤에 만든 배경은 인물을 입력으로 쓴다
  await throughStage(id, "world");
  const calls = readFileSync(join(root, id, "draft", "calls.jsonl"), "utf8").split("\n").filter(Boolean);
  const worldCall = calls.map((l) => JSON.stringify(JSON.parse(l))).filter((l) => l.includes("과업: draft_world")).at(-1)!;
  expect(worldCall).toContain("## 인물");
  expect(worldCall).toContain("## 말투와 문체");
  // 인물을 바꿔 다시 승인하면, 인물을 보고 만든 배경에만 표시한다. 인물 전에 만든 문체에는 붙이지 않는다
  const c = structuredClone(stageOf(id, "characters").value) as { pov: string };
  c.pov = c.pov + " 바꿈";
  engine.draftEdit(id, "characters", c);
  engine.draftApprove(id, "characters");
  expect(stageOf(id, "world").status).toBe("stale");
  expect(stageOf(id, "world").staleBecause).toBe("characters");
  expect(stageOf(id, "style").status).toBe("approved");
  // 질문을 바꾸면 질문을 쓴 자유 단계 모두에 표시한다
  const q = structuredClone(stageOf(id, "questions").value) as { picks: DraftPick[] };
  q.picks[0]!.answer = q.picks[0]!.answer + " 바꿈";
  engine.draftEdit(id, "questions", q);
  engine.draftApprove(id, "questions");
  expect(engine.draftView(id).stages.filter((s) => s.status === "stale").map((s) => s.id)).toEqual(["world", "characters", "style"]);
});

test("전제와 질문을 승인하지 않으면 만들지 못한다", async () => {
  const id = "d2";
  engine.draftStart(id, PREMISE);
  expect(() => engine.draftGenerate(id, "world", { backend: "mock" })).toThrow(/질문.*먼저 승인/);
  expect(() => engine.draftGenerate(id, "plot", { backend: "mock", part: "x" })).toThrow();
  // 후보에 답하지 않으면 승인하지 못한다
  await gen(id, "questions");
  expect(() => engine.draftApprove(id, "questions")).toThrow(/후보를 고르거나/);
  // 생성 중에는 다른 일을 막는다
  pickFirst(id, "questions");
  engine.draftApprove(id, "questions");
  engine.draftGenerate(id, "world", { backend: "mock" });
  expect(() => engine.draftApprove(id, "world")).toThrow(/끝난 뒤에/);
  await engine.wait(id);
  expect(() => engine.draftStart(id, PREMISE)).toThrow(/이미 있습니다/);
});

test("다시 뽑기는 이전 결과를 보관하고 되돌릴 수 있다", async () => {
  const id = "d3";
  engine.draftStart(id, PREMISE);
  await throughStage(id, "questions");
  let n = 0;
  mockScript.draft_world = () => JSON.stringify({ places: [{ name: `섬${++n}`, summary: "작은 섬", traits: [], events: [] }], rules: [`규칙${n}`], picks: [] });
  try {
    await gen(id, "world");
    await gen(id, "world");
    let w = stageOf(id, "world");
    expect((w.value as { rules: { text: string }[] }).rules[0]!.text).toBe("규칙2");
    expect(w.history).toHaveLength(1);
    engine.draftRestore(id, "world", 0);
    w = stageOf(id, "world");
    expect((w.value as { rules: { text: string }[] }).rules[0]!.text).toBe("규칙1");
    expect(w.history).toHaveLength(1); // 밀려난 2번 결과
  } finally {
    delete mockScript.draft_world;
  }
});

test("승인한 단계를 바꿔 다시 승인하면 뒤 단계에 표시하고, 표시가 남으면 확정을 막는다", async () => {
  const id = "d4";
  engine.draftStart(id, PREMISE);
  for (const s of ["questions", "world", "characters", "relations", "plot", "style"] as StageId[]) await throughStage(id, s);
  // 고친 뒤 다시 승인하기 전에는 상태만 '생성됨'이다
  const w = structuredClone(stageOf(id, "world").value) as { rules: { text: string }[] };
  w.rules.push({ text: "새 규칙: 밤에는 등대가 켜지지 않는다" });
  engine.draftEdit(id, "world", w);
  expect(stageOf(id, "world").status).toBe("generated");
  expect(stageOf(id, "characters").status).toBe("approved");
  engine.draftApprove(id, "world");
  const v = engine.draftView(id);
  expect(v.stages.filter((s) => s.status === "stale").map((s) => s.id)).toEqual(["characters", "relations", "plot", "style"]);
  expect(stageOf(id, "plot").staleBecause).toBe("world");
  expect(() => engine.draftFinalize(id)).toThrow(/인물.*승인되지 않았습니다 \(지금: stale\)/);
  // 그대로 다시 승인하면 표시가 사라진다 (호출 없음). 앞 단계를 바꾸지 않았으니 뒤에는 새 표시가 없다
  for (const s of ["characters", "relations", "plot", "style"] as StageId[]) engine.draftApprove(id, s);
  expect(engine.draftFinalize(id)).toMatchObject({ ok: true });
  expect(readFileSync(join(root, id, "bible", "rules.md"), "utf8")).toContain("밤에는 등대가 켜지지 않는다");
});

test("줄거리: 반전 선택을 바꾸면 장별 아웃라인에 표시만 하고, 다시 만들거나 승인하면 사라진다", async () => {
  const id = "d5";
  engine.draftStart(id, PREMISE);
  for (const s of ["questions", "world", "characters", "relations"] as StageId[]) await throughStage(id, s);
  await gen(id, "plot", "beats");
  // 후보를 고르기 전에는 아웃라인을 만들지 못한다
  expect(() => engine.draftGenerate(id, "plot", { backend: "mock", part: "chapters" })).toThrow(/후보를 먼저 고르세요/);
  pickFirst(id, "plot");
  await gen(id, "plot", "chapters");
  const v = structuredClone(stageOf(id, "plot").value) as { picks: DraftPick[] };
  v.picks[0]!.answer = v.picks[0]!.options[1]!;
  engine.draftEdit(id, "plot", v);
  expect(stageOf(id, "plot").parts.find((p) => p.name === "chapters")?.stale).toBe(true);
  // 장 목록은 그대로 남는다
  expect((stageOf(id, "plot").value as { chapters: unknown[] }).chapters).toHaveLength(2);
  await gen(id, "plot", "chapters");
  expect(stageOf(id, "plot").parts.find((p) => p.name === "chapters")?.stale).toBe(false);
});

test("확정 검사에 걸리면 작품에 쓰지 않고 문제를 돌려준다", async () => {
  const id = "d6";
  engine.draftStart(id, PREMISE);
  for (const s of ["questions", "world", "characters"] as StageId[]) await throughStage(id, s);
  await gen(id, "relations");
  pickFirst(id, "relations");
  const v = structuredClone(stageOf(id, "relations").value) as { relations: { a: string }[] };
  v.relations[0]!.a = "없는사람";
  engine.draftEdit(id, "relations", v);
  engine.draftApprove(id, "relations");
  for (const s of ["plot", "style"] as StageId[]) await throughStage(id, s);
  const r = engine.draftFinalize(id);
  expect(r.ok).toBe(false);
  expect(!r.ok && r.problems.join("\n")).toContain("'없는사람'");
  expect(existsSync(join(root, id, "bible", "entities"))).toBe(false);
  expect(engine.draftView(id).finalized).toBeUndefined();
});

test("생성 지시: 과업마다 지시가 있고, 견본 작품의 고유한 낱말을 넣지 않는다", () => {
  const tasks = ["draft_concept", "draft_select", "draft_questions", "draft_world", "draft_characters", "draft_relations", "draft_plot_beats", "draft_plot_chapters", "draft_style_examples", "draft_chat", "draft_redo"];
  expect([...DRAFT_TASKS].sort()).toEqual([...tasks].sort());
  const all = [DRAFT_SYSTEM, ...tasks.map((t) => taskText(t))].join("\n");
  for (const w of ["해무", "교정", "교열", "볼펜", "열쇠", "순경", "파출소", "이장", "소금", "갯벌", "돋보기", "윤하", "도현", "옥선", "정호", "안개", "등대", "선착장", "수첩", "실종"]) expect(all).not.toContain(w);
  // 11.5절 (사용자 결정): 버릇은 하나, 대사는 옮기기 어렵게
  expect(taskText("draft_characters")).toContain("인물마다 하나만");
  expect(taskText("draft_style_examples")).toContain("그대로 옮기기 어렵게");
  // 예시 대사: 행동 예시 장면은 빼고 대사 차별화에 집중한다 (2026-11-30 사용자 결정)
  const ex = taskText("draft_style_examples");
  for (const p of ["행동 예시 장면은 쓰지 않는다", "구어와 생활어로 쓴다", "어휘의 출처, 문장 길이"]) expect(ex).toContain(p);
  // 2026-11-16의 결정은 그대로 둔다
  expect(ex).toContain("짧은 문장을 연달아 놓지 않는다. 대명사 대신 관계가 드러나는 호칭을 쓴다.");
});

test("생성 지시: 승인한 단계는 고른 답만 싣는다", () => {
  const inputs = { premise: { premise: "전제 문장", title: "", genre: "", pov: "" }, questions: { picks: [{ id: "p1", label: "물음", options: ["가안", "나안", "다안"], answer: "나안", target: { kind: "answer" as const } }] } };
  const user = draftMessages("draft_world", inputs, { direction: "더 춥게" }).messages[1]!.content;
  expect(user).toContain("전제 문장");
  expect(user).toContain("나안");
  expect(user).not.toContain("가안");
  expect(user).toContain("# 작가의 방향 (가장 앞선다)\n더 춥게");
  expect(user.trimEnd().endsWith("과업: draft_world")).toBe(true);
});

test("생성 지시: 검증에서 나온 보완(속성 이름, 비밀 누설, 대명사, 말의 결)이 들어 있고, 뻔한 조합 장치는 없다", () => {
  expect(DRAFT_SYSTEM).toContain("속성 이름(attr)을 겹치지 않게");
  expect(DRAFT_SYSTEM).toContain("대명사");
  expect(DRAFT_SYSTEM).toContain("숨기는 사실과 반전은");
  // 사용자 결정 2026-11-19: obvious 칸과 점검을 뺐다
  for (const t of DRAFT_TASKS) expect(taskText(t)).not.toContain("obvious");
  expect(DRAFT_SYSTEM).not.toContain("obvious");
  // JSON 형식은 system이 아니라 JSON 과업에만. 대화는 보통 글 (system과 부딪치지 않게)
  expect(DRAFT_SYSTEM).not.toContain("JSON");
  expect(taskText("draft_world")).toContain("JSON 객체 하나로만");
  expect(taskText("draft_chat")).not.toContain("JSON 객체 하나로만");
  expect(taskText("draft_world", false)).not.toContain("JSON 객체 하나로만");
  expect(taskText("draft_characters")).toContain("말의 결이 겹치지 않게");
  // 문체 예문과 금지 표현을 만드는 과업은 없다 (사용자 결정 2026-11-26)
  expect(() => taskText("draft_style_voice")).toThrow();
  expect(DRAFT_SYSTEM).not.toContain("문체 예문");
  // obvious는 값에 남지 않는다
  const v = normalizeValue("world", { obvious: "x", places: [], rules: [], picks: [] }) as unknown as Record<string, unknown>;
  expect("obvious" in v).toBe(false);
});

test("후보 순서 섞기: 후보는 그대로 두고 순서만 바꾼다", () => {
  const raw = { picks: [{ label: "a", options: ["1", "2", "3"], answer: "" }, { label: "b" }], other: 1 };
  const seq = [0.1, 0.1];
  const out = shufflePicks(raw, () => seq.shift() ?? 0) as { picks: { options?: string[] }[]; other: number };
  expect(out.picks[0]!.options).toEqual(["2", "3", "1"]);
  expect([...out.picks[0]!.options!].sort()).toEqual(["1", "2", "3"]);
  expect(out.picks[1]!.options).toBeUndefined();
  expect(out.other).toBe(1);
  expect(raw.picks[0]!.options).toEqual(["1", "2", "3"]);
});

test("생성 지시: 하네스의 기본 집필 원칙과 기본 금지 표현이 들어 있다 (2026-11-18)", () => {
  // 설정의 모든 글: 문장과 낱말, 번역투, 기본 금지 표현
  expect(DRAFT_SYSTEM).toContain("숫자는 아라비아 숫자로 쓴다");
  expect(DRAFT_SYSTEM).toContain("번역투를 쓰지 않는다");
  expect(DRAFT_SYSTEM).toContain("피식 웃");
  expect(DRAFT_SYSTEM).not.toContain("(?:");
  // 인물별 예시: 본문 집필 원칙 전체 (화자 표식 문구는 뺀다)
  for (const t of ["draft_style_examples"]) {
    expect(taskText(t)).toContain("# 본문 집필 원칙");
    expect(taskText(t)).toContain("대사마다 반응 문단을 붙이지 않는다");
    expect(taskText(t)).not.toContain("화자 표식");
  }
  expect(taskText("draft_world")).not.toContain("# 본문 집필 원칙");
});

test("단계 대화: 말만 주고받고 값은 그대로다. 대화로 다시 만들면 대화가 지시에 실린다", async () => {
  const id = "dchat";
  engine.draftStart(id, PREMISE);
  await gen(id, "questions");
  const before = JSON.stringify(stageOf(id, "questions").value);
  expect(() => engine.draftChat(id, "questions", { backend: "mock", message: "  " })).toThrow(/비어/);
  engine.draftChat(id, "questions", { backend: "mock", message: "두 번째 질문을 더 날카롭게 하고 싶어요" });
  // 대화는 단계마다 하나씩 (생성과는 함께 돌 수 있다)
  expect(() => engine.draftChat(id, "questions", { backend: "mock", message: "또" })).toThrow(/아직 끝나지/);
  await engine.wait(id);
  const st = stageOf(id, "questions") as unknown as { value: unknown; chat: { role: string; text: string }[] };
  expect(st.chat.map((t) => t.role)).toEqual(["author", "ai"]);
  expect(st.chat[1]!.text).toContain("mock 대답");
  expect(JSON.stringify(st.value)).toBe(before);
  // 지난 대화는 차례대로 주고받은 메시지로 싣고, 마지막에 과업 줄을 붙인다
  const asm = chatMessages("questions", {}, st.value, st.chat as never, "다음 말");
  expect(asm.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
  expect(asm.messages.at(-1)!.content).toContain("과업: draft_chat");
  // 이 대화로 다시 만들기
  const d = draftMessages("draft_questions", {}, { chat: st.chat as never });
  expect(d.messages[1]!.content).toContain("# 작가와 나눈 대화");
  expect(d.messages[1]!.content).toContain("작가: 두 번째 질문을 더 날카롭게");
  engine.draftGenerate(id, "questions", { backend: "mock", useChat: true });
  await engine.wait(id);
  expect((stageOf(id, "questions") as unknown as { history: unknown[] }).history.length).toBe(1);
  // 대화 비우기
  engine.draftClearChat(id, "questions");
  expect((stageOf(id, "questions") as unknown as { chat: unknown[] }).chat).toEqual([]);
});

test("생성 지시: 장르 관습과 보통 말을 지키고 고유어 합성어를 지어내지 않는다 (2026-11-18)", () => {
  expect(DRAFT_SYSTEM).toContain("장르의 관습은 지킨다");
  expect(DRAFT_SYSTEM).toContain("고유어를 이어 붙인 낯선 말을 만들지 않는다");
  // 본문 집필 원칙에서 온 말 고르기 규칙
  expect(DRAFT_SYSTEM).toContain("흔히 쓰는 한자어와 외래어를 고유어로 바꾸거나");
  expect(DRAFT_SYSTEM).not.toContain("풀어 쓴다");
});

test("골라 다시 뽑기: 살린 항목은 그대로, 나머지만 같은 자리에서 바뀐다. 이것만 다시도 된다", async () => {
  const id = "dredo";
  engine.draftStart(id, PREMISE);
  await throughStage(id, "questions");
  await gen(id, "world");
  type W = { places: { name: string }[]; rules: { text: string }[] };
  const before = stageOf(id, "world").value as W;
  const nPlaces = before.places.length;
  const nRules = before.rules.length;
  // 규칙 0만 살리고 다시 뽑는다
  const keep = ["rules:0"];
  engine.draftGenerate(id, "world", { backend: "mock", keep });
  await engine.wait(id);
  const after = stageOf(id, "world").value as W;
  expect(after.places.length).toBe(nPlaces);
  expect(after.rules.length).toBe(nRules);
  expect(after.rules[0]).toEqual(before.rules[0]!);
  for (let i = 1; i < nRules; i++) expect(after.rules[i]!.text).toBe(`${before.rules[i]!.text} (다시)`);
  for (let i = 0; i < nPlaces; i++) expect(after.places[i]!.name).toBe(`${before.places[i]!.name} (다시)`);
  expect((stageOf(id, "world") as unknown as { history: unknown[] }).history.length).toBe(1);
  // 이것만 다시: 규칙 하나
  engine.draftGenerate(id, "world", { backend: "mock", only: ["rules:1"] });
  await engine.wait(id);
  const third = stageOf(id, "world").value as W;
  // mock은 지금 값을 못 보므로(지시에 없다) 기본 응답의 같은 자리에 " (다시)"를 붙인다
  expect(third.rules[1]!.text).toBe(`${before.rules[1]!.text} (다시)`);
  expect(third.rules[0]).toEqual(before.rules[0]!);
  expect(third.places).toEqual(after.places);
  // 없는 키, 모두 살림, 만들지 않은 부분은 막는다
  expect(() => engine.draftGenerate(id, "world", { backend: "mock", only: ["places:99"] })).toThrow(/없는 항목/);
  const all = [...third.places.map((_, i) => `places:${i}`), ...third.rules.map((_, i) => `rules:${i}`)];
  expect(() => engine.draftGenerate(id, "world", { backend: "mock", keep: all })).toThrow(/모두 살렸습니다/);
  engine.draftApprove(id, "world");
  expect(() => engine.draftGenerate(id, "characters", { backend: "mock", only: ["characters:0"] })).toThrow(/아직 만들지 않은/);
});

test("골라 다시 뽑기: 후보 묶음은 답을 비우고, 줄거리 뼈대를 바꾸면 장별 아웃라인에 표시한다", async () => {
  const id = "dredo2";
  engine.draftStart(id, PREMISE);
  for (const s of ["questions", "world", "characters", "relations"] as const) await throughStage(id, s);
  await gen(id, "plot", "beats");
  pickFirst(id, "plot");
  await gen(id, "plot", "chapters");
  engine.draftGenerate(id, "plot", { backend: "mock", part: "beats", only: ["picks:0"] });
  await engine.wait(id);
  const st = stageOf(id, "plot");
  const p = (st.value as { picks: DraftPick[] }).picks[0]!;
  expect(p.answer).toBe("");
  expect(p.options[0]).toContain("(다시)");
  expect(st.parts.find((x) => x.name === "chapters")!.stale).toBe(true);
});

test("동시 작업: 서로 다른 항목의 다시 뽑기는 함께 돌고 둘 다 남는다. 겹치면 막는다", async () => {
  const id = "dconc";
  engine.draftStart(id, PREMISE);
  await throughStage(id, "questions");
  await gen(id, "world");
  type W = { places: { name: string }[]; rules: { text: string }[] };
  const before = stageOf(id, "world").value as W;
  const a = engine.draftGenerate(id, "world", { backend: "mock", only: ["rules:0"] });
  const b = engine.draftGenerate(id, "world", { backend: "mock", only: ["rules:1", "places:0"] });
  expect(a.job).not.toBe(b.job);
  expect(engine.draftView(id).jobs.length).toBe(2);
  // 같은 항목, 통째로 다시 뽑기, 대안 넣기, 고치기는 막는다
  expect(() => engine.draftGenerate(id, "world", { backend: "mock", only: ["rules:1"] })).toThrow(/이미 다시 만드는 중/);
  expect(() => engine.draftGenerate(id, "world", { backend: "mock" })).toThrow(/이미 만드는 중/);
  expect(() => engine.draftEdit(id, "world", before)).toThrow(/만드는 중/);
  engine.draftChat(id, "world", { backend: "mock", message: "규칙이 너무 많나요?" });
  // 상한 3개
  expect(() => engine.draftGenerate(id, "world", { backend: "mock", only: ["rules:2"] })).toThrow(/3개까지/);
  // 다른 단계는 고칠 수 있고, 같은 단계에서 대화도 된다. 승인과 확정은 막는다
  const premise = stageOf(id, "premise").value as Record<string, string>;
  engine.draftEdit(id, "premise", { ...premise, genre: "미스터리" });
  expect(() => engine.draftApprove(id, "premise")).toThrow(/끝난 뒤에/);
  expect(() => engine.draftFinalize(id)).toThrow(/끝난 뒤에/);
  // 집필 실행도 막는다
  expect(() => engine.start(id, { backend: "mock" })).toThrow();
  await engine.wait(id);
  const after = stageOf(id, "world").value as W;
  expect(after.rules[0]!.text).toBe(`${before.rules[0]!.text} (다시)`);
  expect(after.rules[1]!.text).toBe(`${before.rules[1]!.text} (다시)`);
  expect(after.places[0]!.name).toBe(`${before.places[0]!.name} (다시)`);
  expect(after.rules[2]).toEqual(before.rules[2]!);
  expect((stageOf(id, "premise").value as Record<string, string>).genre).toBe("미스터리");
  expect((stageOf(id, "world") as unknown as { chat: unknown[] }).chat.length).toBe(2);
  expect(engine.draftView(id).jobs).toEqual([]);
  expect(engine.draftView(id).running).toBe(false);
});

test("동시 작업: 서로 다른 단계를 함께 만들고, 하나만 멈출 수 있다", async () => {
  const id = "dconc2";
  engine.draftStart(id, PREMISE);
  await throughStage(id, "questions");
  await throughStage(id, "world");
  await gen(id, "characters");
  // 질문 단계 다시 뽑기와 인물 단계 다시 뽑기를 함께
  const q = engine.draftGenerate(id, "questions", { backend: "mock" });
  const c = engine.draftGenerate(id, "characters", { backend: "mock", only: ["characters:0"] });
  expect(engine.stop(id, q.job)).toEqual({ stopped: true });
  expect(engine.stop(id, "job_없음")).toEqual({ stopped: false });
  await engine.wait(id);
  const ch = stageOf(id, "characters").value as { characters: { name: string }[] };
  expect(ch.characters[0]!.name).toContain("(다시)");
  expect(engine.draftView(id).jobs).toEqual([]);
  void c;
});

test("기획의 아웃라인: 지금 장까지만 싣고 뒤 장은 제목만, 반전과 결말은 마지막 장에서만 (2026-11-19)", async () => {
  const { outlineFor } = await import("./plan.ts");
  const outline = "# 줄거리 뼈대\n- 시작: 돌아온다\n\n# 1장 귀향\n- 배에서 내린다\n\n# 2장 침묵\n- 가게 주인이 숨긴다\n\n# 3장 진실\n- 범인이 드러난다";
  const ending = "# 반전과 결말\n- 반전: 범인은 가게 주인";
  const one = outlineFor(outline, ending, "ch1");
  expect(one).toContain("배에서 내린다");
  expect(one).toContain("# 2장 침묵 (뒤 장. 제목만)");
  expect(one).not.toContain("가게 주인이 숨긴다");
  expect(one).not.toContain("범인");
  const three = outlineFor(outline, ending, "ch3");
  expect(three).toContain("범인이 드러난다");
  expect(three).toContain("반전: 범인은 가게 주인");
  // 장 머리가 없는 아웃라인은 그대로, 반전은 싣지 않는다
  expect(outlineFor("자유롭게 쓴 아웃라인", ending, "ch1")).toBe("자유롭게 쓴 아웃라인");
});

test("골라 다시 뽑기: 다시 만들 항목의 지금 값은 숨기고 버린 안 한 줄만 보여 준다 (2026-11-20)", async () => {
  const { redoMessages } = await import("./draft-flow.ts");
  const current = {
    pov: "에린의 1인칭",
    characters: [
      { id: "ent_a", name: "에린", aliases: [], major: true, summary: "주인공", traits: [{ attr: "직업", value: "무면허 마법사" }], inner: "증명하고 싶다" },
      { id: "ent_b", name: "마라", aliases: [], major: true, summary: "길드에서 파견된 감독관", traits: [{ attr: "직업", value: "왕국 중부 재난 조사 담당 파견 마법사" }], inner: "판단을 미루고 싶다" },
    ],
    picks: [],
  };
  const user = redoMessages("characters", "main", {}, current, ["characters:1"]).messages[1]!.content;
  expect(user).toContain("# 버린 안");
  expect(user).toContain("- characters:1: 마라: 길드에서 파견된 감독관");
  // 버린 인물의 세부(직업, 마음속 갈등)는 어디에도 싣지 않는다. 살린 인물은 그대로
  expect(user).not.toContain("재난 조사 담당 파견 마법사");
  expect(user).not.toContain("판단을 미루고 싶다");
  expect(user).toContain("무면허 마법사");
  expect(user).toContain("(다시 만들 자리: characters:1)");
  // 답의 형식은 다시 뽑기 과업의 것 하나만
  expect(user.split("JSON 객체 하나로만").length).toBe(2);
});

test("옛 초안: 뺀 '문체 예문과 금지 표현' 부분의 값이 남아 있어도 읽히고, 승인과 확정이 된다 (2026-11-26)", async () => {
  const id = "d-legacy";
  engine.draftStart(id, PREMISE);
  for (const s of ["questions", "world", "characters", "relations", "plot"] as StageId[]) await throughStage(id, s);
  await gen(id, "style", "examples");
  // 옛 꼴로 되돌려 쓴다: voice 부분, 답이 빈 문체 예문 후보, 금지 표현, 바뀜 표시, 이전 결과
  const file = join(root, id, "draft", "stages", "style.json");
  const f = JSON.parse(readFileSync(file, "utf8")) as { value: Record<string, unknown>; parts: Record<string, string>; partsStale: string[]; history: unknown[] };
  const old = {
    ...f.value,
    voice: "옛 문체 예문 칸",
    banned: [{ phrase: "심장이 쿵쾅거렸다", replace: "가슴이 뛰었다" }],
    picks: [{ id: "p1", label: "문체 예문", options: ["가 예문", "나 예문", "다 예문"], answer: "", target: { kind: "voice" } }],
  };
  f.history.push({ at: "2026-11-20T00:00:00.000Z", why: "generate", value: old, parts: { ...f.parts, voice: "2026-11-20T00:00:00.000Z" } });
  f.value = old;
  f.parts = { ...f.parts, voice: "2026-11-20T00:00:00.000Z" };
  f.partsStale = ["voice"];
  writeFileSync(file, JSON.stringify(f));

  const st = stageOf(id, "style");
  expect(st.status).toBe("generated");
  expect(st.parts).toEqual([{ name: "examples", generated: f.parts.examples!, stale: false }]);
  expect(Object.keys(st.value as object).sort()).toEqual(["examples", "principles"]);
  // 이전 결과로 되돌려도 뺀 값은 돌아오지 않는다
  engine.draftRestore(id, "style", st.history.at(-1)!.index);
  expect(Object.keys(stageOf(id, "style").value as object).sort()).toEqual(["examples", "principles"]);
  // 답이 빈 옛 문체 예문 후보가 승인을 막지 않는다
  engine.draftApprove(id, "style");
  expect(stageOf(id, "style").status).toBe("approved");
  // 다른 단계의 지시에 실리는 값에도 없다
  await gen(id, "world");
  const worldCall = readFileSync(join(root, id, "draft", "calls.jsonl"), "utf8").split("\n").filter(Boolean).at(-1)!;
  expect(worldCall).toContain("## 말투와 문체");
  expect(worldCall).not.toContain("옛 문체 예문 칸");
  expect(worldCall).not.toContain("심장이 쿵쾅거렸다");
  pickFirst(id, "world");
  engine.draftApprove(id, "world");
  for (const s of ["characters", "relations", "plot", "style"] as StageId[]) if (stageOf(id, s).status !== "approved") engine.draftApprove(id, s);
  const r = engine.draftFinalize(id);
  expect(r).toMatchObject({ ok: true });
  expect(readFileSync(join(root, id, "bible", "voice.md"), "utf8")).toBe("");
});

test("옛 초안: 승인해 둔 값이 옛 꼴이어도 승인 상태가 풀리지 않고, 뺀 부분만 만든 단계는 빈 단계로 읽는다 (2026-11-26)", async () => {
  const id = "d-legacy2";
  engine.draftStart(id, PREMISE);
  await throughStage(id, "questions");
  await throughStage(id, "style");
  const dir = join(root, id, "draft");
  const extra = { voice: "", banned: [{ phrase: "알 수 없는 감정" }], picks: [{ id: "p1", label: "문체 예문", options: ["가", "나", "다"], answer: "나", target: { kind: "voice" } }] };
  const file = JSON.parse(readFileSync(join(dir, "stages", "style.json"), "utf8")) as { value: Record<string, unknown>; parts: Record<string, string> };
  const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { stages: Record<string, { approved: Record<string, unknown> }> };
  file.value = { ...file.value, ...extra };
  file.parts = { ...file.parts, voice: "2026-11-20T00:00:00.000Z" };
  state.stages.style!.approved = { ...state.stages.style!.approved, ...extra };
  writeFileSync(join(dir, "stages", "style.json"), JSON.stringify(file));
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  expect(stageOf(id, "style").status).toBe("approved");
  // 다시 승인해도 값이 같으므로 다른 단계에 바뀜 표시가 붙지 않는다
  await throughStage(id, "world");
  engine.draftApprove(id, "style");
  expect(stageOf(id, "world").status).toBe("approved");

  // 뺀 부분만 만들어 둔 경우
  writeFileSync(join(dir, "stages", "style.json"), JSON.stringify({ value: { examples: [], principles: [], ...extra }, parts: { voice: "2026-11-20T00:00:00.000Z" }, partsStale: [], history: [] }));
  const st = stageOf(id, "style");
  expect(st.status).toBe("empty");
  expect(st.value).toBeUndefined();
  expect(() => engine.draftApprove(id, "style")).toThrow(/승인할 내용이 없습니다/);
});

test("관계와 비밀: 숨기는 사실은 후보로만 받고, 비워 두면 비밀을 두지 않는다. 모델이 미리 고른 답은 비운다 (2026-11-28)", async () => {
  const id = "d-secret";
  engine.draftStart(id, PREMISE);
  for (const s of ["questions", "world", "characters"] as StageId[]) await throughStage(id, s);
  // 모델이 secrets에 바로 넣고 후보의 답까지 골라 온 경우
  mockScript.draft_relations = () =>
    JSON.stringify({
      relations: [],
      secrets: [{ owner: "서윤하", attr: "몰래 넣은 비밀", text: "모델이 바로 넣은 사실", knownTo: ["서윤하"] }],
      address: [],
      picks: [
        { label: "서윤하가 숨기는 것", options: ["가 사실", "나 사실", "다 사실"], answer: "가 사실", target: { kind: "secret", owner: "서윤하", attr: "숨기는 일", knownTo: ["서윤하"] } },
        { label: "강도현이 숨기는 것", options: ["라 사실", "마 사실", "바 사실"], answer: "", target: { kind: "secret", owner: "강도현", attr: "숨기는 일", knownTo: ["강도현"] } },
      ],
    });
  try {
    await gen(id, "relations");
  } finally {
    delete mockScript.draft_relations;
  }
  const v = structuredClone(stageOf(id, "relations").value) as { secrets: unknown[]; picks: DraftPick[] };
  expect(v.secrets).toEqual([]);
  expect(v.picks.map((p) => p.answer)).toEqual(["", ""]);
  // 하나만 고르고 하나는 비운 채 승인할 수 있다
  v.picks[1]!.answer = "마 사실";
  engine.draftEdit(id, "relations", v);
  engine.draftApprove(id, "relations");
  expect(stageOf(id, "relations").status).toBe("approved");
  for (const s of ["plot", "style"] as StageId[]) await throughStage(id, s);
  const r = engine.draftFinalize(id);
  expect(r).toMatchObject({ ok: true });
  const bible = loadBible(join(root, id, "bible"), STATUS);
  const secrets = bible.facts.filter((f) => f.attr === "숨기는 일").map((f) => [f.subject, f.value]);
  expect(secrets).toEqual([["ent_dohyun", "마 사실"]]);
  expect(bible.facts.some((f) => f.value === "모델이 바로 넣은 사실")).toBe(false);
});

test("생성 지시: 관계와 비밀은 secrets를 비우고, 후보의 이름은 어느 후보에나 맞게 짓는다 (2026-11-28)", () => {
  const t = taskText("draft_relations");
  expect(t).toContain("secrets: 빈 배열로 낸다");
  expect(t).toContain("비워 두어 그 인물에게 비밀을 두지 않을 수 있다");
  expect(t).toContain("어느 것을 골라도 맞는 짧은 이름");
});

test("생성 지시: 인물의 성격은 주요 인물마다 후보로만 내고, 다루는 방식과 까닭을 함께 묶는다 (2026-11-28)", () => {
  const t = taskText("draft_characters");
  expect(t).toContain("성격은 traits에 쓰지 않는다");
  expect(t).toContain("주요 인물마다 성격 후보를 3개씩");
  expect(t).toContain("같은 기질의 후보가 여러 인물에게 되풀이되지 않게");
  expect(t).not.toContain("- 다루는 방식:");
  expect(t).not.toContain("- 까닭:");
});

test("mock 인물: 주요 인물의 성격은 traits에 없고 인물마다 후보 하나로 온다", () => {
  const v = JSON.parse(mockDraftReply("draft_characters")!) as { characters: { name: string; major?: boolean; traits: { attr: string }[] }[]; picks: { target: { kind: string; character?: string; attr?: string } }[] };
  const majors = v.characters.filter((c) => c.major);
  for (const c of majors) expect(c.traits.some((x) => x.attr === "성격")).toBe(false);
  const picked = v.picks.filter((p) => p.target.kind === "trait" && p.target.attr === "성격").map((p) => p.target.character);
  expect(picked.sort()).toEqual(majors.map((c) => c.name).sort());
});

test("생성 지시: 장소 id, 사건의 당사자, 관계와 호칭의 범위 (2026-11-28)", () => {
  expect(taskText("draft_world")).toContain('"id": "ent_영문", "name": "장소 이름"');
  const c = taskText("draft_characters");
  expect(c).toContain("사건의 당사자");
  expect(c).toContain("돕는 사람만으로 인물표를 채우지 않는다");
  const r = taskText("draft_relations");
  expect(r).toContain("그저 아는 사이인 쌍은 쓰지 않는다");
  expect(r).toContain("실제로 말을 주고받는 쌍");
});

test("완전 자동 초안(draftAuto): 한 줄 전제만으로 끝까지 자동 생성·문체 프리셋 적용·원클릭 확정까지 돈다", async () => {
  const id = "d-auto";
  engine.draftStart(id, { premise: "실종된 아버지를 찾아 고향 섬에 돌아온 딸이 마을의 침묵과 부딪친다" });
  const { started } = engine.draftAuto(id, { backend: "mock" });
  expect(started).toBe(true);
  await engine.wait(id);

  const view = engine.draftView(id);
  expect(view.stages.map((s) => s.status)).toEqual(Array(7).fill("approved"));
  expect(view.voicePreset).toBe("dry");
  expect(view.metrics?.valid).toBe(true);
  // 컨셉에서 빈 장르·시점·제목을 보완했다
  const prem = stageOf(id, "premise").value as { title: string; genre: string; pov: string };
  expect(prem.genre).toBeTruthy();
  expect(prem.pov).toBeTruthy();

  // 사후에 한 단계를 고쳐도 autoApprove: true로 원클릭 확정된다
  const w = structuredClone(stageOf(id, "world").value) as { rules: { title?: string; text: string }[] };
  w.rules[0]!.text += " (수정)";
  engine.draftEdit(id, "world", w);
  expect(stageOf(id, "world").status).toBe("generated");
  const fin = engine.draftFinalize(id, { autoApprove: true });
  expect(fin).toMatchObject({ ok: true });
  expect(loadBible(join(root, id, "bible"), STATUS).warnings).toEqual([]);
});

test("예시 지시: 행동 예시 장면(scenes)을 빼고 예시 대사(lines)에 집중한다", () => {
  const t = taskText("draft_style_examples");
  expect(t).toContain("행동 예시 장면은 쓰지 않는다");
  expect(t).not.toContain('"scenes":');
  expect(taskText("draft_concept")).toContain("voicePreset");
  expect(taskText("draft_select")).toContain("choices");
});
