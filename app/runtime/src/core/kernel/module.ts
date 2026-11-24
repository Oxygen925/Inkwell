// 루프와 모듈이 함께 쓰는 형. 실행 옵션, 단계 기록, 게이트 대기.

import type { GateKind, Id, NodeId, RoleModel, RunRecord, StepRecord, TraceEvent } from "../types.ts";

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
