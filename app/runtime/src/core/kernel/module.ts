// 모듈을 끼우는 자리. 코어는 모듈을 직접 부르지 않는다. 모듈이 여기에 자기 일을 등록하고, 루프와 조립기는 등록된 것만 부른다.
// 무엇을 끼울지는 src/harness.ts가 정한다. 루프와 모듈이 함께 쓰는 형(실행 옵션, 단계 기록, 게이트 대기)도 여기 둔다.

import { type BlockProvider, defineRecipe, provideBlock } from "../assemble/assemble.ts";
import type { GateKind, Id, NodeId, RoleModel, RunRecord, StepRecord, TraceEvent } from "../types.ts";
import { provideState, type StateApi } from "./state.ts";

/** 끼우는 모듈 하나. 맡는 일만 채운다 */
export interface HarnessModule {
  id: string;
  /** 서사 상태 계산 (한 모듈만) */
  state?: StateApi;
  /** 이 모듈이 주인인 과업의 블록 순서 (과업 이름 → 블록 id들) */
  recipes?: Record<string, string[]>;
  /** 조립에 끼우는 블록. 과업의 표에 있는 자리에만 끼울 수 있다 */
  blocks?: { recipe: string; id: string; provide: BlockProvider }[];
}

const installed = new Map<string, HarnessModule>();

/** 모듈을 끼운다. 같은 모듈을 다시 끼우면 아무 일도 하지 않는다 */
export function install(m: HarnessModule): void {
  const prev = installed.get(m.id);
  if (prev === m) return;
  if (prev) throw new Error(`같은 이름의 모듈이 이미 끼워져 있습니다: ${m.id}`);
  if (m.state) provideState(m.state, m.id);
  for (const [recipe, order] of Object.entries(m.recipes ?? {})) defineRecipe(recipe, order);
  for (const b of m.blocks ?? []) provideBlock(b.recipe, b.id, b.provide, m.id);
  installed.set(m.id, m);
}

/** 끼운 모듈 (끼운 순서) */
export const modules = (): HarnessModule[] => [...installed.values()];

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
