// 아웃라인을 기획에 싣는 모양과 진도. 어느 항목이 끝났는지는 따로 적어 두지 않고, 현재 경로의 장면이 쓴 계약의 covers에서 매번 계산한다.
// 그래서 리롤, 되감기, 가지 바꾸기를 해도 진도가 경로를 따라간다.

import type { Ctx } from "../../core/assemble/assemble.ts";
import type { Work } from "../../core/store.ts";
import type { Node } from "../../core/types.ts";

const HEAD = /^#\s*(\d+)\s*장/;
const ITEM = /^\s*[-*]\s+(.+)$/;
/** 장 머리가 아닌 머리 줄 (HEAD를 먼저 본 뒤에 쓴다) */
const OTHER_HEAD = /^#+\s/;

/** 항목을 견줄 때의 모양. 계약의 covers에도 이 모양으로 적는다 (번호가 아니라 글이라, 작가가 아웃라인의 순서를 바꿔도 기록이 어긋나지 않는다) */
export const normItem = (s: string): string => s.replace(/\s+/g, " ").trim();
const chapterNum = (chapter: string | undefined): number => Number((chapter ?? "ch1").replace(/\D/g, "")) || 1;

export interface OutlineProgress {
  /** 경로의 장면이 맡은 항목 (normItem 모양) */
  done: Set<string>;
  /** 맡은 항목을 적지 않은 장면(작가가 쓴 글, 옛 계약, 항목을 적지 못한 계약)이 있는 장. 이 장의 남은 항목은 끝났는지 알 수 없다 */
  untracked: Set<number>;
}

/** 진도 (사용자 결정 2026-11-24: 항목을 맡은 장면이 수용되면 끝난 것으로 본다) */
export function outlineProgress(work: Work, path: Node[]): OutlineProgress {
  const contracts = new Map(work.contracts().map((c) => [c.id, c]));
  const done = new Set<string>();
  const untracked = new Set<number>();
  for (const n of path) {
    if (!n.body) continue;
    const covers = n.contract ? contracts.get(n.contract)?.covers : undefined;
    if (!covers) untracked.add(chapterNum(n.chapter));
    else for (const t of covers) done.add(normItem(t));
  }
  return { done, untracked };
}

export interface OutlineView {
  text: string;
  /** 기획에 보여 준 번호(o1) → 항목의 글. 아직 끝나지 않은 항목에만 번호가 붙는다 */
  items: Record<string, string>;
  /** 장 머리(# N장)로 나뉜 아웃라인이다. 아니면 진도를 세지 않는다 */
  structured: boolean;
  /** 앞 장에서 넘어온 항목 수 */
  carried: number;
  /** 지금 장의 항목이 있고 모두 끝났다 (넘어온 것도 없다) */
  allDone: boolean;
}

/**
 * 기획에 싣는 아웃라인.
 * - "# N장" 머리로 나뉘어 있으면: 지난 장은 제목만(실제로 일어난 일은 요약이 말한다), 지금 장은 항목마다 끝났는지를 붙여서, 뒤 장은 제목만 싣는다 (2026-11-19: 지금 장까지만).
 * - 지난 장에서 끝나지 않은 항목은 '앞 장에서 넘어온 항목'으로 지금 장 앞에 싣는다. 기록이 없는 장면이 낀 장의 항목은 넘기지 않는다(끝났는지 알 수 없다).
 * - 장 머리가 없는 아웃라인(작가가 쓴 글)은 그대로 싣는다. 진도를 세지 않는다.
 * - 반전과 결말(ending)은 마지막 장(이나 그 뒤)에서만 싣는다. 장 머리가 없으면 싣지 않는다.
 */
export function outlineView(outline: string, ending: string, chapter: string, progress: OutlineProgress = { done: new Set(), untracked: new Set() }): OutlineView {
  const text = outline.replace(/\r\n?/g, "\n").trim();
  const cur = chapterNum(chapter);
  const lines = text.split("\n");
  const nums = lines.map((l) => l.match(HEAD)?.[1]).filter(Boolean).map(Number);
  if (!nums.length) return { text, items: {}, structured: false, carried: 0, allDone: false };

  const leftover: string[] = [];
  let n = 0;
  // 장 안에 장 머리가 아닌 머리(# 메모 같은)가 나오면, 그 아래의 줄은 항목으로 보지 않는다 (그 장에 딸린 글로 둔다)
  let plain = false;
  for (const l of lines) {
    const m = l.match(HEAD);
    if (m) {
      n = Number(m[1]);
      plain = false;
      continue;
    }
    if (OTHER_HEAD.test(l)) plain = true;
    const it = l.match(ITEM)?.[1];
    if (!it || plain || n < 1 || n >= cur || progress.untracked.has(n)) continue;
    const key = normItem(it);
    if (!progress.done.has(key) && !leftover.includes(key)) leftover.push(key);
  }

  const items: Record<string, string> = {};
  const numbered = (it: string) => {
    const ref = `o${Object.keys(items).length + 1}`;
    items[ref] = normItem(it);
    return `- [${ref}] ${normItem(it)}`;
  };
  const out: string[] = [];
  let carriedPut = false;
  const putCarried = () => {
    if (carriedPut || !leftover.length) return;
    carriedPut = true;
    out.push("", "# 앞 장에서 넘어온 항목 (아직 일어나지 않았다. 지금 장의 항목보다 먼저 다루거나 함께 다룬다)", ...leftover.map(numbered), "");
  };
  let curItems = 0;
  n = 0;
  plain = false;
  for (const l of lines) {
    const m = l.match(HEAD);
    if (m) {
      n = Number(m[1]);
      plain = false;
      if (n >= cur) putCarried();
      out.push(n > cur ? `${l} (뒤 장. 제목만)` : n < cur ? `${l} (지난 장. 실제로 일어난 일은 요약을 따른다)` : l);
      if (n === cur && progress.untracked.has(n)) out.push("(이 장에는 맡은 항목을 적지 않은 장면이 있다. 번호가 붙은 항목이 이미 일어났는지는 요약과 직전 장면으로 판단한다)");
      continue;
    }
    if (OTHER_HEAD.test(l)) plain = true;
    if (n === 0) out.push(l);
    else if (n === cur) {
      const it = l.match(ITEM)?.[1];
      if (!it || plain) out.push(l);
      else {
        curItems++;
        out.push(progress.done.has(normItem(it)) ? `- (끝남) ${normItem(it)}` : numbered(it));
      }
    }
  }
  // 이야기가 아웃라인의 마지막 장을 넘어갔으면 넘어온 항목을 끝에 싣는다
  putCarried();
  const last = Math.max(...nums);
  const end = ending.trim();
  return {
    text: [out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), cur >= last && end ? end : ""].filter(Boolean).join("\n\n"),
    items,
    structured: true,
    carried: leftover.length,
    allDone: curItems > 0 && !Object.keys(items).length,
  };
}

// ────────────────────────────────────────── 아웃라인 갱신이 쓰는 것 (outline-update.ts)

export interface OutlineChapter {
  num: number;
  /** 장 머리 줄 */
  head: string;
  /** 머리 줄의 위치와, 이 장이 끝나는 줄(다음 머리 줄이나 글의 끝) */
  at: number;
  end: number;
  items: { line: number; text: string }[];
}

/** 아웃라인을 줄과 장으로 읽는다. 장 머리가 없으면 chapters가 비어 있다 */
export function outlineChapters(outline: string): { lines: string[]; chapters: OutlineChapter[] } {
  const lines = outline.replace(/\r\n?/g, "\n").split("\n");
  const chapters: OutlineChapter[] = [];
  // 장 머리가 아닌 머리(# 메모 같은)를 만나면 그 장의 항목은 거기서 끝난다. 그 아래의 줄은 갱신이 건드리지 않는다
  let open = false;
  lines.forEach((l, i) => {
    const m = l.match(HEAD);
    const prev = chapters[chapters.length - 1];
    if (m) {
      if (prev && open) prev.end = i;
      chapters.push({ num: Number(m[1]), head: l, at: i, end: lines.length, items: [] });
      open = true;
      return;
    }
    if (OTHER_HEAD.test(l)) {
      if (prev && open) prev.end = i;
      open = false;
      return;
    }
    const it = l.match(ITEM)?.[1];
    if (it && prev && open) prev.items.push({ line: i, text: normItem(it) });
  });
  return { lines, chapters };
}

/** 갱신 호출에 보여 주는 아웃라인과, 지난 장에서 끝나지 않은 항목의 번호(x1) → 글 */
export function outlineUpdateView(outline: string, closed: number, editable: Set<number>, progress: OutlineProgress): { text: string; leftover: Record<string, string> } {
  const { lines, chapters } = outlineChapters(outline);
  const out: string[] = lines.slice(0, chapters[0]?.at ?? lines.length);
  const leftover: Record<string, string> = {};
  for (const c of chapters) {
    if (c.num > closed || progress.untracked.has(c.num)) continue;
    for (const it of c.items) if (!progress.done.has(it.text) && !Object.values(leftover).includes(it.text)) leftover[`x${Object.keys(leftover).length + 1}`] = it.text;
  }
  let put = false;
  const putLeftover = () => {
    if (put || !Object.keys(leftover).length) return;
    put = true;
    out.push("", "# 지난 장에서 끝나지 않은 항목 (다음 장의 기획에 넘어온 항목으로 그대로 실린다)", ...Object.entries(leftover).map(([ref, t]) => `- [${ref}] ${t}`), "");
  };
  for (const c of chapters) {
    if (c.num <= closed) {
      out.push(`${c.head} (지난 장)`);
      continue;
    }
    putLeftover();
    out.push(`${c.head} (${editable.has(c.num) ? "고칠 수 있다" : "이미 쓰기 시작한 장. 고치지 않는다"})`, ...c.items.map((it) => `- ${it.text}`), "");
  }
  putLeftover();
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), leftover };
}

/**
 * 갱신을 아웃라인의 줄에 끼워 넣는다. 바꾸는 장은 첫 항목 줄부터 마지막 항목 줄까지를 새 항목으로 갈고(그 사이의 항목 아닌 줄은 사라진다),
 * 버리는 항목은 지난 장(closed까지)에서 그 줄만 지운다. 나머지 줄은 그대로다
 */
export function applyOutlineEdit(outline: string, closed: number, edit: { changes: { chapter: number; items: string[] }[]; drops: string[] }): string {
  const { lines, chapters } = outlineChapters(outline);
  /** 줄 start부터 count줄을 put으로 간다. 뒤에서부터 적용한다 */
  const ops: { start: number; count: number; put: string[] }[] = [];
  for (const ch of edit.changes) {
    const c = chapters.find((x) => x.num === ch.chapter);
    if (!c) continue;
    const put = ch.items.map((t) => `- ${t}`);
    if (c.items.length) ops.push({ start: c.items[0]!.line, count: c.items[c.items.length - 1]!.line - c.items[0]!.line + 1, put });
    else ops.push({ start: c.at + 1, count: 0, put });
  }
  for (const c of chapters) {
    if (c.num > closed) continue;
    for (const it of c.items) if (edit.drops.includes(it.text)) ops.push({ start: it.line, count: 1, put: [] });
  }
  for (const op of ops.sort((a, z) => z.start - a.start)) lines.splice(op.start, op.count, ...op.put);
  return lines.join("\n");
}

/** 기획에 싣는 아웃라인의 글만 */
export const outlineFor = (outline: string, ending: string, chapter: string, progress?: OutlineProgress): string => outlineView(outline, ending, chapter, progress).text;

/** 지금 경로의 진도로 본 아웃라인. 기획 지시와 계약 읽기가 같은 번호를 쓰도록 둘 다 이것을 부른다 */
export const outlineOf = (ctx: Ctx, chapter: string): OutlineView => outlineView(ctx.work.outline(), ctx.work.ending(), chapter, outlineProgress(ctx.work, ctx.path));
