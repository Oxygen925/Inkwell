// 서사 상태를 내주는 인터페이스. 상태의 모양(StateView)과 조회 함수의 틀만 코어가 정하고,
// 계산은 그 일을 맡은 모듈(장기 기억)이 provideState로 끼운다. 코어와 다른 모듈은 여기의 함수로만 상태를 읽는다.

import type { Bible } from "../bible.ts";
import type { Work } from "../store.ts";
import type {
  AddressRule, Decision, Disclosure, Entity, Fact, Id, Node, NodeId, Op, PlotThread, Presence, StateDelta, StoryMoment,
} from "../types.ts";

export interface StateView {
  entities: Map<Id, Entity>;
  /** 현행 world 사실 (닫힌 것, 진술은 빠진다) */
  facts: Fact[];
  /** 현행 인물 진술 (standing claim) */
  claims: Fact[];
  /** 닫혔거나 거짓으로 밝혀진 사실 (이력) */
  closed: Fact[];
  presences: Map<NodeId, Presence>;
  address: AddressRule[];
  /** 결정을 기다리는 검토 연산 */
  queue: (Op & { node: NodeId })[];
  /** 경로에서 추출이 끝난 노드 */
  extracted: Set<NodeId>;
  threads: Map<Id, PlotThread>;
  /** 이야기 시점들. 배열 순서가 이야기 안의 순서다 */
  moments: StoryMoment[];
  /** 노드 → 이야기 시점 */
  placement: Map<NodeId, Id>;
  disclosures: Disclosure[];
  /** 결정으로 고친 값 */
  patched: Map<Id, Decision["patch"]>;
}

/** 엑스트라: 작가가 bible에 쓰지 않은, 본문에서 추출로 생긴 인물 (2026-11-25 사용자 결정). 장소와 사물은 해당하지 않는다 */
export const isExtra = (e: Entity): boolean => e.origin === "extracted" && e.kind === "person";

/** 엑스트라 명부의 한 줄 */
export interface ExtraEntry {
  entity: Entity;
  /** 경로에서 이 인물이 나온 장면 수. 대화에서 언급만 된 인물은 0이다 */
  count: number;
  /** 처음과 마지막으로 나온 장면. scene은 경로에서 몇 번째 장면인지(1부터) */
  first?: { node: NodeId; scene: number };
  last?: { node: NodeId; scene: number };
}

/** 상태 계산을 맡은 모듈이 채우는 틀 */
export interface StateApi {
  /** bible을 기준 상태로 두고 경로의 변경분을 차례로 적용한다 */
  compute(work: Work, bible: Bible, path: Node[]): StateView;
  /** 노드의 추출 변경분. 다시 붙은 노드면 원래 노드를 따라간다 */
  resolveDelta(latest: Map<NodeId, StateDelta>, node: NodeId): { delta?: StateDelta; carried: boolean };
  /** 시점 인물이 그 사실을 아는가 */
  knows(view: StateView, f: Fact, pov: Id | undefined): boolean;
  /** 시점 인물이 아는 사실만 */
  knownTo(view: StateView, facts: Fact[], pov: Id | undefined): Fact[];
  /** 줄기 번호(t1, t2…)와 줄기 */
  threadRefs(view: StateView): { ref: string; thread: PlotThread }[];
  /** 줄기가 마지막으로 움직인 뒤 수용된 장면 수 */
  threadIdle(path: Node[], t: PlotThread): number;
  openThreads(view: StateView): PlotThread[];
  /** 경로 끝의 이야기 시점과 회상 여부 */
  clockOf(view: StateView, path: Node[]): { moment: StoryMoment; flashback: boolean; last?: NodeId };
  /** 엑스트라 명부. 따로 적어 두지 않고 엔티티와 경로의 출연 기록에서 만든다. 최근에 나온 순이고, 나온 적 없는 인물은 뒤에 둔다 */
  extras(view: StateView, path: Node[]): ExtraEntry[];
}

let api: StateApi | undefined;

/** 상태 계산을 맡은 모듈이 부른다. 하나만 끼울 수 있다 */
export function provideState(next: StateApi, by: string): void {
  if (api && api !== next) throw new Error(`상태 계산은 한 모듈만 맡을 수 있습니다 (${by}가 두 번째로 끼우려 했습니다)`);
  api = next;
}

function state(): StateApi {
  if (!api) throw new Error("상태 계산을 맡은 모듈이 끼워져 있지 않습니다. src/harness.ts를 먼저 불러야 합니다");
  return api;
}

export const computeState: StateApi["compute"] = (work, bible, path) => state().compute(work, bible, path);
export const resolveDelta: StateApi["resolveDelta"] = (latest, node) => state().resolveDelta(latest, node);
export const knows: StateApi["knows"] = (view, f, pov) => state().knows(view, f, pov);
export const knownTo: StateApi["knownTo"] = (view, facts, pov) => state().knownTo(view, facts, pov);
export const threadRefs: StateApi["threadRefs"] = (view) => state().threadRefs(view);
export const threadIdle: StateApi["threadIdle"] = (path, t) => state().threadIdle(path, t);
export const openThreads: StateApi["openThreads"] = (view) => state().openThreads(view);
export const clockOf: StateApi["clockOf"] = (view, path) => state().clockOf(view, path);
export const extrasOf: StateApi["extras"] = (view, path) => state().extras(view, path);
