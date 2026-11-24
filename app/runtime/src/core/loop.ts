// 소설 루프 (3부). 기획 → 집필 → 코드 검사 → LLM 검수 → 수리 → 수용 → 상태 갱신.
// 실행은 장면 경계에서만 멈추고 다시 시작한다. 게이트에서 기다리면 status가 waiting이 된다.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import type { Bible } from "./bible.ts";
import { buildNameMap } from "./bible.ts";
import { isStyleRule, runChecks, STYLE_NOTE_RULES } from "./checks.ts";
import {
  type Assembled, type Ctx, chapterSummaryMessages, judgeMessages, nameOf, planMessages, reviewMessages,
  rewriteTask, summarizeMessages, writeMessages,
} from "./context.ts";
import { extractNode } from "./extract.ts";
import { Caller, StopError } from "./llm.ts";
import { pruneRuns } from "./retention.ts";
import { createStreamStripper, stripTags, type Stripped } from "./speech.ts";
import { clockOf, computeState, openThreads, resolveDelta, type StateView, threadRefs } from "./state.ts";
import type { Work } from "./store.ts";
import { importManuscript } from "./tree.ts";
import type {
  CountNote, Fact, Finding, GateKind, Id, Node, NodeId, Role, RoleModel, RunRecord, SceneContract, StepRecord, TimeRelation, TraceEvent,
} from "./types.ts";
import { appendJsonl, hash, newId, nowIso, parseJsonObject, quoteInText, writeJsonAtomic } from "./util.ts";

export { buildOps } from "./extract.ts";

export interface RunOptions {
  /** 쓸 장면 수. 0이면 따라잡기(추출·요약·챕터 마무리)만 한다 */
  count: number;
  direction?: string;
  /** 모든 역할에 같은 모델을 쓴다 */
  override?: Partial<RoleModel>;
  /** 실행 전체의 LLM 호출 상한. 없으면 work.json */
  maxCalls?: number;
  /** 이 노드의 형제를 새로 쓴다 (리롤) */
  reroll?: NodeId;
  /** 기다리거나 멈춘 실행을 이어 간다 */
  resume?: RunRecord;
  signal?: AbortSignal;
  log: (line: string) => void;
  /** 집필 스트림을 받는다 (표식은 뗀 글자) */
  stream?: (s: string) => void;
  event?: (e: TraceEvent) => void;
}

interface Evaluated {
  work: string;
  stripped: Stripped;
  findings: Finding[];
}

type Step = (s: Omit<StepRecord, "seq" | "ended">) => void;

class Waiting extends Error {
  constructor(readonly gate: GateKind, readonly target?: Id) {
    super(gate);
  }
}

export function newRunId(): string {
  return `${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${newId("r").slice(-4)}`;
}

export function readRun(work: Work, id: string): RunRecord | undefined {
  const f = work.p("runs", id, "run.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as RunRecord) : undefined;
}

export async function runScenes(work: Work, opts: RunOptions): Promise<RunRecord> {
  const maxCalls = opts.maxCalls ?? work.config.limits.maxCalls;
  const run: RunRecord = opts.resume
    ? { ...opts.resume, status: "running", stopReason: undefined, stopDetail: undefined, gate: undefined, ended: undefined, maxCalls: opts.maxCalls ?? opts.resume.maxCalls }
    : {
        id: newRunId(), mode: "novel", status: "running", scenes: [], requested: opts.reroll ? 1 : opts.count,
        remaining: opts.reroll ? 1 : opts.count, maxCalls, reroll: opts.reroll,
        spent: { calls: 0, inputTokens: 0, outputTokens: 0, ms: 0 }, started: nowIso(),
      };
  const runDir = work.p("runs", run.id);
  mkdirSync(runDir, { recursive: true });
  const models = Object.fromEntries(
    Object.entries(work.config.models).map(([k, v]) => [k, { ...v, ...opts.override }]),
  ) as Record<Role, RoleModel>;
  let bible: Bible | undefined;
  // mock은 사용량을 지어내므로 계수 보정에 쓰지 않는다
  const caller = new Caller(runDir, run, models, run.maxCalls, () => bible?.hash ?? "", opts.signal, (usage, chars, backend) => {
    if (backend !== "mock") updateCoefficient(work, usage, chars);
  });
  const saveRun = () => writeJsonAtomic(`${runDir}/run.json`, run);
  saveRun();
  const emit = (e: TraceEvent) => opts.event?.(e);
  const log = (line: string) => {
    opts.log(line);
    emit({ type: "log", run: run.id, text: line });
  };
  const o: RunOptions = { ...opts, log };
  let seq = existsSync(`${runDir}/steps.jsonl`) ? readFileSync(`${runDir}/steps.jsonl`, "utf8").split("\n").filter(Boolean).length : 0;
  const step: Step = (s) => {
    appendJsonl(`${runDir}/steps.jsonl`, { ...s, seq: ++seq, ended: nowIso() });
    emit({ type: "stage", run: run.id, stage: s.stage, unit: s.unit, status: s.status === "failed" ? "failed" : "done", note: s.note });
  };
  const output = (rec: Record<string, unknown>) => {
    const id = newId("out");
    appendJsonl(`${runDir}/outputs.jsonl`, { id, ...rec });
    return id;
  };

  emit({ type: "run.started", run: run.id });
  log(`실행 ${run.id} ${opts.resume ? "재개" : "시작"}. 모델: ${models.write.backend}/${models.write.model}${models.write.effort ? ` (${models.write.effort})` : ""} · 호출 상한 ${run.maxCalls}`);
  for (const w of work.warnings.splice(0)) log(`  경고: ${w}`);
  let streak = 0;
  const check = () => {
    if (opts.signal?.aborted) throw new StopError("user", "사용자가 멈췄습니다");
  };

  try {
    // 보존 기간: 최근 실행만 호출 전문을 남긴다 (6부 6절)
    const pruned = pruneRuns(work, run.id);
    if (pruned) log(`  오래된 실행 ${pruned}개의 호출 전문을 지웠습니다 (최근 ${work.config.retention.keepRuns}개만 남김)`);
    bible = work.bible();
    // 장면 경계: 외부 편집 들이기 (6부 7.3절)
    importEdits(work, log, emit);
    await catchUp(work, bible, caller, run, o, step);

    while (run.remaining > 0) {
      check();
      bible = work.bible();
      for (const w of work.warnings.splice(0)) log(`  경고: ${w}`);
      importEdits(work, log, emit);
      await catchUp(work, bible, caller, run, o, step);

      const rerollTarget = opts.reroll ? work.node(opts.reroll) : undefined;
      if (opts.reroll && !rerollTarget) throw new Error(`리롤할 노드 ${opts.reroll}가 없습니다`);
      const path = rerollTarget ? (rerollTarget.parent ? work.path(rerollTarget.parent) : []) : work.path();
      const view = computeState(work, bible, path);
      // 토큰 계수는 장면 시작 때 정한다. 이 장면의 호출로 보정한 값은 다음 장면부터 쓴다
      const ctx: Ctx = { work, bible, view, path, summaries: work.summaries(), coef: work.tokensPerChar() };

      // 게이트와 정지 조건 (3부 10.3, 10.4절)
      if (view.queue.length > work.config.queueMax) throw new StopError("queue-full", `검토 대기 ${view.queue.length}건이 상한 ${work.config.queueMax}을 넘었습니다`);
      if (work.config.gates.conflict && view.queue.some((q) => q.reason === "conflict")) throw new Waiting("conflict");
      if (work.config.gates.newEntity && view.queue.some((q) => q.reason === "new-entity")) throw new Waiting("newEntity");
      if (view.queue.length) log(`  검토 대기 ${view.queue.length}건 (결정 전에는 상태에 없음)`);
      // 챕터 수용 게이트: 경로의 마지막 장면이 챕터를 닫았고 승인되지 않았으면 다음 기획을 하지 않는다.
      // 승인은 첫 노드 id에 묶는다. 게이트에서 그 장면을 고쳐도 승인 대상이 바뀌지 않는다
      const lastScene = [...path].reverse().find((n) => n.body);
      if (work.config.gates.chapter && lastScene?.contract && work.contracts().find((c) => c.id === lastScene.contract)?.closesChapter) {
        const target = work.firstNode(lastScene.id);
        if (work.approval("chapter", target) !== "approve") throw new Waiting("chapter", target);
      }

      // ── 기획
      // 리롤: 계약이 있으면 그 계약을 다시 쓴다. 계약이 없는 장면(작가가 쓴 글)은 원본에서 계약을 뽑아 같은 자리를 다시 쓴다
      const after = path[path.length - 1]?.id;
      const rewriteOf = rerollTarget && !rerollTarget.contract ? rerollTarget : undefined;
      let contract: SceneContract | undefined;
      if (rerollTarget?.contract) contract = work.contracts().find((c) => c.id === rerollTarget.contract);
      if (!contract) contract = pendingContract(work, after, rewriteOf?.id);
      const originalId = rewriteOf?.id ?? contract?.rewriteOf;
      if (originalId) ctx.original = work.node(originalId)?.body;
      if (contract) {
        log(`\n[기획] ${rerollTarget ? "리롤: 원래 계약을 씁니다" : "승인된 계약을 씁니다"} (${contract.chapter} ${contract.index}번째 장면)`);
      } else {
        // 아웃라인 승인 게이트: 기획이 아웃라인을 읽을 때만. 비었으면 보지 않는다. 내용이 바뀌면 다시 승인을 받는다
        const outline = work.outlineHash();
        if (work.config.gates.outline && !rewriteOf && outline && work.approval("outline", outline) !== "approve") throw new Waiting("outline", outline);
        const slot = rewriteOf
          ? { chapter: rewriteOf.chapter ?? "ch1", index: path.filter((n) => n.body && n.chapter === (rewriteOf.chapter ?? "ch1")).length + 1 }
          : nextSlot(work, path);
        const mustClose = !rewriteOf && slot.index >= work.config.chapterMaxScenes;
        log(`\n[기획] ${slot.chapter} ${slot.index}번째 장면${rewriteOf ? " (리롤: 원래 장면에서 계약을 뽑아 같은 자리를 다시 씁니다)" : ""}${mustClose ? " (챕터 장면 수 상한: 이 장면에서 닫는다)" : ""}`);
        contract = await plan(ctx, caller, { ...slot, direction: opts.direction, length: work.config.length, mustClose }, o, step);
        contract.after = after;
        contract.rewriteOf = rewriteOf?.id;
        work.addContract(contract);
        logContract(view, contract, log);
        if (work.config.gates.contract) throw new Waiting("contract", contract.id);
      }

      // ── 집필
      check();
      log(`\n[집필]`);
      emit({ type: "draft.reset", run: run.id, label: "집필" });
      const base = writeMessages(ctx, contract);
      const draft = await write(ctx, caller, contract, base, o, step);

      // ── 검사·검수·수리
      const result = await checkAndRepair(ctx, caller, contract, base, draft, o, step, output);

      // ── 수용
      check();
      const final = result.final;
      const node: Node = {
        id: newId("n"),
        parent: after,
        by: "model",
        body: final.stripped.text,
        via: "run",
        contract: contract.id,
        chapter: contract.chapter,
        run: run.id,
        speech: final.stripped.speech,
        created: nowIso(),
      };
      work.addNode(node);
      work.setHead(node.id, rerollTarget ? "choose" : "append");
      const hard = final.findings.filter((f) => f.severity === "hard");
      for (const f of hard) work.addMark({ node: node.id, kind: "flagged", finding: f, by: run.id, at: nowIso() });
      work.addCountNote(countNote(node.id, run.id, result.first.findings, final.stripped.text.length));
      // 설정 재주입: 검수가 말투가 벗어났다고 본 인물 (2부 7절)
      for (const f of final.findings.filter((x) => x.rule === "voice.drift" && x.entity)) {
        work.addCountNote({ kind: "reinforce", node: node.id, run: run.id, entity: f.entity!, facts: f.basis?.facts, finding: { quote: f.quote, message: f.message } });
        log(`  재주입: ${nameOf(view, f.entity)}의 설정을 다음 ${work.config.reinforce.scenes}장면 동안 다시 넣습니다`);
      }
      if (result.first.findings.some((f) => f.rule === "form.refusal" && f.severity === "hard")) work.addFeedback({ kind: "refusal", via: "run", node: node.id });
      run.scenes.push(node.id);
      run.remaining--;
      saveRun();
      step({ stage: "accept", unit: contract.id, status: "done", output: node.id, calls: [], started: nowIso() });
      emit({ type: "node.accepted", run: run.id, node: node.id, flagged: hard.length });
      log(`\n[수용] ${node.id} (${final.stripped.text.replace(/\s/g, "").length}자)${hard.length ? ` · 남은 hard ${hard.length}건 표시` : ""}`);

      // ── 상태 갱신
      bible = work.bible();
      await updateAfterAccept(work, bible, caller, run, node, contract, o, step);
      if (contract.closesChapter) {
        await chapterSummary(work, bible, caller, run, node, o, step);
        await styleJudge(work, bible, caller, run, node, o, step);
      }
      warnIdleThreads(work, bible, log);
      work.syncManuscript(); // 내보낸 적이 있으면 manuscript/를 트리에 맞춘다

      streak = hard.length ? streak + 1 : 0;
      if (streak >= work.config.limits.hardStreak) throw new StopError("hard-streak", `표시하고 수용한 장면이 ${streak}번 이어졌습니다`);
      if (opts.reroll) break;
    }
    run.status = "done";
    emit({ type: "run.finished", run: run.id });
  } catch (e) {
    if (e instanceof Waiting) {
      run.status = "waiting";
      run.gate = { kind: e.gate, target: e.target };
      log(`\n[대기] 게이트 ${GATE_LABEL[e.gate]}${e.target ? ` (${e.target})` : ""}. 처리한 뒤 이어 가기를 누르세요`);
      emit({ type: "run.waiting", run: run.id, gate: e.gate, target: e.target });
    } else {
      run.status = "stopped";
      if (e instanceof StopError) {
        run.stopReason = e.reason;
        run.stopDetail = e.message;
      } else {
        run.stopReason = "error";
        run.stopDetail = e instanceof Error ? e.message : String(e);
      }
      log(`\n[정지] ${run.stopReason}: ${run.stopDetail}`);
      emit({ type: "run.stopped", run: run.id, reason: run.stopReason, detail: run.stopDetail });
    }
  } finally {
    run.ended = nowIso();
    saveRun();
  }
  log(`\n실행 ${run.status === "waiting" ? "대기" : "끝"}: 장면 ${run.scenes.length}개, 호출 ${run.spent.calls}회, 토큰 in/out ${run.spent.inputTokens}/${run.spent.outputTokens}, ${(run.spent.ms / 1000).toFixed(0)}초`);
  return run;
}

export const GATE_LABEL: Record<GateKind, string> = {
  contract: "장면 계약 승인",
  chapter: "챕터 수용",
  conflict: "설정 충돌",
  newEntity: "주요 신규 인물",
  outline: "아웃라인 승인",
};

/** 사용량으로 글자당 토큰을 EMA 보정한다 (2부 6.3절). 다음 장면부터 쓴다 */
export function updateCoefficient(work: Work, usage: { inputTokens?: number } | undefined, chars: number) {
  if (!usage?.inputTokens || chars < 500) return;
  const observed = usage.inputTokens / chars;
  if (!(observed > 0.05 && observed < 5)) return;
  const prev = work.tokensPerChar();
  work.setTokensPerChar(Math.round((prev * 0.8 + observed * 0.2) * 1000) / 1000, 1);
}

function warnIdleThreads(work: Work, bible: Bible, log: (l: string) => void) {
  const path = work.path();
  const view = computeState(work, bible, path);
  const scenes = path.filter((n) => n.body);
  for (const t of openThreads(view)) {
    const i = scenes.findIndex((n) => n.id === t.lastTouched);
    const idle = i < 0 ? 0 : scenes.length - 1 - i;
    if (idle >= work.config.threads.idleAlert) log(`  줄기 경고: '${t.description}'가 ${idle}장면째 그대로입니다`);
  }
}

function logContract(view: StateView, contract: SceneContract, log: (l: string) => void) {
  log(`  요지: ${contract.gist}`);
  log(`  출연: ${contract.cast.map((c) => nameOf(view, c)).join(", ")} / 시점: ${nameOf(view, contract.pov)}${contract.closesChapter ? " / 챕터를 닫음" : ""}`);
  if (contract.mentions?.length) log(`  언급: ${contract.mentions.map((c) => nameOf(view, c)).join(", ")}`);
  if (contract.time) log(`  시간: ${contract.time.relation}${contract.time.label ? ` (${contract.time.label})` : ""}`);
  if (contract.threads?.move.length) log(`  줄기: ${contract.threads.move.map((id) => view.threads.get(id)?.description ?? id).join(" / ")}`);
  for (const m of contract.must) log(`  반드시 [${m.id}] ${m.text}`);
  for (const m of contract.mustNot) log(`  금지   [${m.id}] ${m.text}`);
}

/** 현재 위치 뒤에 쓸, 승인되었고 아직 쓰이지 않은 계약 */
function pendingContract(work: Work, after: NodeId | undefined, rewriteOf?: NodeId): SceneContract | undefined {
  const used = new Set(work.rawNodes().map((n) => n.contract).filter(Boolean));
  const c = work.contracts().filter((x) => x.after === after && x.rewriteOf === rewriteOf && !used.has(x.id)).pop();
  if (!c) return undefined;
  const d = work.approval("contract", c.id);
  if (d === "approve") return c;
  if (d === undefined && work.config.gates.contract) throw new Waiting("contract", c.id);
  return undefined; // 기각되었거나 게이트가 꺼진 뒤의 묵은 계약은 다시 기획한다
}

function importEdits(work: Work, log: (l: string) => void, emit: (e: TraceEvent) => void) {
  const r = importManuscript(work);
  for (const p of r.problems) log(`  외부 편집: ${p}`);
  if (r.changed) {
    log(`  외부 편집 ${r.changed}건을 들였습니다 (revision ${r.reattached?.revised.length}, 가져온 변경분 ${r.reattached?.carried})`);
    emit({ type: "tree.changed", why: "import" });
  }
}

function nextSlot(work: Work, path: Node[]): { chapter: string; index: number } {
  const last = [...path].reverse().find((n) => n.body);
  const contracts = new Map(work.contracts().map((c) => [c.id, c]));
  let chapter = last?.chapter ?? "ch1";
  const lastContract = last?.contract ? contracts.get(last.contract) : undefined;
  if (lastContract?.closesChapter) chapter = `ch${Number(chapter.replace(/\D/g, "") || "1") + 1}`;
  const index = path.filter((n) => n.body && n.chapter === chapter).length + 1;
  return { chapter, index };
}

/** 챕터 요약의 입력 해시: 그 챕터 장면 요약들 (4부 7절) */
function chapterInputs(work: Work, last: Node): { scenes: Node[]; sums: string[]; inputs: string } {
  const path = work.path(last.id);
  const scenes = path.filter((n) => n.body && n.chapter === last.chapter);
  const summaries = work.summaries();
  const sums = scenes.map((n) => summaries.filter((s) => s.level === "scene" && s.node === n.id).pop()?.text ?? "(요약 없음)");
  return { scenes, sums, inputs: hash(sums.join("\n")) };
}

/** 챕터가 닫힐 때의 챕터 요약 (4부 4절). 고친 챕터는 따라잡기가 이것만 다시 부른다 */
async function chapterSummary(work: Work, bible: Bible, caller: Caller, run: RunRecord, last: Node, opts: RunOptions, step: Step) {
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

/** 챕터가 닫힐 때의 문체 판정 (7부 7.5절). 실패해도 다시 시도하지 않는다 */
async function styleJudge(work: Work, bible: Bible, caller: Caller, run: RunRecord, last: Node, opts: RunOptions, step: Step) {
  const path = work.path(last.id);
  const scenes = path.filter((n) => n.body && n.chapter === last.chapter);
  const view = computeState(work, bible, path);
  const ctx: Ctx = { work, bible, view, path, summaries: [] };
  const started = nowIso();
  // 문체 판정: 모델이 쓴 장면만 (7부 7.5절)
  const modelScenes = scenes.filter((n) => n.by === "model" && !n.revises);
  if (!modelScenes.length) return;
  const j = await caller.call("review", "style-judge", judgeMessages(ctx, modelScenes.map((n) => n.body!)));
  const raw = parseJsonObject<{ findings?: { rule?: string; quote?: string; message?: string }[] }>(j.text);
  const all = modelScenes.map((n) => n.body!).join("\n");
  const findings = (raw?.findings ?? [])
    .filter((f) => f.rule?.startsWith("style.judge.") && quoteInText(f.quote, all))
    .map((f) => ({ rule: f.rule!, quote: f.quote!, message: f.message ?? f.rule! }));
  work.addCountNote({ kind: "judge", node: last.id, chapter: last.chapter ?? "", run: run.id, findings });
  step({ stage: "style-judge", unit: last.id, status: raw ? "done" : "failed", calls: [j.callId], started, note: `판정 ${findings.length}건` });
  opts.log(`  문체 판정 ${findings.length}건을 다음 챕터의 지침으로 넘깁니다`);
}

// ────────────────────────────────────────── 기획

async function plan(
  ctx: Ctx, caller: Caller,
  slot: { chapter: string; index: number; direction?: string; length: SceneContract["length"]; mustClose?: boolean },
  opts: RunOptions, step: Step,
): Promise<SceneContract> {
  let errors: string[] | undefined;
  const started = nowIso();
  const calls: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await caller.call("plan", "plan", planMessages(ctx, { ...slot, errors }));
    calls.push(r.callId);
    const raw = parseJsonObject<{
      gist?: string; cast?: string[]; pov?: string; location?: string | null; introduces?: string[]; mentions?: string[];
      must?: string[]; mustNot?: string[]; closesChapter?: boolean; threads?: unknown; time?: { relation?: string; label?: string | null };
    }>(r.text);
    errors = [];
    if (!raw) {
      errors.push("JSON을 읽지 못했다");
      continue;
    }
    const names = buildNameMap([...ctx.view.entities.values()]);
    const introduces = (raw.introduces ?? []).filter((n) => !names.has(n));
    const cast: Id[] = [];
    for (const n of raw.cast ?? []) {
      const id = names.get(n);
      if (id) cast.push(id);
      else if (!introduces.includes(n)) errors.push(`cast의 '${n}'이 엔티티 목록에 없다. 새 인물이면 introduces에 적는다`);
    }
    const pov = raw.pov ? names.get(raw.pov) : undefined;
    if (raw.pov && !pov) errors.push(`pov '${raw.pov}'를 찾지 못했다`);
    if (pov && !cast.includes(pov)) errors.push("pov가 cast 안에 없다");
    // 장소는 엔티티가 아닐 수 있다. 못 찾으면 비우고 계속한다
    const location = raw.location ? names.get(raw.location) : undefined;
    if (raw.location && !location) opts.log(`  장소 '${raw.location}'는 엔티티가 아니라 계약에서 뺐습니다`);
    // 언급 인물: 못 찾거나 출연진에 있으면 뺀다 (오류로 보지 않는다)
    const mentions: Id[] = [];
    for (const n of raw.mentions ?? []) {
      const id = names.get(n);
      if (!id) opts.log(`  언급 인물 '${n}'는 엔티티가 아니라 뺐습니다`);
      else if (!cast.includes(id) && !mentions.includes(id)) mentions.push(id);
    }
    // 줄기: 번호를 풀고, 없거나 닫힌 줄기는 뺀다 (오류로 보지 않는다)
    const refs = new Map(threadRefs(ctx.view).map((t) => [t.ref, t.thread]));
    const move: Id[] = [];
    for (const ref of Array.isArray(raw.threads) ? raw.threads : []) {
      const t = typeof ref === "string" ? refs.get(ref.trim().replace(/^\[|\]$/g, "")) : undefined;
      if (!t || t.status === "resolved" || t.status === "dropped") opts.log(`  줄기 '${String(ref)}'는 열린 줄기가 아니라 뺐습니다`);
      else if (!move.includes(t.id)) move.push(t.id);
    }
    // 시간: 모르는 값이면 뺀다
    let time: SceneContract["time"];
    const rel = raw.time && typeof raw.time === "object" ? raw.time.relation : undefined;
    if (rel === "same" || rel === "later" || rel === "earlier") {
      time = { relation: rel as TimeRelation, label: raw.time?.label?.trim() || undefined, asOf: clockOf(ctx.view, ctx.path).moment.id };
    } else if (raw.time) opts.log(`  시간 관계 '${String(rel)}'를 읽지 못해 계약에서 뺐습니다`);
    if (!raw.must?.length) errors.push("must가 비었다");
    if (!raw.gist) errors.push("gist가 비었다");
    if (errors.length) {
      opts.log(`  계약 검증 실패: ${errors.join("; ")}`);
      continue;
    }
    const contract: SceneContract = {
      id: newId("sc"),
      chapter: slot.chapter,
      index: slot.index,
      closesChapter: raw.closesChapter || slot.mustClose || undefined,
      gist: raw.gist!,
      cast,
      pov,
      location,
      mentions: mentions.length ? mentions : undefined,
      threads: move.length ? { move } : undefined,
      time,
      introduces,
      must: raw.must!.map((text, i) => ({ id: `m${i + 1}`, text })),
      mustNot: (raw.mustNot ?? []).map((text, i) => ({ id: `n${i + 1}`, text })),
      length: slot.length,
    };
    step({ stage: "plan", unit: contract.id, status: "done", output: contract.id, calls, started });
    return contract;
  }
  step({ stage: "plan", unit: "-", status: "failed", calls, started, note: errors?.join("; ") });
  throw new StopError("plan-invalid", `계약을 두 번 받았지만 검증에 실패했습니다: ${errors?.join("; ")}`);
}

// ────────────────────────────────────────── 집필

/** 기본 조립 뒤에 메시지를 붙인다. 한도 초과로 다시 조립해도 붙인 메시지가 따라간다 */
function extend(base: Assembled, tail: Assembled["messages"]): Assembled {
  return {
    ...base,
    messages: [...base.messages, ...tail],
    reassemble: base.reassemble ? (f) => extend(base.reassemble!(f), tail) : undefined,
  };
}

/**
 * 이어 쓰기 지시 (3부 5절). 짧아서 이어 쓸 때 같은 국면을 늘려 채우지 않게 다음 국면으로 민다.
 * 다만 장면 계약 밖으로 나가지 않는다. 시간을 건너뛰어 다음 장면을 쓰던 문제(2026-11-20 실사용) 때문이다
 */
const CONTINUE_TASK = `과업: continue
앞 내용에 바로 이어서 쓴다. 이어지는 본문만 낸다. 화자 표식 형식은 그대로 지킨다.
- 앞에서 이미 나온 질문, 대답, 반응, 버릇, 묘사를 다시 쓰지 않는다. 같은 상황을 되풀이해 분량을 채우지 않는다.
- 장면 계약의 '반드시 일어날 일' 중 아직 쓰지 않은 것이 있으면 그쪽으로 나아간다. '일어나면 안 되는 일'은 지킨다.
- 같은 장면 안에서 다음 국면으로 옮긴다. 새 정보가 나오거나, 인물의 태도가 바뀌거나, 같은 자리에서 잠시 뒤의 일로 넘어간다.
- 이 장면 밖으로 나가지 않는다. 시간을 건너뛰거나(다음 날, 며칠 뒤) 다른 장소로 옮겨 새 장면을 시작하지 않는다. 계약의 일이 이미 모두 일어났으면 새 사건을 더하지 말고, 그 일의 여파와 인물의 반응을 이 자리에서 맺는다.`;

async function write(
  ctx: Ctx, caller: Caller, contract: SceneContract, base: Assembled, opts: RunOptions,
  step: (s: Omit<StepRecord, "seq" | "ended">) => void,
): Promise<{ text: string; finish: "complete" | "incomplete" }> {
  const started = nowIso();
  const calls: string[] = [];
  const show = opts.stream ? createStreamStripper(opts.stream) : undefined;
  const r = await caller.call("write", "write", base, (d) => show?.push(d));
  calls.push(r.callId);
  let text = r.text.trim();
  let finish = r.finish;
  // 이어 쓰기: 잘렸거나 짧으면 (3부 5절). 길이는 표식을 뗀 글로 잰다
  for (let k = 0; k < ctx.work.config.limits.continueMax; k++) {
    const len = stripTags(text).text.replace(/\s/g, "").length;
    if (finish === "complete" && len >= contract.length.min) break;
    opts.log(`\n  [이어 쓰기] ${finish === "incomplete" ? "잘림" : `${len}자 < 최소 ${contract.length.min}자`}`);
    const asm = extend(base, [
      { role: "assistant", content: text },
      { role: "user", content: CONTINUE_TASK },
    ]);
    const c = await caller.call("write", "continue", asm, (d) => show?.push(d));
    calls.push(c.callId);
    text = `${text}${/\n$/.test(text) ? "" : "\n\n"}${c.text.trim()}`;
    finish = c.finish;
  }
  show?.end();
  opts.stream?.("\n");
  step({ stage: "draft", unit: contract.id, status: "done", calls, started });
  return { text, finish };
}

// ────────────────────────────────────────── 검사·검수·수리

const REVIEW_RULES = new Set(["fact.contradiction", "world.rule", "contract.mustnot", "voice.register", "voice.address", "voice.drift", "scene.continuity", "style.tell"]);
/** style.tell의 종류 (2026-11-16 사용자 결정, soft) */
const TELL_TYPES = new Set(["강조", "정보", "설명"]);

async function review(ctx: Ctx, caller: Caller, contract: SceneContract, facts: Fact[], ev: { work: string; stripped: Stripped }): Promise<{ findings: Finding[]; callId: string; ok: boolean; dropped: number }> {
  const asm = reviewMessages(ctx, contract, facts, ev.work);
  const r = await caller.call("review", "review", asm);
  const raw = parseJsonObject<{
    must?: { id?: string; status?: string; quote?: string }[];
    findings?: { rule?: string; quote?: string; basis?: string[]; message?: string; entity?: string; against?: string; type?: string }[];
  }>(r.text);
  const out: Finding[] = [];
  if (!raw) return { findings: out, callId: r.callId, ok: false, dropped: 0 };
  let dropped = 0;
  const factById = new Map(ctx.view.facts.map((f) => [f.id, f]));
  for (const f of raw.findings ?? []) {
    if (!f.rule || !REVIEW_RULES.has(f.rule) || !quoteInText(f.quote, ev.stripped.text)) { // 인용 검증 (3부 6.2절)
      dropped++;
      continue;
    }
    const basis = (f.basis ?? []).filter((b) => asm.refs[b]);
    const facts = basis.filter((b) => b.startsWith("f")).map((b) => asm.refs[b]!);
    const rules = basis.filter((b) => b.startsWith("w")).map((b) => asm.refs[b]!);
    const address = basis.filter((b) => b.startsWith("a")).map((b) => asm.refs[b]!);
    const contractIds = basis.filter((b) => /^[mn]\d/.test(b));
    // voice.drift는 출연 인물 이름이 근거다 (2부 7절)
    const entity = f.rule === "voice.drift" && f.entity ? buildNameMap([...ctx.view.entities.values()]).get(f.entity) : undefined;
    // 종류마다 필요한 근거 (7부 7.1절)
    const need: Record<string, boolean> = {
      "fact.contradiction": facts.length > 0, "world.rule": rules.length > 0,
      "contract.mustnot": contractIds.some((x) => x.startsWith("n")), "voice.register": address.length > 0, "voice.address": address.length > 0,
      "voice.drift": !!entity && contract.cast.includes(entity),
      // 장면 안 모순: 어긋나는 다른 문장도 초안에 있어야 한다 (2026-11-16 사용자 결정, hard)
      "scene.continuity": !!f.against?.trim() && f.against.trim() !== f.quote?.trim() && quoteInText(f.against, ev.stripped.text),
      // 강조·정보·설명 과다: 종류만 맞으면 된다 (인용은 위에서 확인했다)
      "style.tell": TELL_TYPES.has(f.type?.trim() ?? ""),
    };
    if (!need[f.rule]) {
      dropped++;
      continue;
    }
    // 등급은 코드가 정한다 (7부 7.2절)
    let severity: Finding["severity"] = "soft";
    if (f.rule === "world.rule" || f.rule === "contract.mustnot" || f.rule === "scene.continuity") severity = "hard";
    if (f.rule === "fact.contradiction" && facts.some((id) => {
      const x = factById.get(id);
      return x?.authority === "hard" && (x.category === "trait" || x.category === "event");
    })) severity = "hard";
    // scene.continuity는 수리 지시에 앞 문장이 보이도록 메시지에 붙인다
    const message = (f.message ?? f.rule) + (f.rule === "scene.continuity" ? ` (앞에서: "${f.against!.trim()}")` : "");
    const sub = f.rule === "style.tell" ? f.type!.trim() : undefined;
    out.push({ id: newId("fd"), source: "llm", rule: f.rule, sub, severity, quote: f.quote, basis: { facts, rules, address, contract: contractIds }, message, entity });
  }
  // must는 항목마다 판정. 명시적 missing만 미이행 (7부 7.3절)
  for (const m of raw.must ?? []) {
    if (m.status !== "missing" || !contract.must.some((x) => x.id === m.id)) continue;
    const text = contract.must.find((x) => x.id === m.id)!.text;
    out.push({ id: newId("fd"), source: "llm", rule: "contract.must", severity: "hard", basis: { contract: [m.id!] }, message: `반드시 일어날 일이 일어나지 않았다: ${text}` });
  }
  return { findings: out, callId: r.callId, ok: true, dropped };
}

function codeCheck(ctx: Ctx, contract: SceneContract, work: string, finish: "complete" | "incomplete"): { stripped: Stripped; findings: Finding[] } {
  const names = buildNameMap([...ctx.view.entities.values()]);
  const resolve = (n: string) => names.get(n);
  const stripped = stripTags(work, resolve);
  const last = [...ctx.path].reverse().find((n) => n.body);
  const findings = runChecks({
    text: stripped.text,
    speech: stripped.speech,
    leaks: stripped.leaks,
    contract,
    names,
    address: ctx.view.address,
    recent: last?.body ? [last.body] : [],
    banned: ctx.bible.banned,
    allowLatin: new Set([...ctx.view.entities.values()].flatMap((e) => [e.name, ...e.aliases]).filter((n) => /[A-Za-z]/.test(n))),
    finish,
    overrides: ctx.work.config.rules,
  });
  // 시간 도약 (soft): 계약이 시간 흐름을 정하지 않았는데 본문이 날짜를 건너뛴다
  if (contract.time?.relation !== "later" && ctx.work.config.rules["time.jump"] !== "off") {
    const m = stripped.text.match(TIME_JUMP);
    if (m) findings.push({ id: newId("fd"), source: "code", rule: "time.jump", severity: "soft", quote: m[0], message: `계약에 없는 시간 도약: '${m[0]}'` });
  }
  return { stripped, findings };
}

/** 시간 도약 표현 (10개 남짓) */
const TIME_JUMP = /(?:다음 날|이튿날|며칠 뒤|며칠 후|몇 주 뒤|몇 주 후|한 달 뒤|한 달 후|몇 달 뒤|이듬해|일주일 뒤|일주일 후)/;

function paragraphs(work: string): string[] {
  return work.split(/\n\s*\n/);
}

async function checkAndRepair(
  ctx: Ctx, caller: Caller, contract: SceneContract, base: Assembled,
  draft: { text: string; finish: "complete" | "incomplete" }, opts: RunOptions,
  step: (s: Omit<StepRecord, "seq" | "ended">) => void, output: (r: Record<string, unknown>) => string,
): Promise<{ first: Evaluated; final: Evaluated }> {
  const facts = base.facts ?? [];
  let repairCalls = ctx.work.config.limits.repairCalls;

  const full = async (work: string, finish: "complete" | "incomplete"): Promise<Evaluated> => {
    const started = nowIso();
    const c = codeCheck(ctx, contract, work, finish);
    step({ stage: "check", unit: contract.id, status: "done", output: output({ kind: "findings", findings: c.findings }), calls: [], started });
    const r = await review(ctx, caller, contract, facts, { work, stripped: c.stripped });
    if (!r.ok) opts.log("  검수 응답의 JSON을 읽지 못했습니다. 검수 없이 진행합니다");
    else if (r.dropped) opts.log(`  검수 지적 ${r.dropped}건을 인용·근거 검증에서 버렸습니다`);
    step({
      stage: "review", unit: contract.id, status: r.ok ? "done" : "failed", output: output({ kind: "findings", findings: r.findings }),
      calls: [r.callId], started, note: r.ok ? (r.dropped ? `버림 ${r.dropped}` : undefined) : "JSON을 읽지 못함",
    });
    return { work, stripped: c.stripped, findings: [...c.findings, ...r.findings] };
  };
  /** 코드 검사만 다시. LLM 검출은 인용이 아직 본문에 있으면 남는다 */
  const recheck = (prev: Evaluated, work: string): Evaluated => {
    const c = codeCheck(ctx, contract, work, "complete");
    const llm = prev.findings.filter((f) => f.source === "llm" && (!f.quote || quoteInText(f.quote, c.stripped.text)));
    return { work, stripped: c.stripped, findings: [...c.findings, ...llm] };
  };
  const report = (label: string, ev: Evaluated) => {
    const hard = ev.findings.filter((f) => f.severity === "hard");
    const soft = ev.findings.length - hard.length;
    opts.log(`[${label}] hard ${hard.length}, soft ${soft}`);
    for (const f of hard) opts.log(`  ! ${f.rule}${f.sub ? `/${f.sub}` : ""}: ${f.message}${f.quote ? ` — "${f.quote.slice(0, 40)}"` : ""}`);
    const softRules = new Map<string, number>();
    for (const f of ev.findings.filter((x) => x.severity === "soft")) softRules.set(f.rule, (softRules.get(f.rule) ?? 0) + 1);
    if (softRules.size) opts.log(`  soft: ${[...softRules].map(([r, n]) => `${r} ${n}`).join(", ")}`);
  };
  const hardOf = (ev: Evaluated) => ev.findings.filter((f) => f.severity === "hard");

  /** 1단 결정적 치환, 2단 문단 재작성 */
  const ladder12 = async (ev: Evaluated, tried: Set<string>): Promise<Evaluated> => {
    // 1단
    let work = ev.work;
    let applied = 0;
    for (const f of hardOf(ev)) {
      if (!f.fix || !f.quote || tried.has(`1|${f.rule}|${f.quote}`)) continue;
      tried.add(`1|${f.rule}|${f.quote}`);
      if (work.includes(f.quote)) {
        work = work.replace(f.quote, f.fix.replace);
        applied++;
      }
    }
    if (applied) {
      ev = recheck(ev, work);
      opts.log(`  [수리 1단] 치환 ${applied}건`);
    }
    // 2단: 위치가 있는 hard 검출을 문단 단위로 묶는다
    const targets = hardOf(ev).filter((f) => f.quote && !tried.has(`2|${f.rule}|${f.quote}`));
    if (!targets.length) return ev;
    const paras = paragraphs(ev.work);
    const byPara = new Map<number, Finding[]>();
    for (const f of targets) {
      tried.add(`2|${f.rule}|${f.quote}`);
      const idx = paras.findIndex((p) => quoteInText(f.quote, stripTags(p).text) || p.includes(f.quote!));
      if (idx < 0) continue;
      if (!byPara.has(idx)) byPara.set(idx, []);
      byPara.get(idx)!.push(f);
    }
    for (const [idx, fs] of byPara) {
      if (repairCalls <= 0) break;
      repairCalls--;
      const asm = extend(base, [
        { role: "assistant", content: ev.work },
        { role: "user", content: rewriteTask(paras[idx]!, fs.map((f) => `${f.message}${f.quote ? ` ("${f.quote}")` : ""}`), { prev: paras[idx - 1], next: paras[idx + 1] }) },
      ]);
      const r = await caller.call("write", "rewrite", asm);
      const fixed = r.text.trim();
      if (fixed) paras[idx] = fixed;
      opts.log(`  [수리 2단] 문단 ${idx + 1} 재작성 (${fs.map((f) => f.rule).join(", ")})`);
    }
    return recheck(ev, paras.join("\n\n"));
  };

  let ev = await full(draft.text, draft.finish);
  const first = ev;
  report("검사", ev);
  const tried = new Set<string>();
  ev = await ladder12(ev, tried);

  // 3단 전체 재생성: 문체가 아닌 hard가 남았을 때 한 번 (문체 규칙은 2단까지, 7부 6절)
  const blocking = hardOf(ev).filter((f) => !isStyleRule(f.rule));
  if (blocking.length && repairCalls > 0) {
    repairCalls--;
    opts.log(`  [수리 3단] 전체 재생성 (${blocking.map((f) => f.rule).join(", ")})`);
    const regen = writeMessages(ctx, contract, { avoid: blocking.map((f) => f.message) });
    const r = await caller.call("write", "regenerate", regen);
    let ev2 = await full(r.text.trim(), r.finish);
    ev2 = await ladder12(ev2, new Set());
    // 줄지 않으면 hard가 적은 쪽 (3부 7.1절 규칙 2)
    if (hardOf(ev2).length <= hardOf(ev).length) ev = ev2;
    else opts.log("  재생성본이 더 나빠 이전 것을 씁니다");
  }
  report("최종", ev);
  step({ stage: "repair", unit: contract.id, status: "done", output: output({ kind: "draft", draft: ev.work }), calls: [], started: nowIso() });
  return { first, final: ev };
}

// ────────────────────────────────────────── 수용 뒤

function countNote(node: Id, run: string, findings: Finding[], chars: number): CountNote {
  const counts: Record<string, number> = {};
  const terms: Record<string, string[]> = {};
  for (const f of findings) {
    // 검수의 style.tell은 종류마다 장면당 1건으로 센다 (문단 구성과 같은 문턱)
    if (f.source === "llm" && f.rule === "style.tell") {
      counts[`${f.rule}/${f.sub ?? ""}`] = 1;
      continue;
    }
    if (f.source !== "code" || !STYLE_NOTE_RULES.has(f.rule)) continue;
    const key = f.rule.startsWith("style.banned") ? f.rule : `${f.rule}/${f.sub ?? ""}`;
    counts[key] = (counts[key] ?? 0) + 1;
    if (f.rule.startsWith("style.banned") && f.quote) (terms[key] ??= []).push(f.quote);
  }
  return { kind: "counts", node, run, chars, counts, terms };
}

/** 경로에서 추출이나 요약이 빠진 노드를 채운다 (6부 2.3절) */
async function catchUp(work: Work, bible: Bible, caller: Caller, run: RunRecord, opts: RunOptions, step: (s: Omit<StepRecord, "seq" | "ended">) => void) {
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

async function updateAfterAccept(work: Work, bible: Bible, caller: Caller, run: RunRecord, node: Node, contract: SceneContract, opts: RunOptions, step: (s: Omit<StepRecord, "seq" | "ended">) => void) {
  opts.log("[상태 갱신] 추출과 요약");
  // 3부 8.2절: 둘은 서로 기다리지 않고 동시에 돈다
  await Promise.all([
    extractNode(work, bible, caller, run, node, contract.introduces, opts, step, { contract }),
    summarizeNode(work, bible, caller, run, node, step),
  ]);
}

async function summarizeNode(work: Work, bible: Bible, caller: Caller, run: RunRecord, node: Node, step: (s: Omit<StepRecord, "seq" | "ended">) => void) {
  const started = nowIso();
  const view = computeState(work, bible, work.path(node.id));
  const ctx: Ctx = { work, bible, view, path: work.path(node.id), summaries: [] };
  const cast = [...view.entities.values()].filter((e) => [e.name, ...e.aliases].some((n) => node.body!.includes(n))).map((e) => e.name);
  const r = await caller.call("summarize", "summarize", summarizeMessages(ctx, node.body!, cast));
  work.addSummary({ id: newId("sum"), level: "scene", node: node.id, chapter: node.chapter, text: r.text.trim(), run: run.id, created: nowIso(), inputs: hash(node.body!) });
  step({ stage: "summarize", unit: node.id, status: "done", calls: [r.callId], started });
}

