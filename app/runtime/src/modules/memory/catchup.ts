// 따라잡기와 수용 뒤 상태 갱신 (3부 8절, 6부 2.3절). 경로에서 추출이나 요약이 빠진 노드를 채운다.

import type { Bible } from "../../core/bible.ts";
import type { RunOptions } from "../../core/kernel/module.ts";
import type { Caller } from "../../core/llm.ts";
import type { Work } from "../../core/store.ts";
import { styleJudge } from "../../core/style/engine.ts";
import type { Node, NodeId, RunRecord, SceneContract, StepRecord } from "../../core/types.ts";
import { nowIso } from "../../core/util.ts";
import { extractNode } from "./extract.ts";
import { computeState, resolveDelta } from "./state.ts";
import { chapterInputs, chapterSummary, summarizeNode } from "./summary.ts";

/** 경로에서 추출이나 요약이 빠진 노드를 채운다 (6부 2.3절) */
export async function catchUp(work: Work, bible: Bible, caller: Caller, run: RunRecord, opts: RunOptions, step: (s: Omit<StepRecord, "seq" | "ended">) => void) {
  const path = work.path();
  const marks = work.marks();
  const unextracted = new Set(marks.filter((m) => m.kind === "unextracted").map((m) => m.node));
  const sums = work.summaries();
  const summarized = new Set(sums.filter((s) => s.level === "scene").map((s) => s.node));
  const pendingRe = reextractRequests(work);
  for (const n of path.filter((x) => x.body)) {
    // 앞 노드의 추출이 뒤 노드의 상태에 들어가므로 노드마다 다시 계산한다
    const view = computeState(work, bible, path);
    const re = pendingRe.has(n.sameAs ?? n.id); // 표시는 본문 노드에 붙는다
    if (re || (!view.extracted.has(n.id) && !unextracted.has(n.id))) {
      opts.log(`[따라잡기] ${n.id} ${re ? "다시 추출 (작가 요청)" : "추출"}`);
      const latest = new Map(work.deltas().filter((d) => d.kind !== "manual").map((d) => [d.node, d]));
      // 다시 추출이면 그 노드의 예전 연산, 고친 장면이면 원본의 연산에서 opId와 만든 id를 물려받는다
      const prev = resolveDelta(latest, re ? n.id : (n.revises ?? "")).delta?.ops;
      const contract = n.contract ? work.contracts().find((c) => c.id === n.contract) : undefined;
      await extractNode(work, bible, caller, run, n, contract?.introduces ?? [], opts, step, { prev });
      if (re) work.addMark({ node: n.id, kind: "reextract-done", by: run.id, at: nowIso() });
    }
    if (!summarized.has(n.id)) {
      opts.log(`[따라잡기] ${n.id} 요약`);
      await summarizeNode(work, bible, caller, run, n, step);
    }
  }
  // 닫힌 챕터: 챕터 요약이 없으면 요약과 판정을, 옛 요약(stale, 입력이 바뀐 것)이면 요약만 다시 만든다 (4부 7절)
  const contracts = new Map(work.contracts().map((c) => [c.id, c]));
  const all = work.summaries();
  const judged = new Set(work.judgeNotes().map((j) => j.node));
  for (const n of path.filter((x) => x.body)) {
    if (!n.contract || !contracts.get(n.contract)?.closesChapter) continue;
    const s = all.filter((x) => x.level === "chapter" && x.node === n.id).pop();
    if (!s) {
      opts.log(`[따라잡기] ${n.chapter} 챕터 마무리`);
      await chapterSummary(work, work.bible(), caller, run, n, opts, step);
      if (!judged.has(n.sameAs ?? n.id)) await styleJudge(work, work.bible(), caller, run, n, opts, step);
    } else if (s.stale || (s.inputs && s.inputs !== chapterInputs(work, n).inputs)) {
      opts.log(`[따라잡기] ${n.chapter} 챕터 요약 다시 만들기 (고친 장면 반영)`);
      await chapterSummary(work, work.bible(), caller, run, n, opts, step);
    }
  }
}

/** 작가가 다시 추출을 요청했고 아직 하지 않은 노드 */
export function reextractRequests(work: Work): Set<NodeId> {
  const count = new Map<NodeId, number>();
  for (const m of work.marks()) {
    if (m.kind === "reextract") count.set(m.node, (count.get(m.node) ?? 0) + 1);
    if (m.kind === "reextract-done") count.set(m.node, (count.get(m.node) ?? 0) - 1);
  }
  return new Set([...count].filter(([, v]) => v > 0).map(([k]) => k));
}

export async function updateAfterAccept(work: Work, bible: Bible, caller: Caller, run: RunRecord, node: Node, contract: SceneContract, opts: RunOptions, step: (s: Omit<StepRecord, "seq" | "ended">) => void) {
  opts.log("[상태 갱신] 추출과 요약");
  // 3부 8.2절: 둘은 서로 기다리지 않고 동시에 돈다
  await Promise.all([
    extractNode(work, bible, caller, run, node, contract.introduces, opts, step, { contract }),
    summarizeNode(work, bible, caller, run, node, step),
  ]);
}
