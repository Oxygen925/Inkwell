// 프로토타입의 공통 타입. 설계 문서(1~7부)의 타입을 줄인 것이다.
// 줄인 부분은 README의 "설계와 다른 점"에 적는다.

export type Id = string;
export type NodeId = string;

export type EntityKind = "person" | "place" | "object" | "faction";
export type Category = "trait" | "state" | "relation" | "event";

export interface Entity {
  id: Id;
  kind: EntityKind;
  name: string;
  aliases: string[];
  major?: boolean;
  origin: "author" | "extracted";
  /** 추출로 생긴 인물이 누구인지 한 줄 (겉으로 드러난 자리). 엑스트라 명부에 싣는다. 2026-11-25 전의 엔티티에는 없다 */
  role?: string;
}

export interface Fact {
  id: Id;
  subject: Id;
  attr: string;
  value: string;
  category: Category;
  object?: Id;
  origin: "author" | "extracted" | "approved";
  /** 작가·승인 사실은 hard, 추출 사실은 soft (1부) */
  authority: "hard" | "soft";
  /** 아는 사람. 없으면 모두 안다 (6부 5.1절) */
  audience?: Id[];
  always?: boolean;
  validFrom: NodeId;
  /** 닫힌 노드. 있으면 현행이 아니다 (이력으로 남는다) */
  validTo?: NodeId;
  evidence?: { node: NodeId; quote: string };
  basis?: { file: string; line: number };
  /** 근거의 출처 (1부 5.2절). 없으면 narration */
  source?: "narration" | "speech" | "document" | "thought";
  /** 말·글·생각의 주인 */
  speaker?: Id;
  certainty?: "stated" | "uncertain";
  /** world: 이야기 속 사실, claim: 인물의 진술, refuted: 거짓으로 밝혀진 진술. 없으면 world */
  standing?: "world" | "claim" | "refuted";
  /** 사건 사실이 일어난 이야기 시점 */
  occurredAt?: Id;
}

/** 열린 이야기 줄기 (1부 3.5절) */
export interface PlotThread {
  id: Id;
  description: string;
  status: "open" | "advanced" | "resolved" | "dropped";
  origin: "author" | "extracted";
  openedAt: NodeId;
  lastTouched: NodeId;
  history: { node: NodeId; status: PlotThread["status"]; quote?: string }[];
}

/** 이야기 안의 시점. seq는 읽을 때 순서로 매긴다 (1부 3.6절) */
export interface StoryMoment {
  id: Id;
  label: string;
}

/** 시점 인물에게 비밀이 알려진 기록 */
export interface Disclosure {
  fact: Id;
  to: Id[];
  node: NodeId;
}

/** bible의 설명 문단. 사실이 아니다 (6부 5.4절) */
export interface Note {
  id: Id;
  entity: Id;
  text: string;
  audience?: Id[];
}

export interface AddressRule {
  id: Id;
  speaker: Id;
  listener: Id;
  terms: string[];
  register?: "존댓말" | "반말" | "혼용";
}

export interface WorldRule {
  id: Id;
  text: string;
}

export interface Presence {
  node: NodeId;
  cast: Id[];
  location?: Id;
}

/** 검토로 보내는 이유 (1부 5.5절). unresolved는 예전 기록 호환용 */
export type ReviewReason =
  | "conflict" | "uncertain" | "attributed" | "near-uncertain" | "ambiguous-entity" | "new-entity" | "trait-change"
  | "disclosure" | "refutation" | "unresolved-replace" | "time-placement" | "orphan" | "unresolved";

export type OpBody =
  | { op: "entity.add"; entity: Entity }
  | { op: "fact.assert"; fact: Fact; replaces?: Id }
  /** 사실을 닫는다. 지우지 않고 validTo를 적는다 */
  | { op: "fact.close"; id: Id; at?: NodeId; quote?: string }
  | { op: "fact.standing"; id: Id; standing: "world" | "refuted"; quote?: string }
  | { op: "presence"; presence: Presence }
  | { op: "thread.open"; thread: { id: Id; description: string }; quote?: string }
  | { op: "thread.update"; id: Id; status: PlotThread["status"]; quote?: string }
  /** 노드를 이야기 시점에 놓는다. moment가 새것이면 insert로 자리를 정한다 */
  | { op: "clock"; node: NodeId; moment: StoryMoment; relation: TimeRelation; insert?: { after?: Id; before?: Id } }
  | { op: "address.set"; rule: AddressRule; quote?: string }
  | { op: "disclose"; disclosure: Disclosure; quote?: string };

export type TimeRelation = "same" | "later" | "earlier" | "unknown";

export type Op = OpBody & {
  opId: Id;
  route: "auto" | "review";
  reason?: ReviewReason;
  note?: string;
  /** 이 연산이 기대는 엔티티 (주체, 대상). 없으면 고아 (1부 4.3절) */
  needs?: Id[];
};

export interface StateDelta {
  node: NodeId;
  run: string;
  ops: Op[];
  /**
   * 중간 편집 뒤 다시 붙은 노드 (1부 4.3절). {from}이면 ops 없이 원래 노드의 변경분을 읽을 때 가져오고 노드 id를 바꿔 읽는다.
   * 문자열은 예전 기록(편집할 때 id를 바꿔 적은 것)이다
   */
  carried?: NodeId | { from: NodeId };
  /** manual: 작가가 상태 탭에서 낸 연산. 추출 변경분과 따로 쌓인다 */
  kind?: "extract" | "manual";
}

export interface Decision {
  opId: Id;
  decision: "approve" | "reject" | "edit";
  /** edit: 값을 고쳐 승인한다 */
  patch?: { value?: string; attr?: string };
  at: string;
}

/** 화자 표식에서 떼어 낸 대사 정보 (7부 4.2절) */
export interface SpeechSpan {
  start: number;
  end: number;
  raw: string;
  speaker?: Id;
  listeners?: Id[];
  aside?: boolean;
}

export interface Node {
  id: NodeId;
  parent?: NodeId;
  by: "model" | "user" | "author";
  /** 정규화된 본문. sameAs 노드는 없다. Work.path()가 채워 준다 */
  body?: string;
  /** 본문을 가진 노드 (6부 3.1절) */
  sameAs?: NodeId;
  /** 이 노드가 고친 원본 */
  revises?: NodeId;
  via: "run" | "app" | "external";
  contract?: Id;
  chapter?: Id;
  run?: string;
  speech?: SpeechSpan[];
  created: string;
}

export interface Head {
  node: NodeId;
  at: string;
  why: "append" | "choose" | "rewind" | "edit";
}

export interface Mark {
  node: NodeId;
  kind: "flagged" | "unextracted" | "cleared" | "reextract" | "reextract-done";
  finding?: Finding;
  /** cleared: 기각한 검출 id */
  clears?: string;
  by: string;
  at: string;
}

export interface Requirement {
  id: string;
  text: string;
}

export interface SceneContract {
  id: Id;
  /** 이 계약이 이어 쓰는 노드 (계약 승인 게이트에서 다시 쓰기 위해) */
  after?: NodeId;
  chapter: Id;
  index: number;
  closesChapter?: boolean;
  gist: string;
  cast: Id[];
  pov?: Id;
  location?: Id;
  /** 자리에 없지만 본문에서 언급될 인물. 핵심 사실 몇 줄을 함께 넣는다 */
  mentions?: Id[];
  /** 계약 없는 장면을 리롤할 때: 같은 자리를 다시 쓰는 원본 노드 */
  rewriteOf?: NodeId;
  /** 이 장면이 움직일 스레드 id (1부 3.5절). 추출과 다르면 soft로 적는다 */
  threads?: { move: Id[] };
  /** 직전 장면과의 시간 관계. asOf는 기획 때의 직전 시점 */
  time?: { relation: TimeRelation; label?: string; asOf?: Id };
  introduces: string[];
  must: Requirement[];
  mustNot: Requirement[];
  /** 장면의 시나리오: 처음부터 끝까지 순서대로 일어날 일 (s1, s2…). 집필이 이 순서로 쓰고, 검수는 빠진 단계를 soft로 적는다. 2026-11-24 전의 계약에는 없다 */
  scenario?: Requirement[];
  /**
   * 이 장면이 맡은 아웃라인 항목의 글. 장면이 수용되면 그 항목은 끝난 것으로 본다 (2026-11-24 사용자 결정).
   * 없으면 진도 기록이 없는 장면이다(작가가 쓴 글의 다시 쓰기, 이 날짜 전의 계약, 항목을 적지 못한 계약)
   */
  covers?: string[];
  /** 검수가 시나리오의 오류를 지목해 다시 기획한 계약이면, 그 앞의 계약 */
  revises?: Id;
  /** 최소 길이는 없앴다 (2026-11-24 사용자 결정). 옛 계약에 남은 min은 읽지 않는다 */
  length: { target: number; max: number };
}

export interface Finding {
  id: string;
  source: "code" | "llm";
  rule: string;
  sub?: string;
  severity: "hard" | "soft";
  quote?: string;
  basis?: { facts?: Id[]; contract?: string[]; rules?: Id[]; address?: Id[] };
  message: string;
  fix?: { replace: string };
  /** voice.drift: 설정에서 벗어난 인물 */
  entity?: Id;
}

export interface Summary {
  id: Id;
  level: "scene" | "chapter";
  /** 장면 요약은 그 노드, 챕터 요약은 챕터의 마지막 노드 */
  node: NodeId;
  /** 챕터 요약: 챕터의 첫 노드 */
  from?: NodeId;
  chapter?: Id;
  text: string;
  run: string;
  created: string;
  carried?: boolean;
  /** 입력의 해시 (4부 7절). 장면 요약은 본문, 챕터 요약은 장면 요약들 */
  inputs?: string;
  /** 고친 챕터에서 가져온 챕터 요약. 다시 만들 때까지 경고와 함께 쓴다 */
  stale?: boolean;
}

/** 챕터가 닫힐 때의 문체 판정 결과 (7부 7.5절). notes.jsonl에 함께 둔다 */
export interface JudgeNote {
  kind: "judge";
  node: NodeId;
  chapter: Id;
  run: string;
  findings: { rule: string; quote: string; message: string }[];
}

/** 설정 재주입 (2부 7절): voice.drift가 나온 인물의 설정을 다음 몇 장면 동안 다시 넣는다 */
export interface ReinforceNote {
  kind: "reinforce";
  node: NodeId;
  run: string;
  entity: Id;
  facts?: Id[];
  finding: { quote?: string; message: string };
}

/** 계약의 스레드·시간과 추출이 어긋난 기록 (soft) */
export interface PlanCheckNote {
  kind: "plan-check";
  node: NodeId;
  run: string;
  items: string[];
}

/** 조립 체크포인트 (4부 6.2절): 요약 구역이 계단을 넘을 때의 구역 내용 */
export interface AssemblyCheckpoint {
  node: NodeId;
  /** 요약 구역의 항목. scene은 그 노드의 장면 요약, chapter는 그 챕터를 닫은 노드의 챕터 요약 */
  entries: { kind: "scene" | "chapter"; node: NodeId; chapter?: Id }[];
  coefficient: number;
  bible: string;
  at: string;
}

/** 피드백 기록 (6부 8절). 지금은 기록만 한다 */
export interface FeedbackEvent {
  kind: "edit" | "reroll" | "stop" | "refusal" | "dismiss" | "queue-decision" | "external-edit";
  via: "app" | "external" | "run";
  node?: NodeId;
  detail?: string;
  at: string;
}

/** 게이트 승인 기록 (plan/approvals.jsonl) */
export interface Approval {
  kind: "contract" | "chapter" | "outline";
  /** 계약 id, 챕터를 닫은 노드 id, 아웃라인 내용 해시 */
  target: Id;
  decision: "approve" | "reject";
  at: string;
}

/** 7부 9.2절의 검출 집계 기록 */
/** 런타임이 내보내는 이벤트 (3부 10.5절을 줄인 것) */
export type TraceEvent =
  | { type: "run.started" | "run.finished"; run: string }
  | { type: "run.waiting"; run: string; gate: GateKind; target?: Id }
  | { type: "run.stopped"; run: string; reason: StopReason; detail?: string }
  | { type: "stage"; run: string; stage: string; unit?: Id; status: "started" | "done" | "failed"; note?: string }
  | { type: "log"; run: string; text: string }
  | { type: "draft.reset"; run: string; label: string }
  | { type: "llm.delta"; run: string; text: string }
  | { type: "node.accepted"; run: string; node: NodeId; flagged: number }
  | { type: "tree.changed"; why: string }
  /** 작품 초안 만들기. 장면 초안(draft.reset)과 섞이지 않게 이름을 따로 둔다 */
  | { type: "setup.changed"; stage: string; why: string; note?: string; job?: string }
  | { type: "setup.delta"; stage: string; text: string; kind?: "chat"; job?: string }
  | { type: "setup.failed"; stage: string; error: string; job?: string }
  | { type: "state.updated"; node: NodeId; queued: number };

export interface CountNote {
  kind: "counts";
  node: NodeId;
  run: string;
  chars: number;
  counts: Record<string, number>;
  terms?: Record<string, string[]>;
}

export interface RoleModel {
  backend: "siwc" | "openrouter" | "mock";
  model: string;
  effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
}

export type Role = "plan" | "write" | "review" | "extract" | "summarize";
/** 작품 초안 만들기의 역할 (8부 6절). 설정에 없으면 집필 역할의 모델을 쓴다. 점검 역할은 뺐다 (사용자 결정 2026-11-19) */
export type DraftRole = "draft";
/** 수용 전 문체 윤문 역할. 설정에 없으면 집필 역할의 모델을 쓴다 */
export type PolishRole = "polish";

export interface WorkConfig {
  mode: "novel";
  title: string;
  models: Record<Role, RoleModel> & Partial<Record<DraftRole | PolishRole, RoleModel>>;
  /** 장면 길이의 목표와 최대. 최소 길이는 없앴다 (옛 work.json에 남은 min은 읽지 않는다) */
  length: { target: number; max: number };
  limits: {
    /** 장면당 이어 쓰기 횟수 */
    continueMax: number;
    /** 장면당 수리 LLM 호출 수 */
    repairCalls: number;
    /** 검수가 시나리오의 오류를 지목했을 때 장면당 시나리오를 다시 쓰는 횟수. 없으면 2 (2026-11-24 사용자 결정) */
    replanMax?: number;
    /** 실행 전체의 LLM 호출 수 */
    maxCalls: number;
    /** 표시하고 수용한 장면이 연달아 몇 번이면 멈출지 */
    hardStreak: number;
  };
  /** 6부 5.2절의 상태 속성 목록 */
  statusAttrs: string[];
  /** 게이트 (3부 10.4절). 끄면 기다리지 않는다 */
  gates: { contract: boolean; chapter: boolean; conflict: boolean; newEntity: boolean; outline: boolean };
  /** 챕터를 닫을 때마다 뒤 장의 아웃라인을 지금까지의 이야기에 맞춰 고친다 (2026-11-25 사용자 결정: 자동 적용하고 기록). false면 끈다. 없으면 켠 것이다 */
  outlineUpdate?: boolean;
  /** 챕터 하나의 장면 수 상한. 넘으면 기획에 챕터를 닫으라고 한다 */
  chapterMaxScenes: number;
  /** 검토 대기열 상한 (넘으면 정지) */
  queueMax: number;
  /** 예전 설정. 요약 구역은 budget.summaryUpper/Lower(토큰)로 잰다 */
  summaryChars?: number;
  /** 토큰 예산 (2부 6절) */
  budget: {
    /** 모델 컨텍스트 한도 (토큰) */
    contextLimit: number;
    /** 안전 여유 (한도 대비 비율) */
    margin: number;
    /** 출력 몫: 집필과 그 밖 */
    outputWrite: number;
    outputOther: number;
    /** 글자당 토큰 출발값. 사용량으로 EMA 보정해 다음 장면부터 쓴다 */
    tokensPerChar: number;
    /** 요약 구역 계단: 위를 넘으면 아래까지 줄인다 (토큰) */
    summaryUpper: number;
    summaryLower: number;
    /** 엔티티 하나에 넣는 사실 수 */
    factsPerEntity: number;
  };
  threads: { idleWarn: number; idleAlert: number };
  reinforce: { scenes: number; maxChars: number };
  retention: { snapshotEvery: number; keepRuns: number };
  style: {
    enabled: boolean;
    window: number;
    offAfter: number;
    threshold: number;
    maxGuides: number;
    /** 내장 문체 표본 id. bible/voice.md가 비어 있을 때만 쓴다 */
    voicePreset?: string;
    /** 수용 직전 문체 윤문 패스 사용 여부 (장면당 호출 +1) */
    polish?: boolean;
  };
  /** 규칙별 상태 덮어쓰기 (7부 2.2절) */
  rules: Record<string, "hard" | "soft" | "off">;
}

export interface CallRecord {
  id: string;
  run: string;
  recipe: string;
  backend: string;
  model: string;
  effort?: string;
  messages: { role: string; content: string }[];
  output: string;
  finish: "complete" | "incomplete" | "aborted" | "error";
  error?: string;
  usage?: { inputTokens?: number; outputTokens?: number; cachedTokens?: number };
  /** 조립 기록 (2부 6.4절) */
  assembly?: AssemblyMeta;
  /** 보존 기간이 지나 messages·output을 지웠다 */
  pruned?: boolean;
  bible: string;
  started: string;
  ended: string;
}

export interface StepRecord {
  seq: number;
  stage: string;
  unit: Id;
  status: "done" | "failed";
  output?: string;
  calls: string[];
  note?: string;
  started: string;
  ended: string;
}

export interface AssemblyMeta {
  /** 블록별: 넣었는지, 뺐거나 줄였으면 이유, 어림 토큰 */
  blocks: { id: string; zone: string; kept: boolean; tokens: number; why?: string; dropped?: number }[];
  /** static + 요약 구역의 해시 (캐시 앞부분이 그대로인지 보는 값) */
  zoneHash: string;
  /** 원문 창의 노드 */
  window?: NodeId;
  /** 상태를 계산한 노드 */
  stateAt?: NodeId;
  budget: number;
  estimate: number;
  coefficient: number;
  warnings: string[];
}

export type StopReason = "budget" | "backend-limit" | "hard-streak" | "plan-invalid" | "queue-full" | "user" | "interrupted" | "overflow" | "error";
export type GateKind = "contract" | "chapter" | "conflict" | "newEntity" | "outline";

export interface RunRecord {
  id: string;
  mode: "novel";
  status: "running" | "waiting" | "stopped" | "done";
  stopReason?: StopReason;
  stopDetail?: string;
  /** waiting일 때 기다리는 게이트와 대상 */
  gate?: { kind: GateKind; target?: Id };
  /** 요청한 장면 수와 남은 수 */
  requested: number;
  remaining: number;
  maxCalls: number;
  /** 리롤 실행이면 대상 노드 */
  reroll?: NodeId;
  scenes: NodeId[];
  spent: { calls: number; inputTokens: number; outputTokens: number; cachedTokens?: number; ms: number };
  /** 보존 기간이 지나 호출 전문을 지웠다 */
  pruned?: boolean;
  started: string;
  ended?: string;
}
