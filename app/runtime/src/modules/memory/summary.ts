// 요약 (4부). 장면 요약과 챕터 요약을 만들고, 조립에 실을 요약을 계단식 창으로 고른다.

import { type Assembled, coefOf, type Ctx, factLine, nameOf, tokens } from "../../core/assemble/assemble.ts";
import type { Bible } from "../../core/bible.ts";
import type { RunOptions, Step } from "../../core/kernel/module.ts";
import type { Caller } from "../../core/llm.ts";
import type { Work } from "../../core/store.ts";
import type { AssemblyCheckpoint, Fact, Id, Node, RunRecord, StepRecord, Summary } from "../../core/types.ts";
import { hash, newId, nowIso } from "../../core/util.ts";
import { computeState } from "./state.ts";

type Entry = AssemblyCheckpoint["entries"][number];

/**
 * 요약 구역 (4부 6.2절, 계단식 창). 체크포인트의 항목을 그대로 두고 뒤에 장면 요약을 붙인다.
 * 위 계단(summaryUpper)을 넘으면 오래된 닫힌 챕터부터 챕터 요약으로 바꾸고, 아래 계단(summaryLower)까지 줄인 뒤 새 체크포인트를 남긴다.
 * 그래서 계단을 넘기 전까지는 이 구역의 글이 앞부분을 바꾸지 않고 늘어나기만 한다 (프롬프트 캐시).
 */
export function summaryZone(ctx: Ctx, windowNode?: Id, opts: { persist?: boolean } = {}): { text: string; dropped: number; chapters: number; warnings: string[] } {
  const b = ctx.work.config.budget;
  const scenes = ctx.path.filter((n) => n.body && n.id !== windowNode);
  const index = new Map(ctx.path.filter((n) => n.body).map((n, i) => [n.id, i]));
  const sceneSum = new Map<Id, Summary>();
  const chapterSum = new Map<Id, Summary>();
  for (const s of ctx.summaries) (s.level === "chapter" ? chapterSum : sceneSum).set(s.node, s);
  const warnings: string[] = [];
  const render = (e: Entry): string => {
    if (e.kind === "chapter") {
      const s = chapterSum.get(e.node);
      if (s?.stale) warnings.push(`챕터 ${e.chapter} 요약은 고친 장면이 반영되지 않은 옛 요약이다`);
      return `- [챕터 ${e.chapter} 요약] ${s?.text ?? "(요약 없음)"}`;
    }
    const s = sceneSum.get(e.node);
    const p = ctx.view.presences.get(e.node);
    const cast = p?.cast.length ? ` (출연: ${p.cast.map((c) => nameOf(ctx.view, c)).join(", ")})` : "";
    return `- 장면 ${(index.get(e.node) ?? 0) + 1}${cast}: ${s?.text ?? "(요약 없음)"}`;
  };
  const sceneIds = new Set(scenes.map((n) => n.id));
  // 경로 위의 가장 나중 체크포인트. 항목이 모두 경로에 있고 bible이 같아야 쓴다
  const cp = ctx.work
    .checkpoints()
    .filter((c) => sceneIds.has(c.node) && c.bible === ctx.bible.hash && c.entries.every((e) => index.has(e.node)))
    .sort((a, z) => index.get(a.node)! - index.get(z.node)!)
    .pop();
  let entries: Entry[] = cp ? [...cp.entries] : [];
  let coef = cp?.coefficient ?? coefOf(ctx);
  const start = cp ? scenes.findIndex((n) => n.id === cp.node) + 1 : 0;
  let chapters = 0;
  let dropped = 0;
  const size = () => tokens(entries.map(render).join("\n").length, coef);
  for (const n of scenes.slice(start)) {
    entries.push({ kind: "scene", node: n.id });
    if (size() <= b.summaryUpper) continue;
    // 계단을 넘었다: 아래 계단까지 줄인다
    coef = coefOf(ctx);
    while (size() > b.summaryLower) {
      const closer = entries.find((e) => e.kind === "scene" && chapterSum.has(e.node));
      if (!closer) break;
      const ch = ctx.path.find((x) => x.id === closer.node)?.chapter;
      const first = entries.findIndex((e) => e.kind === "scene" && ctx.path.find((x) => x.id === e.node)?.chapter === ch);
      const last = entries.indexOf(closer);
      entries = [...entries.slice(0, first), { kind: "chapter", node: closer.node, chapter: ch }, ...entries.slice(last + 1)];
      chapters++;
    }
    while (size() > b.summaryLower && entries.length > 1) {
      entries.shift();
      dropped++;
    }
    if (opts.persist && !ctx.work.checkpoints().some((c) => c.node === n.id && c.bible === ctx.bible.hash)) {
      ctx.work.addCheckpoint({ node: n.id, entries, coefficient: coef, bible: ctx.bible.hash, at: new Date().toISOString() });
    }
  }
  const lines = entries.map(render);
  return { text: lines.length ? `# 지난 이야기\n${lines.join("\n")}` : "", dropped, chapters, warnings: [...new Set(warnings)] };
}

export function summarizeMessages(ctx: Ctx, body: string, cast: string[]): Assembled {
  return {
    messages: [
      { role: "system", content: "너는 소설 장면을 요약한다. 꾸미지 않은 평서문으로 쓴다." },
      {
        role: "user",
        content: `# 등장 인물\n${cast.join(", ")}\n\n# 장면\n${body}\n\n# 과업\n과업: summarize\n이 장면에서 일어난 일을 3~5문장으로 요약한다. 인물 이름은 위 목록대로 쓴다. 요약만 낸다.`,
      },
    ],
    refs: {},
    meta: [],
  };
}

/** 챕터 요약 (4부 4.2절). 장면 요약들과 그 챕터의 사건 사실. 원문은 주지 않는다 */
export function chapterSummaryMessages(ctx: Ctx, chapter: string, sceneSummaries: string[], events: Fact[]): Assembled {
  const user = [
    `# 챕터 ${chapter}의 장면 요약 (순서대로)\n${sceneSummaries.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
    events.length ? `# 이 챕터에서 일어난 사건\n${events.map((f) => `- ${factLine(ctx.view, f)}`).join("\n")}` : "",
    `# 과업\n과업: chapter\n이 챕터에서 일어난 일을 장면 요약들보다 짧게 요약한다. 인물 이름과 주어를 분명히 쓴다. 사건 목록에 있는 일은 빠뜨리지 않는다. 요약만 낸다.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { messages: [{ role: "system", content: "너는 소설의 챕터를 요약한다. 꾸미지 않은 평서문으로 쓴다." }, { role: "user", content: user }], refs: {}, meta: [] };
}

/** 챕터 요약의 입력 해시: 그 챕터 장면 요약들 (4부 7절) */
export function chapterInputs(work: Work, last: Node): { scenes: Node[]; sums: string[]; inputs: string } {
  const path = work.path(last.id);
  const scenes = path.filter((n) => n.body && n.chapter === last.chapter);
  const summaries = work.summaries();
  const sums = scenes.map((n) => summaries.filter((s) => s.level === "scene" && s.node === n.id).pop()?.text ?? "(요약 없음)");
  return { scenes, sums, inputs: hash(sums.join("\n")) };
}

/** 챕터가 닫힐 때의 챕터 요약 (4부 4절). 고친 챕터는 따라잡기가 이것만 다시 부른다 */
export async function chapterSummary(work: Work, bible: Bible, caller: Caller, run: RunRecord, last: Node, opts: RunOptions, step: Step) {
  const path = work.path(last.id);
  const { scenes, sums, inputs } = chapterInputs(work, last);
  const view = computeState(work, bible, path);
  const ctx: Ctx = { work, bible, view, path, summaries: work.summaries() };
  const started = nowIso();
  opts.log(`[챕터 요약] ${last.chapter}: 장면 ${scenes.length}개`);
  const sceneIds = new Set(scenes.map((n) => n.id));
  const events = view.facts.filter((f) => f.category === "event" && f.evidence && sceneIds.has(f.evidence.node));
  const r = await caller.call("summarize", "chapter-summary", chapterSummaryMessages(ctx, last.chapter ?? "", sums, events));
  work.addSummary({ id: newId("sum"), level: "chapter", node: last.id, from: scenes[0]?.id, chapter: last.chapter, text: r.text.trim(), run: run.id, created: nowIso(), inputs });
  step({ stage: "chapter-summary", unit: last.id, status: "done", calls: [r.callId], started });
}

export async function summarizeNode(work: Work, bible: Bible, caller: Caller, run: RunRecord, node: Node, step: (s: Omit<StepRecord, "seq" | "ended">) => void) {
  const started = nowIso();
  const view = computeState(work, bible, work.path(node.id));
  const ctx: Ctx = { work, bible, view, path: work.path(node.id), summaries: [] };
  const cast = [...view.entities.values()].filter((e) => [e.name, ...e.aliases].some((n) => node.body!.includes(n))).map((e) => e.name);
  const r = await caller.call("summarize", "summarize", summarizeMessages(ctx, node.body!, cast));
  work.addSummary({ id: newId("sum"), level: "scene", node: node.id, chapter: node.chapter, text: r.text.trim(), run: run.id, created: nowIso(), inputs: hash(node.body!) });
  step({ stage: "summarize", unit: node.id, status: "done", calls: [r.callId], started });
}
