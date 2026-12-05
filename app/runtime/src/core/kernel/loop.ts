// 소설 루프 (3부). 기획 → 집필 → 코드 검사 → LLM 검수 → 수리 → 수용 → 상태 갱신.
// 실행은 장면 경계에서만 멈추고 다시 시작한다. 게이트에서 기다리면 status가 waiting이 된다.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { type Assembled, type Ctx, extend, nameOf } from "../assemble/assemble.ts";
import { writeMessages } from "../assemble/recipes.ts";
import type { Bible } from "../bible.ts";
import { Caller, StopError } from "../llm.ts";
import { pruneRuns } from "../retention.ts";
import { createStreamStripper } from "../speech.ts";
import type { Work } from "../store.ts";
import { checkAndRepair, countNote, styleJudge } from "../style/engine.ts";
import { polishDraft } from "../style/polish.ts";
import { REPLAN_MAX_DEFAULT } from "../style/rules-prose.ts";
import { importManuscript } from "../tree.ts";
import type { GateKind, Node, NodeId, PolishRole, Role, RoleModel, RunRecord, SceneContract, StepRecord, TraceEvent } from "../types.ts";
import { appendJsonl, newId, nowIso, writeJsonAtomic } from "../util.ts";
import { type LoopCtx, modules, planner, type RunOptions, type Step, Waiting } from "./module.ts";
import { computeState, type StateView } from "./state.ts";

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
  ) as Record<Role, RoleModel> & Partial<Record<PolishRole, RoleModel>>;
  if (!models.polish) models.polish = models.write;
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
  // 모듈의 단계에 건네는 것. bible은 장면마다 다시 읽으므로 부를 때의 것을 준다
  const lc = (): LoopCtx => ({ work, bible: bible!, caller, run, opts: o, step, closeChapter });
  const closeChapter: LoopCtx["closeChapter"] = async (node, b) => {
    for (const m of modules()) await m.hooks?.chapterClosed?.(lc(), node, b);
    // 문체 판정은 코어의 교정 엔진이 한다. 챕터마다 한 번
    if (!work.judgeNotes().some((j) => j.node === (node.sameAs ?? node.id))) await styleJudge(work, b(), caller, run, node, o, step);
  };
  const catchUp = async () => {
    for (const m of modules()) await m.hooks?.catchUp?.(lc());
  };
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
    await catchUp();

    while (run.remaining > 0) {
      check();
      bible = work.bible();
      for (const w of work.warnings.splice(0)) log(`  경고: ${w}`);
      importEdits(work, log, emit);
      await catchUp();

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
        // 기획자(플롯 모듈)가 자리를 정하고 계약을 만든다
        contract = await planner().plan(lc(), { ctx, path, rewriteOf, direction: opts.direction });
        contract.after = after;
        contract.rewriteOf = rewriteOf?.id;
        work.addContract(contract);
        logContract(view, contract, log);
        if (work.config.gates.contract) throw new Waiting("contract", contract.id);
      }

      // ── 집필 → 검사·검수·수리
      // 검수가 시나리오 단계의 오류를 지목하면(scenario.flaw) 본문을 수리하지 않고 기획으로 돌아가 시나리오를 고쳐 쓴 뒤 다시 집필한다.
      // 장면당 replanMax번까지. 다 쓰면 다른 hard처럼 수리해 보고 남으면 표시하고 수용한다 (2026-11-24 사용자 결정)
      const replanMax = contract.scenario?.length ? (work.config.limits.replanMax ?? REPLAN_MAX_DEFAULT) : 0;
      // 멈췄다 이어 가는 실행이 고친 계약에서 시작하면, 이미 돌아간 횟수를 계약의 revises 사슬에서 센다
      let replansDone = 0;
      const allContracts = work.contracts();
      for (let cur: SceneContract | undefined = contract; cur?.revises; cur = allContracts.find((x) => x.id === cur!.revises)) replansDone++;
      let result: Awaited<ReturnType<typeof checkAndRepair>>;
      let lastFacts: import("../types.ts").Fact[] = [];
      for (let replans = replansDone; ; replans++) {
        check();
        log(replans ? `\n[집필] 고친 시나리오로 다시 씁니다` : `\n[집필]`);
        emit({ type: "draft.reset", run: run.id, label: "집필" });
        const base = writeMessages(ctx, contract);
        lastFacts = base.facts ?? [];
        const draft = await write(ctx, caller, contract, base, o, step);
        result = await checkAndRepair(ctx, caller, contract, base, draft, o, step, output, { replan: replans < replanMax });
        if (!result.replan) break;
        const problems = result.replan.map((f) => `[${(f.basis?.contract ?? []).filter((x) => x.startsWith("s")).join(", ")}] ${f.message}${f.quote ? ` ("${f.quote}")` : ""}`);
        log(`\n[시나리오로 돌아감 ${replans + 1}/${replanMax}] 검수가 시나리오의 오류를 지목했습니다`);
        for (const p of problems) log(`  ! ${p}`);
        const revised: SceneContract = await planner().plan(lc(), { ctx, path, rewriteOf, direction: opts.direction, revise: { contract, problems } });
        revised.after = after;
        revised.rewriteOf = contract.rewriteOf;
        revised.revises = contract.id;
        work.addContract(revised);
        // 고친 시나리오는 다시 묻지 않고 쓴다 (사용자 결정). 계약 게이트가 켜져 있으면, 멈췄다 이어 갈 때 다시 기다리지 않게 승인으로 적어 둔다
        if (work.config.gates.contract) work.addApproval({ kind: "contract", target: revised.id, decision: "approve", at: nowIso() });
        logContract(view, revised, log);
        contract = revised;
      }

      // ── 문체 윤문 (선택)
      let final = result.final;
      if (work.config.style.polish) {
        check();
        const p = await polishDraft(ctx, caller, contract, final, o, step, lastFacts);
        final = p.ev;
      }

      // ── 수용
      check();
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
      for (const m of modules()) m.hooks?.accepted?.(lc(), { node, contract, view, findings: final.findings });
      if (result.first.findings.some((f) => f.rule === "form.refusal" && f.severity === "hard")) work.addFeedback({ kind: "refusal", via: "run", node: node.id });
      run.scenes.push(node.id);
      run.remaining--;
      saveRun();
      step({ stage: "accept", unit: contract.id, status: "done", output: node.id, calls: [], started: nowIso() });
      emit({ type: "node.accepted", run: run.id, node: node.id, flagged: hard.length });
      log(`\n[수용] ${node.id} (${final.stripped.text.replace(/\s/g, "").length}자)${hard.length ? ` · 남은 hard ${hard.length}건 표시` : ""}`);

      // ── 상태 갱신
      bible = work.bible();
      for (const m of modules()) await m.hooks?.afterAccept?.(lc(), { node, contract });
      if (contract.closesChapter) await closeChapter(node, () => bible!);
      for (const m of modules()) m.hooks?.sceneDone?.(lc());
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

function logContract(view: StateView, contract: SceneContract, log: (l: string) => void) {
  log(`  요지: ${contract.gist}`);
  log(`  출연: ${contract.cast.map((c) => nameOf(view, c)).join(", ")} / 시점: ${nameOf(view, contract.pov)}${contract.closesChapter ? " / 챕터를 닫음" : ""}`);
  if (contract.mentions?.length) log(`  언급: ${contract.mentions.map((c) => nameOf(view, c)).join(", ")}`);
  if (contract.time) log(`  시간: ${contract.time.relation}${contract.time.label ? ` (${contract.time.label})` : ""}`);
  if (contract.threads?.move.length) log(`  줄기: ${contract.threads.move.map((id) => view.threads.get(id)?.description ?? id).join(" / ")}`);
  for (const c of contract.covers ?? []) log(`  아웃라인 항목: ${c}`);
  for (const m of contract.must) log(`  반드시 [${m.id}] ${m.text}`);
  for (const m of contract.mustNot) log(`  금지   [${m.id}] ${m.text}`);
  for (const s of contract.scenario ?? []) log(`  시나리오 [${s.id}] ${s.text}`);
}

/** 현재 위치 뒤에 쓸, 승인되었고 아직 쓰이지 않은 계약 */
function pendingContract(work: Work, after: NodeId | undefined, rewriteOf?: NodeId): SceneContract | undefined {
  const used = new Set(work.rawNodes().map((n) => n.contract).filter(Boolean));
  const all = work.contracts();
  // 시나리오를 고쳐 쓰면서 버린 계약(다른 계약이 revises로 가리키는 것)은 다시 쓰지 않는다
  const superseded = new Set(all.map((x) => x.revises).filter(Boolean));
  const c = all.filter((x) => x.after === after && x.rewriteOf === rewriteOf && !used.has(x.id) && !superseded.has(x.id)).pop();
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

// ────────────────────────────────────────── 집필

/**
 * 이어 쓰기 지시 (3부 5절). 응답이 길이 한도에서 잘렸을 때만 쓴다. 최소 길이를 채우려는 이어 쓰기는 없앴다 (2026-11-24 사용자 결정).
 * 장면 계약 밖으로 나가지 않는다. 시간을 건너뛰어 다음 장면을 쓰던 문제(2026-11-20 실사용) 때문이다
 */
const CONTINUE_TASK = `과업: continue
앞 내용은 장면을 다 쓰기 전에 끊겼다. 끊긴 자리에 바로 이어서 장면의 나머지를 쓴다. 이어지는 본문만 낸다. 화자 표식 형식은 그대로 지킨다.
- 앞에서 이미 나온 질문, 대답, 반응, 버릇, 묘사를 다시 쓰지 않는다.
- 장면 계약의 시나리오에서 아직 쓰지 않은 단계를 순서대로 쓰고, 마지막 단계에서 장면을 맺는다. 시나리오가 없으면 '반드시 일어날 일' 중 아직 쓰지 않은 것으로 나아간다. '일어나면 안 되는 일'은 지킨다.
- 이 장면 밖으로 나가지 않는다. 시간을 건너뛰거나(다음 날, 며칠 뒤) 다른 장소로 옮겨 새 장면을 시작하지 않는다. 계약의 일이 이미 모두 일어났으면 새 사건을 더하지 말고, 그 일의 여파와 인물의 반응을 이 자리에서 맺는다.`;

export async function write(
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
  // 이어 쓰기: 응답이 잘렸을 때만 (3부 5절). 짧다고 이어 쓰지 않는다. 장면의 분량은 시나리오가 정한다 (2026-11-24 사용자 결정)
  for (let k = 0; k < ctx.work.config.limits.continueMax; k++) {
    if (finish === "complete") break;
    opts.log(`\n  [이어 쓰기] 잘림`);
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
