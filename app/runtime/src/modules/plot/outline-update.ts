// 아웃라인 갱신 (2026-11-25 사용자 결정: 챕터를 닫을 때마다, 자동으로 적용하고 기록한다).
// 챕터가 닫히면 지금까지 쓰인 이야기(상태, 열린 줄기, 요약)와 아웃라인의 뒤 장을 견주어, 더는 맞지 않는 뒤 장의 항목을 고친다.
// 고칠 수 있는 것은 현재 경로에 장면이 하나도 없는 뒤 장의 항목뿐이다. 줄거리 뼈대, 지난 장, 쓰기 시작한 장, 반전과 결말은 건드리지 않는다.

import { type Assembled, assemble, type Block, compose, type Ctx, staticBlock } from "../../core/assemble/assemble.ts";
import type { Bible } from "../../core/bible.ts";
import type { LoopCtx } from "../../core/kernel/module.ts";
import { computeState } from "../../core/kernel/state.ts";
import type { Work } from "../../core/store.ts";
import type { Node, NodeId } from "../../core/types.ts";
import { appendJsonl, nowIso, parseJsonObject, readJsonl, writeTextAtomic } from "../../core/util.ts";
import { applyOutlineEdit, normItem, outlineChapters, outlineProgress, outlineUpdateView } from "./outline.ts";
import { threadBlock } from "./threads.ts";

/** 갱신 호출의 블록 순서. 다른 모듈이 끼우는 자리: state, summaries(장기 기억) */
export const OUTLINE_UPDATE_ORDER = ["static", "state", "threads", "summaries", "outline", "task"];

/** 한 장에 둘 수 있는 항목 수. 넘는 답은 받지 않는다 */
const ITEMS_MAX = 12;

/** 갱신 기록 한 줄 (plan/outline-updates.jsonl). 호출을 한 닫힘마다 하나씩 남긴다. 바뀐 것이 없어도, 답을 읽지 못해도 남긴다 */
export interface OutlineUpdate {
  at: string;
  run: string;
  /** 챕터를 닫은 장면. 그 장면을 고쳐도 바뀌지 않는 첫 노드 id */
  node: NodeId;
  chapter: string;
  status: "changed" | "unchanged" | "failed";
  /** failed의 까닭 */
  note?: string;
  call?: string;
  /** 바꾸기 전의 아웃라인 전체 (changed일 때). 되돌릴 때 쓴다 */
  before?: string;
  changes?: { chapter: number; before: string[]; after: string[]; reason: string }[];
  dropped?: { item: string; reason: string }[];
  /** 이미 쓰인 사실과 결말이 어긋난다는 알림 */
  warnings?: string[];
}

const file = (work: Work) => work.p("plan", "outline-updates.jsonl");
export const outlineUpdates = (work: Work): OutlineUpdate[] => readJsonl<OutlineUpdate>(file(work));

const chapterNum = (chapter: string | undefined): number => Number((chapter ?? "ch1").replace(/\D/g, "")) || 1;

/** 고칠 수 있는 장: 닫힌 장보다 뒤이고, 현재 경로에 그 장의 장면이 하나도 없다 */
function editableChapters(outline: string, closed: number, path: Node[]): Set<number> {
  const started = new Set(path.filter((n) => n.body).map((n) => chapterNum(n.chapter)));
  return new Set(outlineChapters(outline).chapters.map((c) => c.num).filter((n) => n > closed && !started.has(n)));
}

export function outlineUpdateMessages(ctx: Ctx, chapter: string, shown: { text: string; leftover: Record<string, string> }): Assembled {
  const ending = ctx.work.ending().trim();
  const hasLeft = Object.keys(shown.leftover).length > 0;
  const own: Block[] = [
    { id: "static", zone: "static", role: "system", priority: 10, required: true, text: staticBlock(ctx) },
    { id: "threads", zone: "volatile", role: "user", priority: 8, text: threadBlock(ctx) },
    {
      id: "outline", zone: "volatile", role: "user", priority: 10, required: true,
      text: `# 아웃라인\n${shown.text}${ending ? `\n\n(아래 반전과 결말은 고치지 않는다. 뒤 장의 항목에 앞당겨 적지 않는다)\n${ending}` : ""}`,
    },
    {
      id: "task", zone: "volatile", role: "user", priority: 10, required: true, text: `# 과업
과업: outline
${chapter}가 방금 닫혔다. 지금까지 실제로 쓰인 이야기(위의 상태, 열린 이야기 줄기, 지난 이야기)와 아웃라인의 뒤 장을 견주어, 뒤 장의 계획 가운데 더는 맞지 않는 것만 고친다. JSON 하나로만 낸다.
{
  "changes": [{"chapter": 3, "items": ["그 장의 항목 전체를 순서대로. 항목마다 한 문장"], "reason": "무엇이 어긋나서 고쳤는지 한 문장"}],${hasLeft ? `
  "dropped": [{"item": "버리는 항목의 번호(x1)", "reason": "버리는 까닭 한 문장"}],` : ""}
  "warnings": ["이미 쓰인 사실과 결말이 어긋나게 된 점. 한 문장씩. 없으면 빈 배열"]
}
- 고칠 수 있는 것은 '(고칠 수 있다)'가 붙은 장의 항목뿐이다. 장의 제목, 줄거리 뼈대, 지난 장, 쓰기 시작한 장, 반전과 결말은 고치지 않는다.
- 어긋난 것이 없으면 changes를 빈 배열로 낸다. 문장을 다듬거나 더 낫게 만들려고 고치지 않는다. 고치는 까닭은 이미 쓰인 사실과 맞지 않는다는 것뿐이다. 이미 다르게 일어난 일을 전제한다, 그 자리에 있을 수 없는 인물이 나온다, 이미 일어난 일을 다시 한다, 닫힌 줄기를 다시 연다, 열린 줄기가 어느 장에서도 풀리지 않는다.
- 고치는 장은 items에 그 장의 항목 전체를 다시 적는다. 그대로 둘 항목은 글자 그대로 옮긴다. 고치지 않는 장은 changes에 넣지 않는다.
- 뒤 장의 항목을 고쳐도 이야기가 결말에 닿아야 한다. 반전과 결말의 내용을 뒤 장의 항목에 앞당겨 적지 않는다.
- 이미 쓰인 사실과 결말이 서로 어긋나게 되었으면 결말에 맞추려고 뒤 장을 억지로 고치지 말고 warnings에 적는다.${hasLeft ? `
- '지난 장에서 끝나지 않은 항목'은 다음 장의 기획에 그대로 넘어간다. 뒤 장의 items에 다시 적지 않는다. 이미 다른 방식으로 일어났거나 더는 필요 없게 된 항목만 dropped에 적어 버린다.` : ""}`,
    },
  ];
  const { blocks, warnings } = compose("outline-update", own, { ctx });
  const { messages, assembly } = assemble(ctx, blocks, ctx.work.config.budget.outputOther, 1, { warnings });
  return { messages, refs: {}, meta: [], assembly };
}

const line = (s: unknown): string => (typeof s === "string" ? normItem(s.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "")) : "");

/**
 * 챕터를 닫은 장면 node에 대해 아웃라인을 갱신한다. 아래 가운데 하나라도 해당하면 아무것도 하지 않는다:
 * 설정에서 껐다, 아웃라인이 장으로 나뉘어 있지 않다, node가 경로의 마지막 장면이 아니다(옛 장을 다시 마무리하는 경우),
 * 이 닫힘에 이미 기록이 있다, 고칠 수 있는 뒤 장이 없다.
 */
export async function updateOutline(lc: LoopCtx, node: Node, bible: Bible): Promise<void> {
  const { work, caller, run, opts, step } = lc;
  if (work.config.outlineUpdate === false) return;
  const before = work.outline().replace(/\r\n?/g, "\n");
  const parsed = outlineChapters(before);
  if (!parsed.chapters.length) return;
  const path = work.path();
  const last = [...path].reverse().find((n) => n.body);
  const key = work.firstNode(node.id);
  if (!last || work.firstNode(last.id) !== key) return;
  if (outlineUpdates(work).some((u) => u.node === key)) return;
  const closed = chapterNum(node.chapter);
  const editable = editableChapters(before, closed, path);
  if (!editable.size) return;

  const started = nowIso();
  const chapter = node.chapter ?? "ch1";
  opts.log(`[아웃라인 갱신] ${chapter}를 닫음: 뒤 장 ${editable.size}개를 지금까지의 이야기와 견줍니다`);
  const ctx: Ctx = { work, bible, view: computeState(work, bible, path), path, summaries: work.summaries(), coef: work.tokensPerChar() };
  const shown = outlineUpdateView(before, closed, editable, outlineProgress(work, path));
  const r = await caller.call("plan", "outline-update", outlineUpdateMessages(ctx, chapter, shown));
  const base = { at: nowIso(), run: run.id, node: key, chapter, call: r.callId };
  const done = (rec: OutlineUpdate) => {
    appendJsonl(file(work), rec);
    step({ stage: "outline-update", unit: node.id, status: rec.status === "failed" ? "failed" : "done", calls: [r.callId], started, note: rec.note });
  };

  const raw = parseJsonObject<{ changes?: unknown; dropped?: unknown; warnings?: unknown }>(r.text);
  if (!raw) {
    opts.log("  답을 읽지 못해 아웃라인을 그대로 둡니다");
    return done({ ...base, status: "failed", note: "JSON을 읽지 못했다" });
  }
  const changes: NonNullable<OutlineUpdate["changes"]> = [];
  for (const c of Array.isArray(raw.changes) ? (raw.changes as { chapter?: unknown; items?: unknown; reason?: unknown }[]) : []) {
    const num = Number(c?.chapter);
    const cur = parsed.chapters.find((x) => x.num === num);
    const items = (Array.isArray(c?.items) ? c.items : []).map(line).filter(Boolean);
    const reason = line(c?.reason);
    if (!cur || !editable.has(num)) opts.log(`  ${String(c?.chapter)}장은 고칠 수 있는 장이 아니라 뺐습니다`);
    else if (!items.length || items.length > ITEMS_MAX) opts.log(`  ${num}장: 항목이 ${items.length}개라 받지 않았습니다 (1~${ITEMS_MAX}개)`);
    else if (!reason) opts.log(`  ${num}장: 고친 까닭이 없어 받지 않았습니다`);
    else if (items.join("\n") !== cur.items.map((x) => x.text).join("\n") && !changes.some((x) => x.chapter === num)) changes.push({ chapter: num, before: cur.items.map((x) => x.text), after: items, reason });
  }
  const dropped: NonNullable<OutlineUpdate["dropped"]> = [];
  for (const d of Array.isArray(raw.dropped) ? (raw.dropped as { item?: unknown; reason?: unknown }[]) : []) {
    const item = typeof d?.item === "string" ? shown.leftover[d.item.trim().replace(/^\[|\]$/g, "")] : undefined;
    const reason = line(d?.reason);
    if (!item || !reason) opts.log(`  버릴 항목 '${String(d?.item)}'는 번호나 까닭이 맞지 않아 뺐습니다`);
    else if (!dropped.some((x) => x.item === item)) dropped.push({ item, reason });
  }
  const warnings = (Array.isArray(raw.warnings) ? raw.warnings : []).map(line).filter(Boolean);
  for (const w of warnings) opts.log(`  ! 결말과 어긋남: ${w}`);

  if (!changes.length && !dropped.length) {
    opts.log("  고칠 것이 없습니다");
    return done({ ...base, status: "unchanged", ...(warnings.length ? { warnings } : {}) });
  }
  // 호출하는 사이에 작가가 아웃라인을 고쳤으면 답을 버린다 (줄 위치가 달라졌을 수 있다)
  if (work.outline().replace(/\r\n?/g, "\n") !== before) {
    opts.log("  호출하는 사이에 아웃라인이 바뀌어 답을 버립니다");
    return done({ ...base, status: "failed", note: "호출하는 사이에 아웃라인이 바뀌었다" });
  }
  const prevHash = work.outlineHash();
  const approved = !!prevHash && work.approval("outline", prevHash) === "approve";
  writeTextAtomic(work.p("plan", "outline.md"), applyOutlineEdit(before, closed, { changes: changes.map((c) => ({ chapter: c.chapter, items: c.after })), drops: dropped.map((d) => d.item) }));
  // 자동 적용은 승인 게이트에서 멈추지 않는다 (사용자 결정). 바꾸기 전의 판이 승인되어 있었을 때만 새 판을 승인으로 적는다
  const nextHash = work.outlineHash();
  if (work.config.gates.outline && approved && nextHash) work.addApproval({ kind: "outline", target: nextHash, decision: "approve", at: nowIso() });
  for (const c of changes) opts.log(`  ${c.chapter}장: 항목 ${c.before.length}개 → ${c.after.length}개 (${c.reason})`);
  for (const d of dropped) opts.log(`  넘어온 항목을 버림: ${d.item} (${d.reason})`);
  opts.log("  아웃라인을 고쳤습니다. 이전 판은 plan/outline-updates.jsonl에 있습니다");
  opts.event?.({ type: "tree.changed", why: "outline" });
  done({ ...base, status: "changed", before, changes, dropped, ...(warnings.length ? { warnings } : {}) });
}

/** 따라잡기: 경로의 마지막 장면이 챕터를 닫았는데 갱신 기록이 없으면 돌린다 (갱신 호출이 끊겼던 경우) */
export async function catchUpOutline(lc: LoopCtx): Promise<void> {
  const last = [...lc.work.path()].reverse().find((n) => n.body);
  if (!last?.contract) return;
  if (lc.work.contracts().find((c) => c.id === last.contract)?.closesChapter) await updateOutline(lc, last, lc.bible);
}
