// 지시문 기준선. mock으로 집필 루프와 초안 만들기를 돌려, 모든 호출의 과업 이름과 메시지를 한 파일에 적는다.
// 구조만 바꾸는 작업(코드 옮기기) 앞뒤로 돌려 두 파일이 글자 그대로 같은지 본다.
//   bun test/baseline.ts <출력 파일>
// 실제 모델은 부르지 않는다.

import "../src/harness.ts";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DraftPick, StageId } from "../src/modules/plot/draft-flow.ts";
import { runScenes } from "../src/core/kernel/loop.ts";
import { mockScript } from "../src/core/mock.ts";
import { initWork } from "../src/core/sample.ts";
import { Work } from "../src/core/store.ts";
import { Engine } from "../src/engine.ts";

const out = process.argv[2];
if (!out) throw new Error("출력 파일을 주세요");

const MOCK = { backend: "mock" as const, model: "mock" };
const lines: string[] = [];
const readCalls = (file: string) =>
  readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { recipe: string; messages: { role: string; content: string }[] });
const dump = (label: string, calls: { recipe: string; messages: { role: string; content: string }[] }[]) => {
  calls.forEach((c, i) => {
    lines.push(`\n######## ${label} #${i + 1} ${c.recipe}`);
    for (const m of c.messages) lines.push(`---- ${m.role}\n${m.content}`);
  });
};

// 1) 집필 루프: 예제 작품, 챕터가 닫히게 장면 수 상한을 2로 둔다 (챕터 요약, 문체 판정까지)
{
  const dir = mkdtempSync(join(tmpdir(), "baseline-"));
  try {
    initWork(join(dir, "w"), { sample: true });
    const w0 = new Work(join(dir, "w"));
    w0.saveConfig({ ...w0.config, chapterMaxScenes: 2, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false } });
    const work = new Work(join(dir, "w"));
    // 실행 id는 초 단위 시각에 무작위 꼬리가 붙어 이름순이 실행 순서와 다를 수 있다. 돌린 순서대로 적는다
    const runs: string[] = [];
    for (let i = 0; i < 2; i++) runs.push((await runScenes(work, { count: 2, override: MOCK, log: () => {} })).id);
    runs.forEach((r, i) => dump(`run${i + 1}`, readCalls(work.p("runs", r, "calls.jsonl"))));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 2) 초안 만들기: 전제부터 문체까지, 골라 다시 뽑기와 대화 한 번씩
{
  const root = mkdtempSync(join(tmpdir(), "baseline-draft-"));
  const engine = new Engine(root);
  try {
    const id = "b1";
    engine.draftStart(id, { premise: "실종된 아버지를 찾아 고향 섬에 돌아온 딸이 마을의 오래된 침묵과 부딪친다", title: "안개가 삼킨 섬", genre: "미스터리", pov: "딸의 1인칭" });
    const gen = async (stage: StageId, extra: Record<string, unknown> = {}) => {
      engine.draftGenerate(id, stage, { backend: "mock", ...extra });
      await engine.wait(id);
    };
    const pick = (stage: StageId) => {
      const v = structuredClone(engine.draftView(id).stages.find((s) => s.id === stage)!.value) as { picks: DraftPick[] };
      for (const p of v.picks) p.answer = p.target.kind === "voice" ? "" : p.options[0]!;
      engine.draftEdit(id, stage, v);
    };
    await gen("questions");
    pick("questions");
    engine.draftApprove(id, "questions");
    await gen("world");
    await gen("world", { only: ["rules:0"], direction: "더 춥게" });
    engine.draftChat(id, "world", { backend: "mock", message: "규칙이 너무 많지 않나요?" });
    await engine.wait(id);
    await gen("world", { useChat: true });
    pick("world");
    engine.draftApprove(id, "world");
    for (const s of ["characters", "relations"] as StageId[]) {
      await gen(s);
      pick(s);
      engine.draftApprove(id, s);
    }
    await gen("plot", { part: "beats" });
    pick("plot");
    await gen("plot", { part: "chapters" });
    engine.draftApprove(id, "plot");
    await gen("style", { part: "examples" });
    await gen("style", { part: "voice" });
    pick("style");
    engine.draftApprove(id, "style");
    dump("draft", readCalls(join(root, id, "draft", "calls.jsonl")));
    engine.draftFinalize(id);
    // 확정한 작품의 첫 장면 (아웃라인 자르기와 첫 장면 지시가 실린다)
    engine.start(id, { backend: "mock", count: 1 });
    await engine.wait(id);
    const runs = readdirSync(join(root, id, "runs")).sort();
    runs.forEach((r, i) => dump(`first${i + 1}`, readCalls(join(root, id, "runs", r, "calls.jsonl"))));
  } finally {
    engine.closeAll();
    rmSync(root, { recursive: true, force: true });
  }
}

// 3) 검수가 지적을 낼 때에만 실리는 블록: 계약 오류(errors), 문단 재작성, 전체 재생성(avoid), 설정 재주입(reinforce), 같은 자리 다시 쓰기(original, direction)
{
  const dir = mkdtempSync(join(tmpdir(), "baseline-repair-"));
  let reviews = 0;
  const DRIFT = { rule: "voice.drift", quote: "7번 부표는 섬 북쪽 암초 근처야", entity: "강도현", message: "도현의 말투가 설정과 다르다" };
  mockScript.review = () => {
    reviews++;
    const findings: unknown[] = [DRIFT];
    // 첫 검수만 hard를 낸다: 문단 재작성으로 안 고쳐져 전체 재생성까지 간다
    if (reviews === 1) findings.push({ rule: "contract.mustnot", quote: "그럼 아버지는 왜 거기를 적어 두셨을까요?", basis: ["n1"], message: "금지한 일이 일어났다" });
    return JSON.stringify({ must: [{ id: "m1", status: "done", quote: "7번 부표는 섬 북쪽 암초 근처야" }], findings });
  };
  // 첫 기획은 읽지 못할 답을 내어 다시 기획하게 한다
  mockScript.plan = () => {
    delete mockScript.plan;
    return "계약을 내지 못했습니다";
  };
  try {
    initWork(join(dir, "w"), { sample: true });
    const w0 = new Work(join(dir, "w"));
    w0.saveConfig({ ...w0.config, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false } });
    const work = new Work(join(dir, "w"));
    const runs = [
      (await runScenes(work, { count: 2, override: MOCK, log: () => {} })).id,
      (await runScenes(work, { count: 1, reroll: "n_first", direction: "같은 사건을 더 차분하게", override: MOCK, log: () => {} })).id,
    ];
    runs.forEach((r, i) => dump(`repair${i + 1}`, readCalls(work.p("runs", r, "calls.jsonl"))));
  } finally {
    delete mockScript.review;
    delete mockScript.plan;
    rmSync(dir, { recursive: true, force: true });
  }
}

// 4) 시나리오로 돌아가기: 첫 검수가 시나리오 단계의 오류를 지목하면 기획이 '고칠 계약'을 받아 다시 쓰고, 집필과 검수가 다시 돈다
{
  const dir = mkdtempSync(join(tmpdir(), "baseline-replan-"));
  let reviews = 0;
  mockScript.review = () =>
    JSON.stringify({
      must: [{ id: "m1", status: "done", quote: "7번 부표는 섬 북쪽 암초 근처야" }],
      findings: reviews++ === 0 ? [{ rule: "scenario.flaw", quote: "두 사람은 도현의 작은 배에 올랐다", basis: ["s5"], message: "포구에 있던 두 사람이 설명 없이 배 위에 있다" }] : [],
    });
  try {
    initWork(join(dir, "w"), { sample: true });
    const w0 = new Work(join(dir, "w"));
    w0.saveConfig({ ...w0.config, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false } });
    const work = new Work(join(dir, "w"));
    const run = await runScenes(work, { count: 1, override: MOCK, log: () => {} });
    dump("replan1", readCalls(work.p("runs", run.id, "calls.jsonl")));
  } finally {
    delete mockScript.review;
    rmSync(dir, { recursive: true, force: true });
  }
}

// 5) 아웃라인 진도: 끝난 항목 표시, 장면 수 상한에서 닫힐 때의 넘기는 지시, 다음 장으로 넘어온 항목. 기획 호출만 적는다
{
  const dir = mkdtempSync(join(tmpdir(), "baseline-outline-"));
  try {
    initWork(join(dir, "w"), { sample: true });
    const w0 = new Work(join(dir, "w"));
    w0.saveConfig({ ...w0.config, chapterMaxScenes: 2, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false } });
    writeFileSync(
      w0.p("plan", "outline.md"),
      "# 줄거리 뼈대\n- 시작: 일지를 찾는다\n\n# 1장 일지\n- 서윤이 일지를 찾는다\n\n# 2장 부표\n- 도현이 부표의 위치를 찾는다\n- 두 사람이 부표로 간다\n- 백순자가 포구에서 두 사람을 지켜본다\n\n# 3장 침묵\n- 백순자가 입을 연다\n",
      "utf8",
    );
    const work = new Work(join(dir, "w"));
    const run = await runScenes(work, { count: 4, override: MOCK, log: () => {} });
    // 챕터가 닫힐 때의 아웃라인 갱신 호출도 함께 적는다 (2026-11-25)
    dump("outline1", readCalls(work.p("runs", run.id, "calls.jsonl")).filter((c) => c.recipe === "plan" || c.recipe === "outline-update"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

writeFileSync(out, lines.join("\n"), "utf8");
console.log(`호출 ${lines.filter((l) => l.startsWith("\n########")).length}개를 적었습니다: ${out}`);
