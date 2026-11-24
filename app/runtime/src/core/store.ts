// 작품 폴더 (6부 1절). 노드 트리, 현재 위치, 표시, 계약, 변경분, 요약, 검출 집계, 게이트 승인.

import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Bible, loadBible, loadDefaultBanned } from "./bible.ts";
import { DEFAULT_BANNED_FILE } from "./style/rules-prose.ts";
import type {
  Approval, AssemblyCheckpoint, CountNote, Decision, FeedbackEvent, Head, JudgeNote, Mark, Node, NodeId, PlanCheckNote, ReinforceNote,
  SceneContract, StateDelta, Summary, WorkConfig,
} from "./types.ts";
import { appendJsonl, hash, normText, readJsonl, writeJsonAtomic, writeTextAtomic } from "./util.ts";

const DEFAULT_BANNED = DEFAULT_BANNED_FILE;

type Defaults = Pick<WorkConfig, "gates" | "chapterMaxScenes" | "queueMax" | "budget" | "threads" | "reinforce" | "retention">;

/** 예전 work.json에 없던 설정의 기본값. 출발값은 2026-11-15 사용자 승인 */
export const CONFIG_DEFAULTS: Defaults = {
  // 설정 충돌만 켠다 (3부 10.4절의 기본값). 나머지는 MVP의 출발값
  gates: { contract: false, chapter: false, conflict: true, newEntity: false, outline: false },
  chapterMaxScenes: 6,
  queueMax: 20,
  budget: {
    contextLimit: 128000, margin: 0.1, outputWrite: 8000, outputOther: 4000, tokensPerChar: 0.7,
    summaryUpper: 4000, summaryLower: 2500, factsPerEntity: 8,
  },
  threads: { idleWarn: 5, idleAlert: 10 },
  reinforce: { scenes: 4, maxChars: 1500 },
  retention: { snapshotEvery: 20, keepRuns: 20 },
};

/** 한 단계 깊이까지 기본값을 채운다 (객체 설정은 키마다) */
export function withDefaults(cfg: WorkConfig): WorkConfig {
  const out = { ...CONFIG_DEFAULTS, ...cfg } as WorkConfig & Record<string, unknown>;
  for (const [k, v] of Object.entries(CONFIG_DEFAULTS)) {
    if (v && typeof v === "object" && !Array.isArray(v)) out[k] = { ...v, ...((cfg as unknown as Record<string, object>)[k] ?? {}) };
  }
  return out;
}

export class Work {
  readonly dir: string;
  config: WorkConfig;
  readonly warnings: string[] = [];

  constructor(dir: string) {
    this.dir = resolve(dir);
    const cfgPath = join(this.dir, "work.json");
    if (!existsSync(cfgPath)) throw new Error(`${cfgPath}가 없습니다. 먼저 init 하세요`);
    this.config = withDefaults(JSON.parse(readFileSync(cfgPath, "utf8")) as WorkConfig);
  }

  p(...parts: string[]) {
    return join(this.dir, ...parts);
  }

  saveConfig(cfg: WorkConfig) {
    writeJsonAtomic(this.p("work.json"), cfg);
    this.config = withDefaults(cfg);
  }

  // ── 잠금 (6부 2.1절: 한 프로세스만 쓴다)
  lock(): void {
    const f = this.p(".lock");
    if (existsSync(f)) {
      const pid = Number(readFileSync(f, "utf8").trim());
      if (pid && pid !== process.pid && alive(pid)) throw new Error(`다른 프로세스(pid ${pid})가 이 작품을 쓰고 있습니다`);
    }
    writeFileSync(f, String(process.pid), "utf8");
  }
  unlock(): void {
    const f = this.p(".lock");
    if (existsSync(f) && Number(readFileSync(f, "utf8").trim()) === process.pid) rmSync(f);
  }

  bible(): Bible {
    const def = existsSync(DEFAULT_BANNED) ? loadDefaultBanned(readFileSync(DEFAULT_BANNED, "utf8")) : [];
    const b = loadBible(this.p("bible"), this.config.statusAttrs, def);
    this.warnings.push(...b.warnings);
    return b;
  }

  private warn = (m: string) => this.warnings.push(m);

  // ── 노드
  /** 파일에 적힌 그대로. sameAs 노드는 body가 없다 */
  rawNodes(): Node[] {
    return readJsonl<Node>(this.p("tree", "nodes.jsonl"), this.warn);
  }
  /** sameAs 노드에 본문과 speech를 채운 노드들 */
  nodes(): Node[] {
    const raw = this.rawNodes();
    const byId = new Map(raw.map((n) => [n.id, n]));
    return raw.map((n) => {
      if (!n.sameAs) return n;
      const src = byId.get(n.sameAs);
      return src ? { ...n, body: src.body, speech: src.speech } : n;
    });
  }
  node(id: NodeId): Node | undefined {
    return this.nodes().find((n) => n.id === id);
  }
  addNode(n: Node) {
    appendJsonl(this.p("tree", "nodes.jsonl"), n);
  }
  children(id: NodeId | undefined): Node[] {
    return this.nodes().filter((n) => n.parent === id);
  }
  /** 첫 노드: sameAs와 revises를 끝까지 따라간다 (6부 3.1절) */
  firstNode(id: NodeId, byId = new Map(this.rawNodes().map((n) => [n.id, n]))): NodeId {
    let cur = byId.get(id);
    const seen = new Set<NodeId>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const next = cur.sameAs ?? cur.revises;
      if (!next) return cur.id;
      cur = byId.get(next);
    }
    return id;
  }
  /** 본문을 가진 노드 (표시는 여기에 붙는다) */
  bodyNode(id: NodeId): NodeId {
    return this.rawNodes().find((n) => n.id === id)?.sameAs ?? id;
  }

  head(): NodeId | undefined {
    const heads = readJsonl<Head>(this.p("tree", "head.jsonl"), this.warn);
    const nodes = this.rawNodes();
    const last = heads[heads.length - 1];
    if (last && nodes.some((n) => n.id === last.node)) return last.node;
    if (nodes.length) {
      this.warn("현재 위치가 없어 가장 나중의 노드로 삼았습니다");
      return nodes[nodes.length - 1]!.id;
    }
    return undefined;
  }
  setHead(node: NodeId, why: Head["why"]) {
    appendJsonl(this.p("tree", "head.jsonl"), { node, at: new Date().toISOString(), why } satisfies Head);
  }
  /** root부터 node까지의 경로. 본문은 채워져 있다 */
  path(node = this.head()): Node[] {
    if (!node) return [];
    const byId = new Map(this.nodes().map((n) => [n.id, n]));
    const out: Node[] = [];
    let cur = byId.get(node);
    while (cur) {
      out.unshift(cur);
      cur = cur.parent ? byId.get(cur.parent) : undefined;
    }
    return out;
  }

  marks(): Mark[] {
    return readJsonl<Mark>(this.p("tree", "marks.jsonl"), this.warn);
  }
  addMark(m: Mark) {
    appendJsonl(this.p("tree", "marks.jsonl"), { ...m, node: this.bodyNode(m.node) });
  }
  /** 노드에 남은 flagged 검출 (cleared를 뺀다). 표시는 본문에 붙는다 */
  flagged(node: NodeId): Mark[] {
    const id = this.bodyNode(node);
    const all = this.marks().filter((m) => m.node === id);
    const cleared = new Set(all.filter((m) => m.kind === "cleared").map((m) => m.clears));
    return all.filter((m) => m.kind === "flagged" && !cleared.has(m.finding?.id));
  }

  // ── 계획
  contracts(): SceneContract[] {
    return readJsonl<SceneContract>(this.p("plan", "contracts.jsonl"), this.warn);
  }
  addContract(c: SceneContract) {
    appendJsonl(this.p("plan", "contracts.jsonl"), c);
  }
  outline(): string {
    return existsSync(this.p("plan", "outline.md")) ? readFileSync(this.p("plan", "outline.md"), "utf8") : "";
  }
  /** 반전과 결말 (초안을 확정하면 생긴다). 기획은 마지막 장에서만 본다 */
  ending(): string {
    return existsSync(this.p("plan", "ending.md")) ? readFileSync(this.p("plan", "ending.md"), "utf8") : "";
  }
  approvals(): Approval[] {
    return readJsonl<Approval>(this.p("plan", "approvals.jsonl"), this.warn);
  }
  addApproval(a: Approval) {
    appendJsonl(this.p("plan", "approvals.jsonl"), a);
  }
  approval(kind: Approval["kind"], target: string): Approval["decision"] | undefined {
    return this.approvals().filter((a) => a.kind === kind && a.target === target).pop()?.decision;
  }
  /** 아웃라인 승인 대상: 정규화한 내용의 해시. 비었으면 undefined */
  outlineHash(): string | undefined {
    const t = normBlock(this.outline());
    return t ? hash(t) : undefined;
  }

  // ── 상태
  deltas(): StateDelta[] {
    return readJsonl<StateDelta>(this.p("state", "deltas.jsonl"), this.warn);
  }
  addDelta(d: StateDelta) {
    appendJsonl(this.p("state", "deltas.jsonl"), d);
  }
  decisions(): Decision[] {
    return readJsonl<Decision>(this.p("state", "decisions.jsonl"), this.warn);
  }
  addDecision(d: Decision) {
    appendJsonl(this.p("state", "decisions.jsonl"), d);
  }
  private notes() {
    return readJsonl<CountNote | JudgeNote | ReinforceNote | PlanCheckNote>(this.p("state", "notes.jsonl"), this.warn);
  }
  countNotes(): CountNote[] {
    return this.notes().filter((n): n is CountNote => n.kind === "counts");
  }
  judgeNotes(): JudgeNote[] {
    return this.notes().filter((n): n is JudgeNote => n.kind === "judge");
  }
  reinforceNotes(): ReinforceNote[] {
    return this.notes().filter((n): n is ReinforceNote => n.kind === "reinforce");
  }
  planCheckNotes(): PlanCheckNote[] {
    return this.notes().filter((n): n is PlanCheckNote => n.kind === "plan-check");
  }
  addCountNote(n: CountNote | JudgeNote | ReinforceNote | PlanCheckNote) {
    appendJsonl(this.p("state", "notes.jsonl"), n);
  }

  checkpoints(): AssemblyCheckpoint[] {
    return readJsonl<AssemblyCheckpoint>(this.p("state", "checkpoints.jsonl"), this.warn);
  }
  addCheckpoint(c: AssemblyCheckpoint) {
    appendJsonl(this.p("state", "checkpoints.jsonl"), c);
  }

  /** 글자당 토큰 (EMA 보정값). 없으면 설정의 출발값 */
  tokensPerChar(): number {
    const f = this.p("state", "tokens.json");
    if (existsSync(f)) {
      const v = Number((JSON.parse(readFileSync(f, "utf8")) as { coefficient?: number }).coefficient);
      if (v > 0.05 && v < 5) return v;
    }
    return this.config.budget.tokensPerChar;
  }
  setTokensPerChar(v: number, samples: number) {
    writeJsonAtomic(this.p("state", "tokens.json"), { coefficient: v, samples, at: new Date().toISOString() });
  }

  feedback(): FeedbackEvent[] {
    return readJsonl<FeedbackEvent>(this.p("feedback", "events.jsonl"), this.warn);
  }
  addFeedback(e: Omit<FeedbackEvent, "at">) {
    appendJsonl(this.p("feedback", "events.jsonl"), { ...e, at: new Date().toISOString() });
  }

  summaries(): Summary[] {
    return readJsonl<Summary>(this.p("memory", "summaries.jsonl"), this.warn);
  }
  addSummary(s: Summary) {
    appendJsonl(this.p("memory", "summaries.jsonl"), s);
  }

  // ── manuscript (6부 7절)
  /** 현재 경로를 챕터별 블록으로. 표식은 첫 노드 id */
  manuscriptFiles(): Map<string, string> {
    const raw = new Map(this.rawNodes().map((n) => [n.id, n]));
    const path = this.path().filter((n) => n.body);
    const byChapter = new Map<string, Node[]>();
    for (const n of path) {
      const ch = n.chapter ?? "ch1";
      if (!byChapter.has(ch)) byChapter.set(ch, []);
      byChapter.get(ch)!.push(n);
    }
    const files = new Map<string, string>();
    let i = 0;
    for (const [ch, nodes] of byChapter) {
      i++;
      const name = `${String(i).padStart(2, "0")}-${ch}.md`;
      files.set(name, `# ${ch}\n\n${nodes.map((n) => `<!-- scene ${this.firstNode(n.id, raw)} -->\n${n.body}\n`).join("\n")}`);
    }
    return files;
  }
  /** 쓰지 않은 파일과 쓴 파일. 트리와 같은 파일은 다시 쓰지 않는다 */
  exportManuscript(opts: { force?: boolean } = {}): { written: string[]; conflicts: string[] } {
    const written: string[] = [];
    const conflicts: string[] = [];
    const files = this.manuscriptFiles();
    if (opts.force) {
      // 경로가 짧아지거나 가지가 바뀌면 남는 챕터 파일을 지운다
      for (const f of this.manuscriptDir()) if (!files.has(f)) rmSync(this.p("manuscript", f));
    }
    for (const [name, text] of files) {
      const file = this.p("manuscript", name);
      if (existsSync(file)) {
        const cur = readFileSync(file, "utf8");
        if (normBlock(cur) === normBlock(text)) continue;
        if (!opts.force && diffScenes(this, cur).length) {
          // 들이지 않은 편집이 있다. 덮지 않고 옆에 쓴다 (7.3절)
          const side = this.p("manuscript", name.replace(/\.md$/, ".new.md"));
          writeTextAtomic(side, text);
          conflicts.push(side);
          continue;
        }
      }
      writeTextAtomic(file, text);
      written.push(file);
    }
    return { written, conflicts };
  }
  /**
   * 트리가 바뀐 뒤 manuscript/를 트리에 맞춘다. 내보낸 적이 없으면 아무것도 하지 않는다.
   * 부르기 전에 외부 편집을 들였어야 한다 (들이기 → 트리 변경 → 내보내기)
   */
  syncManuscript(): void {
    if (this.manuscriptDir().length) this.exportManuscript({ force: true });
  }
  manuscriptDir(): string[] {
    const d = this.p("manuscript");
    return existsSync(d) ? readdirSync(d).filter((f) => /^\d+-.*\.md$/.test(f) && !f.endsWith(".new.md")).sort() : [];
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 비교용 정규화: BOM, CRLF, NFC, 줄 끝 공백, 앞뒤 빈 줄 */
export function normBlock(s: string): string {
  return normText(s)
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
}

export interface SceneBlock {
  marker: NodeId;
  text: string;
}

export function parseManuscript(text: string): { blocks: SceneBlock[]; problems: string[] } {
  const src = normText(text);
  const re = /<!--\s*scene\s+(\S+)\s*-->/g;
  const marks = [...src.matchAll(re)];
  const blocks: SceneBlock[] = [];
  const problems: string[] = [];
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i]!;
    const start = m.index! + m[0].length;
    const end = marks[i + 1]?.index ?? src.length;
    blocks.push({ marker: m[1]!, text: normBlock(src.slice(start, end)) });
  }
  if (!marks.length && src.trim()) problems.push("장면 표식이 없습니다");
  return { blocks, problems };
}

/** 파일 하나에서 본문이 달라진 장면. 표식이 현재 경로에 없으면 problem */
export function diffScenes(work: Work, fileText: string): { node: NodeId; text: string }[] {
  return diffWithProblems(work, fileText).changed;
}

export function diffWithProblems(work: Work, fileText: string): { changed: { node: NodeId; text: string }[]; problems: string[] } {
  const raw = new Map(work.rawNodes().map((n) => [n.id, n]));
  const path = work.path().filter((n) => n.body);
  const byFirst = new Map(path.map((n) => [work.firstNode(n.id, raw), n]));
  const { blocks, problems } = parseManuscript(fileText);
  const changed: { node: NodeId; text: string }[] = [];
  let lastIdx = -1;
  for (const b of blocks) {
    const n = byFirst.get(b.marker);
    if (!n) {
      problems.push(`표식 ${b.marker}의 장면이 현재 경로에 없습니다`);
      continue;
    }
    const idx = path.indexOf(n);
    if (idx < lastIdx) problems.push(`표식 ${b.marker}의 순서가 바뀌었습니다`);
    lastIdx = idx;
    if (normBlock(n.body ?? "") !== b.text) changed.push({ node: n.id, text: b.text });
  }
  return { changed, problems };
}
