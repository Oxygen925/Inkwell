// 모듈을 끼우는 자리. 코어는 모듈을 직접 부르지 않는다. 모듈이 여기에 자기 일을 등록하고, 루프와 조립기는 등록된 것만 부른다.
// 무엇을 끼울지는 src/harness.ts가 정한다. 루프와 모듈이 함께 쓰는 형(실행 옵션, 단계 기록, 게이트 대기)도 여기 둔다.

import { type BlockProvider, type Ctx, defineRecipe, provideBlock } from "../assemble/assemble.ts";
import type { Bible } from "../bible.ts";
import type { Caller } from "../llm.ts";
import { type MockResponder, mockResponders } from "../mock.ts";
import type { Stripped } from "../speech.ts";
import type { Work } from "../store.ts";
import type { Finding, GateKind, Id, Node, NodeId, RoleModel, RunRecord, SceneContract, StepRecord, TraceEvent } from "../types.ts";
import { provideState, type StateApi, type StateView } from "./state.ts";

/** 끼우는 모듈 하나. 맡는 일만 채운다 */
export interface HarnessModule {
  id: string;
  /** 서사 상태 계산 (한 모듈만) */
  state?: StateApi;
  /** 이 모듈이 주인인 과업의 블록 순서 (과업 이름 → 블록 id들) */
  recipes?: Record<string, string[]>;
  /** 조립에 끼우는 블록. 과업의 표에 있는 자리에만 끼울 수 있다 */
  blocks?: { recipe: string; id: string; provide: BlockProvider }[];
  /** 루프의 단계에 거는 일. 같은 단계에 여러 모듈이 걸면 끼운 순서로 돈다 */
  hooks?: LoopHooks;
  /** 장면 계약을 만드는 기획자 (한 모듈만) */
  planner?: Planner;
  /** 코어의 코드 검사 뒤에 더 도는 검사 */
  checks?: ExtraCheck[];
  /** mock 백엔드의 응답 (이 모듈의 과업만) */
  mock?: MockResponder;
}

/** 모듈이 더하는 코드 검사. 표식을 뗀 본문과 계약을 받아 검출을 낸다. 등급도 모듈이 정한다 */
export type ExtraCheck = (input: { ctx: Ctx; contract: SceneContract; stripped: Stripped }) => Finding[];

/** 루프가 단계에 건네는 것 */
export interface LoopCtx {
  work: Work;
  /** 지금 장면에서 쓰는 bible */
  bible: Bible;
  caller: Caller;
  run: RunRecord;
  /** 실행 옵션. log에 적은 줄은 실행 기록에도 남는다 */
  opts: RunOptions;
  step: Step;
  /**
   * 챕터를 처음 마무리한다. 모듈의 chapterClosed를 끼운 순서로 부른 뒤 문체 판정을 한다(이미 판정한 챕터는 건너뛴다).
   * 루프가 챕터를 닫는 장면을 수용했을 때 부르고, 따라잡기에서 마무리가 빠진 챕터를 찾은 모듈도 부른다
   */
  closeChapter(node: Node, bible: () => Bible): Promise<void>;
}

export interface LoopHooks {
  /** 장면 경계마다: 경로에서 빠진 것(추출, 요약 등)을 채운다 */
  catchUp?(lc: LoopCtx): Promise<void>;
  /** 장면을 수용해 노드를 적은 직후. findings는 수리까지 끝난 최종 검출이다 */
  accepted?(lc: LoopCtx, a: { node: Node; contract: SceneContract; view: StateView; findings: Finding[] }): void;
  /** 수용 뒤의 상태 갱신 */
  afterAccept?(lc: LoopCtx, a: { node: Node; contract: SceneContract }): Promise<void>;
  /** 챕터를 처음 마무리한다 (closeChapter가 부른다). bible은 쓸 때 한 번 부른다 */
  chapterClosed?(lc: LoopCtx, node: Node, bible: () => Bible): Promise<void>;
  /** 장면 하나의 일이 모두 끝났다 */
  sceneDone?(lc: LoopCtx): void;
}

/** 검수가 시나리오의 오류를 지목해 계약을 다시 만들 때 기획자가 받는 것. 같은 자리(챕터, 순번)의 계약을 고쳐서 낸다 */
export interface PlanRevision {
  /** 오류가 지목된 계약 */
  contract: SceneContract;
  /** 지목된 문제. 단계 번호와 설명 */
  problems: string[];
}

export interface Planner {
  /** 쓸 계약이 없을 때 다음 장면의 계약을 만든다. 작가의 승인을 기다려야 하면 Waiting을 던진다 */
  plan(lc: LoopCtx, p: { ctx: Ctx; path: Node[]; rewriteOf?: Node; direction?: string; revise?: PlanRevision }): Promise<SceneContract>;
}

const installed = new Map<string, HarnessModule>();

/** 모듈을 끼운다. 같은 모듈을 다시 끼우면 아무 일도 하지 않는다 */
export function install(m: HarnessModule): void {
  const prev = installed.get(m.id);
  if (prev === m) return;
  if (prev) throw new Error(`같은 이름의 모듈이 이미 끼워져 있습니다: ${m.id}`);
  const other = m.planner ? [...installed.values()].find((x) => x.planner) : undefined;
  if (other) throw new Error(`기획자는 한 모듈만 맡을 수 있습니다 (${other.id}가 이미 맡았습니다)`);
  if (m.state) provideState(m.state, m.id);
  for (const [recipe, order] of Object.entries(m.recipes ?? {})) defineRecipe(recipe, order);
  for (const b of m.blocks ?? []) provideBlock(b.recipe, b.id, b.provide, m.id);
  if (m.mock) mockResponders.push(m.mock);
  installed.set(m.id, m);
}

/** 끼운 모듈 (끼운 순서) */
export const modules = (): HarnessModule[] => [...installed.values()];

export function planner(): Planner {
  const p = modules().find((m) => m.planner)?.planner;
  if (!p) throw new Error("기획을 맡은 모듈이 끼워져 있지 않습니다. src/harness.ts를 먼저 불러야 합니다");
  return p;
}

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

/** 단계 하나를 실행 기록(steps.jsonl)에 적는다 */
export type Step = (s: Omit<StepRecord, "seq" | "ended">) => void;

/** 게이트에서 작가의 결정을 기다린다. 루프가 받아 실행을 waiting으로 둔다 */
export class Waiting extends Error {
  constructor(readonly gate: GateKind, readonly target?: Id) {
    super(gate);
  }
}
