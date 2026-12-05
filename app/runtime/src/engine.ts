// 런타임 엔진. 작품을 열고(잠금), 실행을 하나씩 돌리고, 이벤트를 구독자에게 보낸다.
// UI를 모른다 (계획서 설계 원칙 3). 서버와 CLI가 이 클래스를 쓴다.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import "./harness.ts";
import { loadBible } from "./core/bible.ts";
import { draftToBible, validateDraft, writeDraftFiles } from "./modules/plot/draft.ts";
import { outlineUpdates } from "./modules/plot/outline-update.ts";
import {
  assembleDraft, CHAT_TASK, chatMessages, cleanGenerated, CONCEPT_TASK, conceptMessages, conceptToQuestions, DraftError, draftMessages, DraftStore, draftTask, isStage, normalizeConcepts, normalizeValue, partOfKey, REDO_TASK, redoMessages, SELECT_TASK, selectMessages, shufflePicks, STAGE_LABEL, STAGE_PARTS, STAGES, type DraftPick, type PremiseValue, type StageId,
} from "./modules/plot/draft-flow.ts";
import { lintStage, measureDraft, type DraftMetrics } from "./modules/plot/draft-lint.ts";
import { describeOp } from "./modules/memory/extract.ts";
import { Caller, StopError } from "./core/llm.ts";
import { GATE_LABEL, readRun, runScenes } from "./core/kernel/loop.ts";
import { reextractRequests } from "./modules/memory/catchup.ts";
import { initWork } from "./core/sample.ts";
import { reAddTags } from "./core/speech.ts";
import { clockOf, computeState, extrasOf, threadIdle, threadRefs } from "./core/kernel/state.ts";
import { Work } from "./core/store.ts";
import { choose, editNode, importManuscript, rewind } from "./core/tree.ts";
import type { Decision, NodeId, Op, RoleModel, RunRecord, TraceEvent, WorkConfig } from "./core/types.ts";
import { newId, nowIso, parseJsonObject, writeJsonAtomic, writeTextAtomic } from "./core/util.ts";

export const WORKS_ROOT = resolve(process.env.HARNESS_WORKS ?? join(import.meta.dir, "../../works"));
const ID_RE = /^[a-zA-Z0-9가-힣_-]{1,64}$/;

export interface StartOptions {
  count?: number;
  direction?: string;
  backend?: RoleModel["backend"];
  model?: string;
  effort?: RoleModel["effort"];
  maxCalls?: number;
}

interface Active {
  run?: RunRecord;
  controller: AbortController;
  /** 집필 실행이나 초안 생성 */
  promise: Promise<unknown>;
}

type Listener = (e: TraceEvent & { at: string }) => void;

/** 초안 작업 하나 (생성, 골라 다시 뽑기, 대화, 전체 자동 생성) */
interface DraftJob {
  id: string;
  stage: StageId;
  part?: string;
  kind: "generate" | "redo" | "chat" | "auto";
  /** 골라 다시 뽑기의 항목 키 */
  keys?: string[];
  controller: AbortController;
  promise: Promise<unknown>;
}
export interface DraftJobView {
  job: string;
  stage: StageId;
  part?: string;
  kind: DraftJob["kind"];
  keys?: string[];
}
/** 한 작품에서 동시에 도는 초안 작업의 상한 [제안] (SIWC 한도를 생각해 작게 둔다) */
const DRAFT_JOB_MAX = 3;

export class Engine {
  private works = new Map<string, Work>();
  private active = new Map<string, Active>();
  private draftJobs = new Map<string, Map<string, DraftJob>>();
  private listeners = new Map<string, Set<Listener>>();
  private history = new Map<string, (TraceEvent & { at: string })[]>();

  constructor(readonly root = WORKS_ROOT) {
    mkdirSync(root, { recursive: true });
  }

  // ── 작품
  listWorks() {
    return readdirSync(this.root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(this.root, d.name, "work.json")))
      .map((d) => {
        const cfg = JSON.parse(readFileSync(join(this.root, d.name, "work.json"), "utf8")) as WorkConfig;
        // 초안이 있고 확정 전이면 목록에 "초안 중"으로 보인다 (8부 7절)
        const draft = new DraftStore(DraftStore.path(join(this.root, d.name)));
        return { id: d.name, title: cfg.title, drafting: draft.exists() && !draft.state().finalized };
      });
  }

  createWork(id: string, opts: { sample: boolean; title?: string }) {
    if (!ID_RE.test(id)) throw new HttpError(400, "작품 id는 영문, 숫자, 한글, -, _ 만 씁니다");
    initWork(join(this.root, id), opts);
    return this.open(id);
  }

  open(id: string): Work {
    if (!ID_RE.test(id)) throw new HttpError(400, "잘못된 작품 id입니다");
    let w = this.works.get(id);
    if (!w) {
      const dir = join(this.root, id);
      if (!existsSync(join(dir, "work.json"))) throw new HttpError(404, `작품 ${id}가 없습니다`);
      w = new Work(dir);
      w.lock();
      this.interruptLeftovers(w);
      this.works.set(id, w);
    }
    return w;
  }

  closeAll() {
    for (const a of this.active.values()) a.controller.abort();
    for (const m of this.draftJobs.values()) for (const j of m.values()) j.controller.abort();
    for (const w of this.works.values()) w.unlock();
  }

  /** 서버가 꺼질 때 running이던 실행은 끊긴 것으로 적는다 */
  private interruptLeftovers(w: Work) {
    const dir = w.p("runs");
    if (!existsSync(dir)) return;
    for (const r of readdirSync(dir)) {
      const rec = readRun(w, r);
      if (rec?.status === "running") {
        writeJsonAtomic(w.p("runs", r, "run.json"), { ...rec, status: "stopped", stopReason: "interrupted", stopDetail: "런타임이 실행 도중 꺼졌습니다", ended: nowIso() });
      }
    }
  }

  // ── 이벤트
  subscribe(id: string, fn: Listener): () => void {
    if (!this.listeners.has(id)) this.listeners.set(id, new Set());
    this.listeners.get(id)!.add(fn);
    return () => this.listeners.get(id)?.delete(fn);
  }
  recent(id: string) {
    return this.history.get(id) ?? [];
  }
  private emit(id: string, e: TraceEvent) {
    const ev = { ...e, at: nowIso() };
    const h = this.history.get(id) ?? [];
    if (e.type === "run.started") h.length = 0;
    h.push(ev);
    if (h.length > 4000) h.splice(0, h.length - 4000);
    this.history.set(id, h);
    for (const fn of this.listeners.get(id) ?? []) fn(ev);
  }

  // ── 실행
  isRunning(id: string) {
    return this.active.has(id) || !!this.draftJobs.get(id)?.size;
  }
  private assertIdle(id: string) {
    if (this.isRunning(id)) throw new HttpError(409, "실행 중에는 할 수 없습니다. 먼저 멈추세요");
  }

  private launch(id: string, opts: StartOptions, extra: { reroll?: NodeId; resume?: RunRecord }) {
    const work = this.open(id);
    this.assertIdle(id);
    // 초안을 확정하기 전에는 bible이 비어 있다 (8부 2절)
    const draft = new DraftStore(DraftStore.path(work.dir));
    if (draft.exists() && !draft.state().finalized) throw new HttpError(409, "초안을 확정하기 전에는 집필 실행을 할 수 없습니다");
    const override: Partial<RoleModel> = {};
    if (opts.backend) {
      override.backend = opts.backend;
      if (opts.backend === "mock") override.model = "mock";
    }
    if (opts.model) override.model = opts.model;
    if (opts.effort) override.effort = opts.effort;
    const controller = new AbortController();
    const promise = runScenes(work, {
      count: opts.count ?? 1,
      direction: opts.direction,
      override,
      maxCalls: opts.maxCalls,
      signal: controller.signal,
      reroll: extra.reroll,
      resume: extra.resume,
      log: () => {},
      stream: (s) => this.emit(id, { type: "llm.delta", run: "", text: s }),
      event: (e) => this.emit(id, e),
    }).finally(() => {
      this.active.delete(id);
      this.emit(id, { type: "tree.changed", why: "run-ended" });
    });
    this.active.set(id, { controller, promise });
    return { started: true };
  }

  start(id: string, opts: StartOptions) {
    return this.launch(id, opts, {});
  }
  reroll(id: string, node: NodeId, opts: StartOptions) {
    const r = this.launch(id, { ...opts, count: 1 }, { reroll: node });
    this.open(id).addFeedback({ kind: "reroll", via: "app", node });
    return r;
  }
  /** 다시 추출 요청 (1부 4.3절). 따라잡기만 하는 실행을 바로 돌린다 */
  reextract(id: string, node: NodeId, opts: StartOptions) {
    const work = this.open(id);
    this.assertIdle(id);
    if (!work.path().some((n) => n.id === node && n.body)) throw new HttpError(400, "현재 경로의 장면이 아닙니다");
    work.addMark({ node, kind: "reextract", by: "user", at: nowIso() });
    return this.launch(id, { ...opts, count: 0 }, {});
  }
  resume(id: string, runId: string, opts: StartOptions) {
    const work = this.open(id);
    const rec = readRun(work, runId);
    if (!rec) throw new HttpError(404, "실행 기록이 없습니다");
    if (rec.status === "done") throw new HttpError(400, "이미 끝난 실행입니다");
    // 이어 갈 때의 호출 상한은 지금까지 쓴 것에 더하는 몫이다
    const maxCalls = rec.spent.calls + (opts.maxCalls ?? rec.maxCalls);
    return this.launch(id, { ...opts, maxCalls }, { resume: rec, reroll: rec.reroll });
  }
  /** 집필 실행과 초안 작업을 모두 멈춘다. job을 주면 그 초안 작업만 */
  stop(id: string, job?: string) {
    const jobs = this.draftJobs.get(id);
    if (job) {
      const j = jobs?.get(job);
      if (!j) return { stopped: false };
      j.controller.abort();
      return { stopped: true };
    }
    const a = this.active.get(id);
    for (const j of jobs?.values() ?? []) j.controller.abort();
    if (!a) return { stopped: !!jobs?.size };
    a.controller.abort();
    this.open(id).addFeedback({ kind: "stop", via: "app" });
    return { stopped: true };
  }
  /** 실행과 초안 작업이 모두 끝날 때까지 (기다리는 동안 새로 시작한 작업도) */
  async wait(id: string) {
    for (;;) {
      const ps = [this.active.get(id)?.promise, ...[...(this.draftJobs.get(id)?.values() ?? [])].map((j) => j.promise)].filter(Boolean);
      if (!ps.length) return;
      await Promise.allSettled(ps);
    }
  }

  // ── 트리 조작 (실행 중에는 막는다)
  /** 들이기 → 트리 변경 → 내보내기. 옛 manuscript 파일이 앱 안의 변경을 되돌리지 않게 한다 (6부 7.3절) */
  private treeOp<T>(id: string, why: string, fn: (w: Work) => T): T {
    this.assertIdle(id);
    const work = this.open(id);
    importManuscript(work);
    const r = fn(work);
    work.syncManuscript();
    this.emit(id, { type: "tree.changed", why });
    return r;
  }
  edit(id: string, node: NodeId, body: string) {
    return this.treeOp(id, "edit", (w) => editNode(w, node, body));
  }
  rewind(id: string, node: NodeId) {
    this.treeOp(id, "rewind", (w) => rewind(w, node));
  }
  choose(id: string, node: NodeId) {
    this.treeOp(id, "choose", (w) => choose(w, node));
  }
  importEdits(id: string) {
    this.assertIdle(id);
    const r = importManuscript(this.open(id));
    if (r.changed) this.emit(id, { type: "tree.changed", why: "import" });
    return r;
  }
  exportManuscript(id: string) {
    this.assertIdle(id);
    const work = this.open(id);
    const imported = importManuscript(work); // 내보내기 전에 들인다 (6부 7.3절)
    return { imported, ...work.exportManuscript() };
  }

  // ── 결정
  /** 검토 결정. edit은 값을 고쳐 승인한다 (사실 연산만) */
  decide(id: string, opId: string, decision: Decision["decision"], patch?: Decision["patch"]) {
    const work = this.open(id);
    const view = computeState(work, work.bible(), work.path());
    const op = view.queue.find((o) => o.opId === opId);
    if (!op) throw new HttpError(404, `대기 중인 연산 ${opId}가 없습니다`);
    if (decision === "edit" && (op.op !== "fact.assert" || !patch?.value?.trim())) throw new HttpError(400, "고쳐 승인은 사실 연산에 값을 적어야 합니다");
    work.addDecision({ opId, decision, patch: decision === "edit" ? { value: patch!.value!.trim() } : undefined, at: nowIso() });
    work.addFeedback({ kind: "queue-decision", via: "app", node: op.node, detail: `${op.reason ?? ""}:${decision}` });
    this.emit(id, { type: "tree.changed", why: "decide" });
  }
  approve(id: string, kind: "contract" | "chapter" | "outline", target: string, decision: "approve" | "reject") {
    this.open(id).addApproval({ kind, target, decision, at: nowIso() });
    this.emit(id, { type: "tree.changed", why: "approve" });
  }
  clearFinding(id: string, node: NodeId, finding: string) {
    const work = this.open(id);
    const rule = work.flagged(node).find((m) => m.finding?.id === finding)?.finding?.rule;
    work.addMark({ node, kind: "cleared", clears: finding, by: "user", at: nowIso() });
    work.addFeedback({ kind: "dismiss", via: "app", node, detail: rule });
    this.emit(id, { type: "tree.changed", why: "clear" });
  }

  /** 상태 탭의 작가 연산: 줄기 열기, 내리기(dropped). 현재 위치의 노드에 붙는다 */
  threadOp(id: string, body: { action: "open"; description: string } | { action: "drop" | "reopen"; thread: string }) {
    this.assertIdle(id);
    const work = this.open(id);
    const head = work.head();
    if (!head) throw new HttpError(400, "장면이 없습니다");
    const view = computeState(work, work.bible(), work.path());
    let op: Op;
    if (body.action === "open") {
      const d = body.description?.trim();
      if (!d) throw new HttpError(400, "줄기 설명이 비었습니다");
      op = { opId: newId("op"), route: "auto", op: "thread.open", thread: { id: newId("th"), description: d } };
    } else {
      if (!view.threads.has(body.thread)) throw new HttpError(404, "없는 줄기입니다");
      op = { opId: newId("op"), route: "auto", op: "thread.update", id: body.thread, status: body.action === "drop" ? "dropped" : "open" };
    }
    work.addDelta({ node: head, run: "user", ops: [op], kind: "manual" });
    this.emit(id, { type: "tree.changed", why: "thread" });
  }

  // ── 설정과 bible
  setConfig(id: string, cfg: WorkConfig) {
    this.assertIdle(id);
    if (cfg.mode !== "novel" || !cfg.models?.write) throw new HttpError(400, "설정 형식이 맞지 않습니다");
    this.open(id).saveConfig(cfg);
  }
  private biblePath(work: Work, rel: string): string {
    if (!/^(entities\/)?[^/\\]+\.md$/.test(rel)) throw new HttpError(400, "bible 파일 이름이 맞지 않습니다");
    const p = resolve(work.p("bible"), rel);
    if (!p.startsWith(resolve(work.p("bible")) + sep)) throw new HttpError(400, "bible 밖의 경로입니다");
    return p;
  }
  bibleFiles(id: string) {
    const work = this.open(id);
    const ent = existsSync(work.p("bible", "entities")) ? readdirSync(work.p("bible", "entities")).filter((f) => f.endsWith(".md")).map((f) => `entities/${f}`) : [];
    const top = ["instructions.md", "rules.md", "voice.md", "banned.md"].filter((f) => existsSync(work.p("bible", f)));
    const b = work.bible();
    return { files: [...top, ...ent.sort()], warnings: work.warnings.splice(0), categoryLog: b.categoryLog };
  }
  readBible(id: string, rel: string) {
    const p = this.biblePath(this.open(id), rel);
    return existsSync(p) ? readFileSync(p, "utf8") : "";
  }
  writeBible(id: string, rel: string, text: string) {
    this.assertIdle(id);
    const work = this.open(id);
    const p = this.biblePath(work, rel);
    const before = existsSync(p) ? readFileSync(p, "utf8") : undefined;
    writeTextAtomic(p, text.replace(/\r\n?/g, "\n"));
    try {
      work.bible(); // 다시 읽어 본다. 읽지 못하면 되돌린다
    } catch (e) {
      if (before === undefined) rmSync(p);
      else writeTextAtomic(p, before);
      work.warnings.splice(0);
      throw new HttpError(400, `저장하지 않았습니다. bible을 읽지 못합니다: ${e instanceof Error ? e.message : e}`);
    }
    const warnings = this.bibleFiles(id).warnings;
    return { warnings };
  }
  readOutline(id: string) {
    return this.open(id).outline();
  }
  /** 자동 갱신 기록 (최근 것부터). 바꾸기 전의 아웃라인 전체는 싣지 않는다 */
  outlineUpdateLog(id: string, limit = 10) {
    return outlineUpdates(this.open(id)).slice(-limit).reverse().map(({ before: _before, ...u }) => u);
  }
  /** base는 편집기가 열 때 읽은 글이다. 그 사이에 아웃라인이 바뀌었으면(자동 갱신) 덮어쓰지 않는다 */
  writeOutline(id: string, text: string, base?: string) {
    this.assertIdle(id);
    const work = this.open(id);
    const norm = (s: string) => s.replace(/\r\n?/g, "\n");
    if (base !== undefined && norm(work.outline()) !== norm(base)) throw new HttpError(409, "편집기를 연 뒤에 아웃라인이 바뀌었습니다(자동 갱신일 수 있습니다). 아웃라인을 다시 열어 확인한 뒤 고치세요");
    writeTextAtomic(work.p("plan", "outline.md"), norm(text));
  }

  // ── 작품 초안 만들기 (8부)
  private draftStore(id: string): DraftStore {
    const s = new DraftStore(DraftStore.path(this.open(id).dir));
    if (!s.exists()) throw new HttpError(404, "이 작품에는 초안이 없습니다");
    return s;
  }
  /** 실행·생성 중에는 막고, DraftError를 HTTP 오류로 바꾸고, 바뀌었다고 알린다 */
  private draftOp<T>(id: string, stage: string, why: string, fn: (s: DraftStore) => T, opts: { quiet?: boolean } = {}): T {
    this.draftGuard(id, stage, why);
    try {
      const r = fn(this.draftStore(id));
      if (!opts.quiet) this.emit(id, { type: "setup.changed", stage, why });
      return r;
    } catch (e) {
      if (e instanceof DraftError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  /** 전제로 새 작품과 초안을 만든다 */
  draftStart(id: string, b: { premise?: string; title?: string; genre?: string; pov?: string }) {
    const premise = normalizeValue("premise", b);
    if (!premise.premise) throw new HttpError(400, "전제가 비어 있습니다");
    if (!ID_RE.test(id)) throw new HttpError(400, "작품 id는 영문, 숫자, 한글, -, _ 만 씁니다");
    if (existsSync(join(this.root, id))) throw new HttpError(409, `작품 ${id}가 이미 있습니다`);
    this.createWork(id, { sample: false, title: premise.title || undefined });
    const s = new DraftStore(DraftStore.path(this.open(id).dir));
    s.start(premise);
    this.emit(id, { type: "setup.changed", stage: "premise", why: "start" });
    return this.draftView(id);
  }
  draftView(id: string) {
    const work = this.open(id);
    const store = this.draftStore(id);
    const view = store.view();
    let metrics: DraftMetrics | undefined;
    if (view.stages.every((s) => s.status === "approved")) {
      try {
        const { content, problems } = assembleDraft(store.approvedAll());
        if (!problems.length) metrics = measureDraft(content, { statusAttrs: work.config.statusAttrs, factsPerEntity: work.config.budget.factsPerEntity });
      } catch {
        // 확정 전 조립 불가 시 지표 생략
      }
    }
    return {
      ...view,
      voicePreset: work.config.style.voicePreset ?? "",
      metrics,
      running: this.isRunning(id),
      jobs: this.draftJobsOf(id),
    };
  }
  draftEdit(id: string, stage: StageId, value: unknown) {
    this.draftOp(id, stage, "edit", (s) => s.edit(stage, value));
    return this.draftView(id);
  }
  draftApprove(id: string, stage: StageId) {
    this.draftOp(id, stage, "approve", (s) => s.approve(stage));
    return this.draftView(id);
  }
  draftRestore(id: string, stage: StageId, index: number) {
    this.draftOp(id, stage, "restore", (s) => s.restore(stage, index));
    return this.draftView(id);
  }

  // ── 초안 작업 (사용자 결정 2026-11-18: 생성 중에도 화면 조작, 생성 중 대화, 여러 단계·항목 동시 생성)
  // 집필 실행은 작품당 하나(active)이고, 초안 작업은 작품당 여럿(draftJobs)이다. 둘은 함께 돌지 않는다.

  /** 작업 목록 (화면이 단계·항목별 잠금을 그린다) */
  draftJobsOf(id: string): DraftJobView[] {
    return [...(this.draftJobs.get(id)?.values() ?? [])].map(({ id: job, stage, part, kind, keys }) => ({ job, stage, part, kind, ...(keys ? { keys } : {}) }));
  }

  /**
   * 초안 조작의 충돌 규칙.
   * - 생성·다시 뽑기가 도는 단계는 고치기·되돌리기·대안 넣기를 막는다 (결과를 자리 번호로 넣으므로 그 사이에 자리가 바뀌면 안 된다)
   * - 승인과 확정은 생성·다시 뽑기가 하나라도 돌면 막는다 (뒤 단계 작업이 끝나며 "앞이 바뀜" 표시를 지우지 않게)
   * - 대화 지우기는 그 단계의 대화가 도는 동안 막는다
   */
  private draftGuard(id: string, stage: string, op: string) {
    if (this.active.has(id)) throw new HttpError(409, "집필 실행 중에는 할 수 없습니다. 먼저 멈추세요");
    const jobs = [...(this.draftJobs.get(id)?.values() ?? [])];
    if (jobs.some((j) => j.kind === "auto")) throw new HttpError(409, "초안을 자동으로 만드는 중입니다. 끝난 뒤에 하세요");
    const making = jobs.filter((j) => j.kind !== "chat");
    const label = (s: string) => (isStage(s) ? STAGE_LABEL[s] : s);
    if (["edit", "restore", "apply"].includes(op) && making.some((j) => j.stage === stage))
      throw new HttpError(409, `'${label(stage)}' 단계를 만드는 중입니다. 끝난 뒤에 고치세요`);
    if (["approve", "finalize"].includes(op) && making.length)
      throw new HttpError(409, `만드는 중인 작업(${[...new Set(making.map((j) => label(j.stage)))].join(", ")})이 끝난 뒤에 할 수 있습니다`);
    if (op === "clear-chat" && jobs.some((j) => j.kind === "chat" && j.stage === stage)) throw new HttpError(409, "대화가 끝난 뒤에 지우세요");
  }

  /** 새 작업이 지금 도는 작업과 부딪치는지 본다 */
  private assertJobFits(id: string, job: { stage: StageId; kind: DraftJob["kind"]; keys?: string[] }) {
    if (this.active.has(id)) throw new HttpError(409, "집필 실행 중에는 할 수 없습니다. 먼저 멈추세요");
    const jobs = [...(this.draftJobs.get(id)?.values() ?? [])];
    if (job.kind === "auto") {
      if (jobs.length) throw new HttpError(409, "다른 초안 작업이 끝난 뒤에 전체 자동 생성을 시작하세요");
      return;
    }
    if (jobs.some((j) => j.kind === "auto")) throw new HttpError(409, "초안을 자동으로 만드는 중입니다. 끝난 뒤에 하세요");
    if (jobs.length >= DRAFT_JOB_MAX) throw new HttpError(409, `초안 작업은 동시에 ${DRAFT_JOB_MAX}개까지입니다. 하나가 끝난 뒤에 하세요`);
    const same = jobs.filter((j) => j.stage === job.stage);
    if (job.kind === "chat") {
      if (same.some((j) => j.kind === "chat")) throw new HttpError(409, "이 단계의 대화가 아직 끝나지 않았습니다");
      return;
    }
    const making = same.filter((j) => j.kind !== "chat");
    if (job.kind === "generate" && making.length) throw new HttpError(409, `'${STAGE_LABEL[job.stage]}' 단계를 이미 만드는 중입니다`);
    if (job.kind === "redo") {
      if (making.some((j) => j.kind === "generate")) throw new HttpError(409, `'${STAGE_LABEL[job.stage]}' 단계를 통째로 만드는 중입니다`);
      const busy = new Set(making.flatMap((j) => j.keys ?? []));
      const overlap = (job.keys ?? []).filter((k) => busy.has(k));
      if (overlap.length) throw new HttpError(409, `이미 다시 만드는 중인 항목입니다: ${overlap.join(", ")}`);
    }
  }

  /** 작업을 등록하고 끝나면 지운다. 백엔드 한도에 걸리면 같은 작품의 다른 작업도 멈춘다 (다시 시도하지 않는다는 규칙) */
  private addJob(id: string, spec: Omit<DraftJob, "id" | "promise" | "controller">, controller: AbortController, body: (job: string) => Promise<void>) {
    const job = newId("job");
    const emit = (e: TraceEvent) => this.emit(id, e);
    const promise = (async () => {
      try {
        await body(job);
      } catch (e) {
        const msg = e instanceof StopError ? `${e.reason}: ${e.message}` : e instanceof Error ? e.message : String(e);
        emit({ type: "setup.failed", stage: spec.stage, error: msg, job });
        if (e instanceof StopError && e.reason === "backend-limit") {
          for (const other of this.draftJobs.get(id)?.values() ?? []) if (other.id !== job) other.controller.abort();
        }
      }
    })().finally(() => {
      this.draftJobs.get(id)?.delete(job);
      emit({ type: "setup.changed", stage: spec.stage, why: "ended", job });
    });
    let m = this.draftJobs.get(id);
    if (!m) this.draftJobs.set(id, (m = new Map()));
    m.set(job, { ...spec, id: job, controller, promise });
    emit({ type: "setup.changed", stage: spec.stage, why: "job", job });
    return job;
  }

  private draftModels(work: Work, opts: StartOptions) {
    const cfg = work.config;
    const pick = (m: RoleModel): RoleModel => ({
      ...m,
      ...(opts.backend ? { backend: opts.backend, ...(opts.backend === "mock" ? { model: "mock" } : {}) } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
    });
    // 설정에 없으면 집필 역할의 모델 (사용자 결정 2026-11-16)
    return { draft: pick(cfg.models.draft ?? cfg.models.write) };
  }
  private setupRun(maxCalls: number): RunRecord {
    return {
      id: newId("setup"), mode: "novel", status: "running", requested: 0, remaining: 0, maxCalls, scenes: [],
      spent: { calls: 0, inputTokens: 0, outputTokens: 0, ms: 0 }, started: nowIso(),
    };
  }

  /** 만들기와 다시 뽑기. 작업으로 뒤에서 돌고 진행은 이벤트로 알린다 */
  draftGenerate(id: string, stage: StageId, opts: StartOptions & { part?: string; useChat?: boolean; keep?: string[]; only?: string[] }) {
    const work = this.open(id);
    const part = opts.part ?? STAGE_PARTS[stage][0];
    if (!part) throw new HttpError(400, "이 단계는 만들지 않습니다. 고쳐서 승인하세요");
    this.draftOp(id, stage, "check", (s) => s.checkGenerate(stage, part), { quiet: true });
    // 항목 단위 다시 뽑기 (사용자 결정 2026-11-18): only가 있으면 그 항목만, keep이 있으면 그것을 빼고
    const partial = !!(opts.keep?.length || opts.only?.length);
    const keys = partial ? this.draftOp(id, stage, "check", (s) => s.redoKeys(stage, part, { keep: opts.keep, only: opts.only }), { quiet: true }) : undefined;
    const kind = keys ? ("redo" as const) : ("generate" as const);
    this.assertJobFits(id, { stage, kind, keys });
    const store = this.draftStore(id);
    const models = this.draftModels(work, opts);
    const controller = new AbortController();
    const caller = new Caller(store.dir, this.setupRun(1), models, 1, () => "", controller.signal);
    const emit = (e: TraceEvent) => this.emit(id, e);
    const job = this.addJob(id, { stage, part, kind, keys }, controller, async (job) => {
      const { values: inputs, stamp } = store.inputs(stage);
      const first = part === STAGE_PARTS[stage][0];
      // "이 대화로 다시 만들기": 단계 대화를 생성 지시에 싣는다 (사용자 결정 2026-11-18)
      const chat = opts.useChat ? store.file(stage).chat : undefined;
      const mock = models.draft.backend === "mock";
      const delta = (d: string) => emit({ type: "setup.delta", stage, text: d, job });
      if (keys) {
        const asm = redoMessages(stage, part, inputs, store.file(stage).value, keys, { direction: opts.direction, chat, voicePreset: work.config.style.voicePreset });
        const res = await caller.call("draft", REDO_TASK, asm, delta);
        const raw = parseJsonObject<{ items?: unknown }>(res.text);
        if (!raw) throw new Error("응답에서 JSON을 읽지 못했습니다");
        // 새 후보 묶음도 순서를 섞는다
        const items = (Array.isArray(raw.items) ? raw.items : []).map((it: { key?: unknown; value?: unknown }) =>
          typeof it?.key === "string" && it.key.startsWith("picks:")
            ? { ...it, value: (cleanGenerated(stage, mock ? { picks: [it.value] } : shufflePicks({ picks: [it.value] })).picks as unknown[])[0] }
            : it,
        );
        const r = store.putRedo(stage, part, keys, items, stamp);
        emit({ type: "setup.changed", stage, why: "generated", job, ...(r.missing.length ? { note: `응답에 없어 그대로 둔 항목: ${r.missing.join(", ")}` } : {}) });
      } else {
        const task = draftTask(stage, part);
        const asm = draftMessages(task, inputs, { direction: opts.direction, current: first ? undefined : store.file(stage).value, chat, voicePreset: work.config.style.voicePreset });
        const res = await caller.call("draft", task, asm, delta);
        const raw = parseJsonObject<Record<string, unknown>>(res.text);
        if (!raw) throw new Error("응답에서 JSON을 읽지 못했습니다");
        // 후보 순서를 섞는다. mock은 첫 후보가 원래 값이어야 해서 섞지 않는다
        store.putGenerated(stage, part, cleanGenerated(stage, mock ? raw : shufflePicks(raw)), stamp);
        emit({ type: "setup.changed", stage, why: "generated", job });
      }
    });
    return { started: true, part, job };
  }

  /**
   * 단계 대화 (사용자 결정 2026-11-18: 승인 전에 AI와 말만 주고받는다. 값은 바꾸지 않는다).
   * 생성과 함께 돌 수 있고 단계마다 하나씩이다. 생성 역할의 모델로 한 번 부른다. 받는 글은 setup.delta(kind: chat)로 흘린다.
   * value를 주면 작가가 저장하지 않고 고치는 중인 값을 싣는다
   */
  draftChat(id: string, stage: StageId, b: StartOptions & { message?: string; value?: unknown }) {
    const message = typeof b.message === "string" ? b.message.trim() : "";
    if (!message) throw new HttpError(400, "말이 비어 있습니다");
    const work = this.open(id);
    this.draftOp(id, stage, "check", (s) => s.assertOpen(), { quiet: true });
    this.assertJobFits(id, { stage, kind: "chat" });
    const store = this.draftStore(id);
    const model = this.draftModels(work, b).draft;
    const controller = new AbortController();
    const caller = new Caller(store.dir, this.setupRun(1), { draft: model }, 1, () => "", controller.signal);
    const emit = (e: TraceEvent) => this.emit(id, e);
    const job = this.addJob(id, { stage, kind: "chat" }, controller, async (job) => {
      const f = store.file(stage);
      const current = b.value !== undefined ? normalizeValue(stage, b.value) : f.value;
      const asm = chatMessages(stage, store.inputs(stage).values, current, f.chat ?? [], message);
      const at = nowIso();
      const res = await caller.call("draft", CHAT_TASK, asm, (d) => emit({ type: "setup.delta", stage, text: d, kind: "chat", job }));
      const reply = res.text.trim();
      if (!reply) throw new Error("빈 대답이 왔습니다");
      store.addChat(stage, [
        { role: "author", text: message, at },
        { role: "ai", text: reply, at: nowIso() },
      ]);
      emit({ type: "setup.changed", stage, why: "chat", job });
    });
    return { started: true, job };
  }
  draftClearChat(id: string, stage: StageId) {
    this.draftOp(id, stage, "clear-chat", (s) => s.clearChat(stage));
    return this.draftView(id);
  }

  /**
   * 완전 자동 초안 생성(Auto-Draft).
   * 전제 한두 줄만으로 컨셉 3안 발산·선별 → 배경 → 인물(성격 발산·선별) → 관계(비밀 선별) → 줄거리(반전 선별 + 아웃라인) → 예시 대사까지
   * 끝까지 자동 생성하고, 단계별 Draft Lint에서 걸린 항목만 redoMessages로 최대 1회 국소 수리한다.
   */
  draftAuto(id: string, opts: StartOptions = {}) {
    const work = this.open(id);
    this.draftOp(id, "premise", "check", (s) => s.assertOpen(), { quiet: true });
    this.assertJobFits(id, { stage: "premise", kind: "auto" });
    const store = this.draftStore(id);
    const models = this.draftModels(work, opts);
    const maxCalls = opts.maxCalls ?? 18;
    const run = this.setupRun(maxCalls);
    const controller = new AbortController();
    const caller = new Caller(store.dir, run, models, maxCalls, () => "", controller.signal);
    const emit = (e: TraceEvent) => this.emit(id, e);
    const mock = models.draft.backend === "mock";

    const job = this.addJob(id, { stage: "premise", kind: "auto" }, controller, async (job) => {
      const progress = (stage: StageId, note: string) => emit({ type: "setup.changed", stage, why: "auto-step", note, job });
      const delta = (stage: StageId) => (d: string) => emit({ type: "setup.delta", stage, text: d, job });

      // 내부 선별 헬퍼: 후보 목록에 대해 최적 index를 골라 answer를 채운다
      const pickBest = async (
        stage: StageId,
        picks: DraftPick[],
        context?: unknown,
      ): Promise<DraftPick[]> => {
        if (!picks.length) return picks;
        const items = picks.map((p) => ({ id: p.id, label: p.label, options: p.options, allowEmpty: p.target.kind === "secret" }));
        const map = new Map<string, number>();
        if (!mock && run.spent.calls < maxCalls) {
          progress(stage, `${STAGE_LABEL[stage]} 최적 후보 선별 중…`);
          const asm = selectMessages(store.inputs(stage).values, items, { context, direction: opts.direction });
          const res = await caller.call("draft", SELECT_TASK, asm, delta(stage));
          const parsed = parseJsonObject<{ choices?: { id?: string; index?: number }[] }>(res.text);
          for (const ch of parsed?.choices ?? []) {
            if (typeof ch.id === "string" && typeof ch.index === "number") map.set(ch.id, ch.index);
          }
        }
        return picks.map((p) => {
          const idx = map.get(p.id);
          if (p.target.kind === "secret" && idx === -1) return { ...p, answer: "" };
          const safeIdx = idx !== undefined && idx >= 0 && idx < p.options.length ? idx : 0;
          return { ...p, answer: p.options[safeIdx] ?? "" };
        });
      };

      // 단계별 코드 검사 + 결함 키 최대 1회 국소 수리
      const lintAndRepair = async (stage: StageId, part: string) => {
        const { values: inputs, stamp } = store.inputs(stage);
        const cur = store.file(stage).value;
        const issues = lintStage(stage, cur, inputs);
        const repairable = issues.filter(
          (i) =>
            i.key &&
            partOfKey(stage, i.key) === part &&
            (i.severity === "error" ||
              ["cast.homogeneity", "cast.procedural", "plot.unused-cast", "style.defect", "style.flat-dialogue", "style.vocative-lead", "style.imperative-flat"].includes(i.code)),
        );
        const keys = [...new Set(repairable.map((i) => i.key!))].slice(0, 3);
        if (!keys.length || run.spent.calls >= maxCalls) return;
        progress(stage, `${STAGE_LABEL[stage]} 코드 검사 결함 국소 수리 중 (${keys.join(", ")})…`);
        const reasonDir = repairable.map((i) => `- ${i.message}`).join("\n");
        const direction = opts.direction ? `${opts.direction}\n\n[자동 검사 지적 — 반드시 고칠 것]\n${reasonDir}` : `[자동 검사 지적 — 반드시 고칠 것]\n${reasonDir}`;
        const asm = redoMessages(stage, part, inputs, cur, keys, { direction, voicePreset: work.config.style.voicePreset });
        const res = await caller.call("draft", REDO_TASK, asm, delta(stage));
        const raw = parseJsonObject<{ items?: unknown }>(res.text);
        if (!raw?.items) return;
        try {
          store.putRedo(stage, part, keys, raw.items, stamp);
        } catch {
          // 수리 응답이 누락되면 원본 유지
        }
      };

      // 1. 컨셉 확장 (3안 발산 → 자동 선별) + 문체 프리셋 자동 매칭
      progress("questions", "전제에서 컨셉 3안 발산 중…");
      const premise = store.state().stages.premise!.approved as PremiseValue;
      const cRes = await caller.call("draft", CONCEPT_TASK, conceptMessages(premise, { direction: opts.direction }), delta("questions"));
      const concepts = normalizeConcepts(parseJsonObject(cRes.text));
      if (!concepts.length) throw new Error("컨셉 확장 응답에서 기획안을 읽지 못했습니다");
      let chosen = concepts[0]!;
      if (concepts.length > 1 && !mock && run.spent.calls < maxCalls) {
        progress("questions", "컨셉 3안 중 최적 기획안 선별 중…");
        const sAsm = selectMessages(
          { premise },
          [{ id: "concept", label: "기획안", options: concepts.map((c) => `[${c.genre}/${c.voicePreset}] ${c.hook} / ${c.conflict} / ${c.tone}`) }],
          { direction: opts.direction },
        );
        const sRes = await caller.call("draft", SELECT_TASK, sAsm, delta("questions"));
        const idx = parseJsonObject<{ choices?: { index?: number }[] }>(sRes.text)?.choices?.[0]?.index;
        if (typeof idx === "number" && idx >= 0 && idx < concepts.length) chosen = concepts[idx]!;
      }
      // 빈 제목/장르/시점은 선택된 컨셉으로 보완하고, 문체 프리셋을 작품 설정에 반영한다
      const nextPremise: PremiseValue = {
        premise: premise.premise,
        title: premise.title || chosen.title,
        genre: premise.genre || chosen.genre,
        pov: premise.pov || chosen.pov,
      };
      if (JSON.stringify(nextPremise) !== JSON.stringify(premise)) {
        store.edit("premise", nextPremise);
        store.approve("premise");
      }
      if (chosen.voicePreset && work.config.style.voicePreset !== chosen.voicePreset) {
        work.saveConfig({ ...work.config, style: { ...work.config.style, voicePreset: chosen.voicePreset } });
      }
      const qStamp = store.inputs("questions").stamp;
      store.putGenerated("questions", "main", conceptToQuestions(chosen), qStamp);
      store.approve("questions");

      // 공통 단계 생성 헬퍼
      const genStage = async (stage: StageId, part: string) => {
        progress(stage, `${STAGE_LABEL[stage]} 만드는 중…`);
        const { values: inputs, stamp } = store.inputs(stage);
        const first = part === STAGE_PARTS[stage][0];
        const task = draftTask(stage, part);
        const asm = draftMessages(task, inputs, { direction: opts.direction, current: first ? undefined : store.file(stage).value, voicePreset: work.config.style.voicePreset });
        const res = await caller.call("draft", task, asm, delta(stage));
        const raw = parseJsonObject<Record<string, unknown>>(res.text);
        if (!raw) throw new Error(`${STAGE_LABEL[stage]} 응답에서 JSON을 읽지 못했습니다`);
        store.putGenerated(stage, part, cleanGenerated(stage, mock ? raw : shufflePicks(raw)), stamp);
      };

      // 2. 배경과 규칙
      await genStage("world", "main");
      await lintAndRepair("world", "main");
      store.approve("world");

      // 3. 인물 (Lint & 국소 수리 → 성격·결핍 발산 자동 선별)
      await genStage("characters", "main");
      await lintAndRepair("characters", "main");
      const charVal = store.file("characters").value as { picks: DraftPick[] };
      if (charVal.picks.length) {
        charVal.picks = await pickBest("characters", charVal.picks, charVal);
        store.edit("characters", charVal);
      }
      store.approve("characters");

      // 4. 관계와 비밀 (비밀 자동 선별 → Lint & 국소 수리)
      await genStage("relations", "main");
      const relVal = store.file("relations").value as { picks: DraftPick[] };
      if (relVal.picks.length) {
        relVal.picks = await pickBest("relations", relVal.picks, relVal);
        store.edit("relations", relVal);
      }
      await lintAndRepair("relations", "main");
      store.approve("relations");

      // 5. 줄거리 (뼈대 + 반전·결말 선별 → 장별 아웃라인 → Lint & 국소 수리)
      await genStage("plot", "beats");
      const plotVal = store.file("plot").value as { picks: DraftPick[] };
      if (plotVal.picks.length) {
        plotVal.picks = await pickBest("plot", plotVal.picks, plotVal);
        store.edit("plot", plotVal);
      }
      await genStage("plot", "chapters");
      await lintAndRepair("plot", "chapters");
      store.approve("plot");

      // 6. 말투와 문체 (예시 대사 + 작품 고유 서술 원칙 → Lint & 국소 수리)
      await genStage("style", "examples");
      await lintAndRepair("style", "examples");
      store.approve("style");

      emit({ type: "setup.changed", stage: "style", why: "auto-done", note: `자동 초안 완료 (${run.spent.calls}호출, 문체: ${chosen.voicePreset})`, job });
    });
    return { started: true, job };
  }

  /** 확정: bible로 바꾸고 검증한다. 임시 폴더에서 읽어 경고가 0건일 때만 작품에 쓴다 (8부 3절) */
  draftFinalize(id: string, opts: { autoApprove?: boolean } = {}): { ok: true; files: string[] } | { ok: false; problems: string[] } {
    const work = this.open(id);
    return this.draftOp(id, "finalize", "finalize", (s) => {
      if (opts.autoApprove) {
        for (const stage of STAGES) {
          if (s.status(stage) !== "approved") s.approve(stage);
        }
      }
      const statusAttrs = work.config.statusAttrs;
      const { content, problems } = assembleDraft(s.approvedAll());
      const invalid = [...problems, ...validateDraft(content, statusAttrs)];
      if (invalid.length) return { ok: false as const, problems: invalid };
      const { files } = draftToBible(content, statusAttrs);
      const tmp = mkdtempSync(join(tmpdir(), "draft-final-"));
      try {
        writeDraftFiles(tmp, files);
        const warnings = loadBible(join(tmp, "bible"), statusAttrs).warnings;
        if (warnings.length) return { ok: false as const, problems: warnings.map((w) => `bible 경고: ${w}`) };
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      writeDraftFiles(work.dir, files);
      s.markFinalized();
      this.emit(id, { type: "tree.changed", why: "draft-finalize" });
      return { ok: true as const, files: Object.keys(files).sort() };
    });
  }

  // ── 화면용 상태
  snapshot(id: string) {
    const work = this.open(id);
    let bible;
    try {
      bible = work.bible();
    } catch (e) {
      throw new HttpError(422, `bible을 읽지 못했습니다: ${e instanceof Error ? e.message : e}. bible 파일을 고친 뒤 새로 고치세요`);
    }
    const path = work.path();
    const view = computeState(work, bible, path);
    const contracts = new Map(work.contracts().map((c) => [c.id, c]));
    const summaries = work.summaries();
    const nodes = work.nodes();
    const name = (eid?: string) => (eid ? (view.entities.get(eid)?.name ?? eid) : "");
    const reRequested = reextractRequests(work);
    const planChecks = new Map(work.planCheckNotes().map((n) => [n.node, n.items]));
    const scenes = path
      .filter((n) => n.body)
      .map((n) => {
        const c = n.contract ? contracts.get(n.contract) : undefined;
        const sibs = nodes.filter((x) => x.parent === n.parent && x.body);
        return {
          id: n.id,
          by: n.by,
          via: n.via,
          chapter: n.chapter,
          revised: !!n.revises,
          carried: !!n.sameAs,
          body: n.body!,
          tagged: reAddTags(n.body!, n.speech),
          contract: c ? { id: c.id, gist: c.gist, closesChapter: !!c.closesChapter } : undefined,
          summary: summaries.filter((s) => s.level === "scene" && s.node === n.id).pop()?.text,
          chapterSummary: summaries.filter((s) => s.level === "chapter" && s.node === n.id).pop()?.text,
          chapterStale: !!summaries.filter((s) => s.level === "chapter" && s.node === n.id).pop()?.stale,
          flagged: work.flagged(n.id).map((m) => m.finding!),
          siblings: sibs.map((s) => ({ id: s.id, created: s.created, preview: s.body!.slice(0, 60), by: s.by })),
          extracted: view.extracted.has(n.id),
          reextractPending: reRequested.has(n.sameAs ?? n.id),
          moment: view.moments.find((m) => m.id === view.placement.get(n.id))?.label,
          planCheck: planChecks.get(n.id),
        };
      });
    const tCfg = work.config.threads;
    const threads = threadRefs(view).map(({ ref, thread: t }) => ({
      id: t.id, ref, description: t.description, status: t.status, origin: t.origin, idle: threadIdle(path, t),
      alert: (t.status === "open" || t.status === "advanced") && threadIdle(path, t) >= tCfg.idleAlert,
      warn: (t.status === "open" || t.status === "advanced") && threadIdle(path, t) >= tCfg.idleWarn,
      history: t.history.map((h) => ({ status: h.status, quote: h.quote })),
    }));
    const clock = clockOf(view, path);
    const timeline = view.moments.map((m) => ({
      id: m.id, label: m.label, current: m.id === clock.moment.id,
      scenes: path.filter((n) => n.body && view.placement.get(n.id) === m.id).map((n) => scenes.findIndex((s) => s.id === n.id) + 1),
    }));
    const runs = existsSync(work.p("runs"))
      ? readdirSync(work.p("runs")).sort().slice(-10).reverse().map((r) => readRun(work, r)).filter((x): x is RunRecord => !!x)
      : [];
    const latest = runs[0];
    let gate: unknown;
    if (latest?.status === "waiting" && latest.gate) {
      const c = latest.gate.kind === "contract" ? contracts.get(latest.gate.target ?? "") : undefined;
      gate = {
        run: latest.id,
        kind: latest.gate.kind,
        label: GATE_LABEL[latest.gate.kind],
        target: latest.gate.target,
        outline: latest.gate.kind === "outline" ? work.outline() : undefined,
        outlineChanged: latest.gate.kind === "outline" ? work.outlineHash() !== latest.gate.target : undefined,
        contract: c && {
          ...c,
          cast: c.cast.map(name),
          pov: name(c.pov),
          location: name(c.location),
          mentions: (c.mentions ?? []).map(name),
          rewriteOf: c.rewriteOf,
          time: c.time,
          threads: (c.threads?.move ?? []).map((t) => view.threads.get(t)?.description ?? t),
        },
      };
    }
    return {
      id,
      config: work.config,
      running: this.isRunning(id),
      head: work.head(),
      scenes,
      queue: view.queue.map((op) => ({ opId: op.opId, reason: op.reason, node: op.node, text: describeOp(view, op), editable: op.op === "fact.assert", value: op.op === "fact.assert" ? op.fact.value : undefined })),
      entities: [...view.entities.values()].map((e) => ({ id: e.id, name: e.name, kind: e.kind, origin: e.origin })),
      // 엑스트라 명부: 추출로 생긴 인물. 누구인지 한 줄과 나온 장면
      extras: extrasOf(view, path).map((x) => ({ id: x.entity.id, name: x.entity.name, role: x.entity.role, count: x.count, first: x.first?.scene, last: x.last?.scene })),
      facts: view.facts.map((f) => ({ id: f.id, subject: name(f.subject), attr: f.attr, value: f.value, category: f.category, origin: f.origin, certainty: f.certainty })),
      claims: view.claims.map((f) => ({ id: f.id, speaker: name(f.speaker), subject: name(f.subject), attr: f.attr, value: f.value, source: f.source, quote: f.evidence?.quote })),
      closed: view.closed.slice(-30).map((f) => ({ id: f.id, subject: name(f.subject), attr: f.attr, value: f.value, refuted: f.standing === "refuted" })),
      threads,
      timeline,
      flashback: clock.flashback,
      outline: { hash: work.outlineHash(), approved: work.outlineHash() ? work.approval("outline", work.outlineHash()!) === "approve" : true },
      tokens: { coefficient: work.tokensPerChar(), checkpoints: work.checkpoints().length },
      feedback: work.feedback().slice(-20).reverse(),
      runs,
      gate,
      warnings: work.warnings.splice(0),
    };
  }
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

