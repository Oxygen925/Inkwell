// 지시문 기준선. mock으로 집필 루프와 초안 만들기를 돌려, 모든 호출의 과업 이름과 메시지를 한 파일에 적는다.
// 구조만 바꾸는 작업(코드 옮기기) 앞뒤로 돌려 두 파일이 글자 그대로 같은지 본다.
//   bun test/baseline.ts <출력 파일>
// 실제 모델은 부르지 않는다.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DraftPick, StageId } from "../src/core/draft-flow.ts";
import { runScenes } from "../src/core/loop.ts";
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
    for (let i = 0; i < 2; i++) await runScenes(work, { count: 2, override: MOCK, log: () => {} });
    const runs = readdirSync(work.p("runs")).sort();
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

writeFileSync(out, lines.join("\n"), "utf8");
console.log(`호출 ${lines.filter((l) => l.startsWith("\n########")).length}개를 적었습니다: ${out}`);
