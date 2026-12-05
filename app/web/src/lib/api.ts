// 런타임 서버 호출. 바꾸는 요청에는 x-harness 헤더를 붙인다 (서버의 CSRF 방어).

export class ApiError extends Error {}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(`/api${path}`, {
		method,
		headers: { 'content-type': 'application/json', 'x-harness': '1' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new ApiError((data as { error?: string }).error ?? `${res.status}`);
	return data as T;
}

export const api = {
	get: <T>(p: string) => req<T>('GET', p),
	post: <T>(p: string, b: unknown = {}) => req<T>('POST', p, b),
	put: <T>(p: string, b: unknown) => req<T>('PUT', p, b)
};

export const w = (id: string) => `/works/${encodeURIComponent(id)}`;

// ── 서버가 주는 모양 (runtime/src/engine.ts의 snapshot)
export interface Finding {
	id: string;
	source: 'code' | 'llm';
	rule: string;
	sub?: string;
	severity: 'hard' | 'soft';
	quote?: string;
	message: string;
}
export interface Scene {
	id: string;
	by: 'model' | 'user' | 'author';
	via: string;
	chapter?: string;
	revised: boolean;
	carried: boolean;
	body: string;
	tagged: string;
	contract?: { id: string; gist: string; closesChapter: boolean };
	summary?: string;
	chapterSummary?: string;
	flagged: Finding[];
	siblings: { id: string; created: string; preview: string; by: string }[];
	extracted: boolean;
	chapterStale?: boolean;
	reextractPending?: boolean;
	/** 이야기 시점 표지 */
	moment?: string;
	/** 계약과 추출이 어긋난 항목 (soft) */
	planCheck?: string[];
}
export interface Thread {
	id: string;
	ref: string;
	description: string;
	status: 'open' | 'advanced' | 'resolved' | 'dropped';
	origin: 'author' | 'extracted';
	idle: number;
	warn: boolean;
	alert: boolean;
	history: { status: string; quote?: string }[];
}
export interface RunRecord {
	id: string;
	status: 'running' | 'waiting' | 'stopped' | 'done';
	stopReason?: string;
	stopDetail?: string;
	gate?: { kind: string; target?: string };
	requested: number;
	remaining: number;
	maxCalls: number;
	scenes: string[];
	spent: { calls: number; inputTokens: number; outputTokens: number; ms: number };
	started: string;
	ended?: string;
}
export interface RoleModel {
	backend: 'siwc' | 'openrouter' | 'mock';
	model: string;
	effort?: string;
}
export interface WorkConfig {
	mode: 'novel';
	title: string;
	models: Record<'plan' | 'write' | 'review' | 'extract' | 'summarize', RoleModel> & Partial<Record<'draft' | 'polish', RoleModel>>;
	length: { target: number; max: number };
	limits: { continueMax: number; repairCalls: number; replanMax?: number; maxCalls: number; hardStreak: number };
	statusAttrs: string[];
	style: { enabled: boolean; window: number; offAfter: number; threshold: number; maxGuides: number; voicePreset?: string; polish?: boolean };
	rules: Record<string, string>;
	gates: { contract: boolean; chapter: boolean; conflict: boolean; newEntity: boolean; outline: boolean };
	/** 챕터를 닫을 때 뒤 장의 아웃라인을 자동으로 고친다. false면 끈다. 없으면 켠 것이다 */
	outlineUpdate?: boolean;
	chapterMaxScenes: number;
	queueMax: number;
	budget: {
		contextLimit: number;
		margin: number;
		outputWrite: number;
		outputOther: number;
		tokensPerChar: number;
		summaryUpper: number;
		summaryLower: number;
		factsPerEntity: number;
	};
	threads: { idleWarn: number; idleAlert: number };
	reinforce: { scenes: number; maxChars: number };
	retention: { snapshotEvery: number; keepRuns: number };
}
export interface Gate {
	run: string;
	kind: 'contract' | 'chapter' | 'conflict' | 'newEntity' | 'outline';
	label: string;
	target?: string;
	outline?: string;
	outlineChanged?: boolean;
	contract?: {
		id: string;
		chapter: string;
		index: number;
		gist: string;
		cast: string[];
		pov: string;
		location: string;
		mentions: string[];
		rewriteOf?: string;
		time?: { relation: string; label?: string };
		threads?: string[];
		introduces: string[];
		must: { id: string; text: string }[];
		mustNot: { id: string; text: string }[];
		scenario?: { id: string; text: string }[];
		covers?: string[];
		closesChapter?: boolean;
	};
}
export interface Snapshot {
	id: string;
	config: WorkConfig;
	running: boolean;
	head?: string;
	scenes: Scene[];
	queue: { opId: string; reason: string; node: string; text: string; editable: boolean; value?: string }[];
	entities: { id: string; name: string; kind: string; origin: string }[];
	/** 엑스트라 명부: 추출로 생긴 인물. first와 last는 몇 번째 장면인지 */
	extras: { id: string; name: string; role?: string; count: number; first?: number; last?: number }[];
	facts: { id: string; subject: string; attr: string; value: string; category: string; origin: string; certainty?: string }[];
	claims: { id: string; speaker: string; subject: string; attr: string; value: string; source?: string; quote?: string }[];
	closed: { id: string; subject: string; attr: string; value: string; refuted: boolean }[];
	threads: Thread[];
	timeline: { id: string; label: string; current: boolean; scenes: number[] }[];
	flashback: boolean;
	outline: { hash?: string; approved: boolean };
	tokens: { coefficient: number; checkpoints: number };
	feedback: { kind: string; via: string; node?: string; detail?: string; at: string }[];
	runs: RunRecord[];
	gate?: Gate;
	warnings: string[];
}
export type TraceEvent =
	| { type: 'hello'; running: boolean; history: TraceEvent[] }
	| { type: 'run.started' | 'run.finished'; run: string; at: string }
	| { type: 'run.waiting'; run: string; gate: string; target?: string; at: string }
	| { type: 'run.stopped'; run: string; reason: string; detail?: string; at: string }
	| { type: 'stage'; run: string; stage: string; unit?: string; status: string; note?: string; at: string }
	| { type: 'log'; run: string; text: string; at: string }
	| { type: 'draft.reset'; run: string; label: string; at: string }
	| { type: 'llm.delta'; run: string; text: string; at: string }
	| { type: 'node.accepted'; run: string; node: string; flagged: number; at: string }
	| { type: 'tree.changed'; why: string; at: string };

export const STOP_LABEL: Record<string, string> = {
	budget: '예산(호출 상한)',
	'backend-limit': '백엔드 한도',
	'hard-streak': '연속 hard 실패',
	'plan-invalid': '계약 검증 실패',
	'queue-full': '검토 대기열 초과',
	user: '사용자 정지',
	interrupted: '런타임 종료로 끊김',
	overflow: '컨텍스트 한도 초과',
	error: '오류'
};
export const REASON_LABEL: Record<string, string> = {
	conflict: '설정 충돌',
	uncertain: '짐작',
	attributed: '화자 불명 진술',
	'near-uncertain': '짐작하는 말투',
	'ambiguous-entity': '모호한 엔티티',
	'new-entity': '새 인물',
	'trait-change': '특성 변경',
	disclosure: '비밀 공개',
	refutation: '진술 반박',
	'unresolved-replace': '대체 대상 불명',
	'time-placement': '시점 배치',
	orphan: '고아 연산',
	unresolved: '미해결'
};
export const THREAD_LABEL: Record<string, string> = { open: '열림', advanced: '진행 중', resolved: '해결', dropped: '내림' };
export const FEEDBACK_LABEL: Record<string, string> = {
	edit: '편집',
	'external-edit': '외부 편집',
	reroll: '리롤',
	stop: '멈춤',
	refusal: '거부 문구',
	dismiss: '검출 기각',
	'queue-decision': '검토 결정'
};

// ── 작품 초안 만들기 (runtime/src/modules/plot/draft-flow.ts의 view)
export type StageId = 'premise' | 'questions' | 'world' | 'characters' | 'relations' | 'plot' | 'style';
export type PickTarget =
	| { kind: 'answer' }
	| { kind: 'trait'; character: string; attr: string }
	| { kind: 'secret'; owner: string; attr: string; knownTo: string[] }
	| { kind: 'beat'; title: string };
export interface DraftPick {
	id: string;
	label: string;
	options: string[];
	answer: string;
	target: PickTarget;
}
export interface Fact {
	attr: string;
	value: string;
}
export interface TitledText {
	title?: string;
	text: string;
}
export interface StageValues {
	premise: { premise: string; title: string; genre: string; pov: string };
	questions: { picks: DraftPick[] };
	world: {
		places: { id?: string; name: string; aliases: string[]; summary: string; traits: Fact[]; events: Fact[] }[];
		rules: TitledText[];
		picks: DraftPick[];
	};
	characters: {
		pov: string;
		characters: { id?: string; name: string; aliases: string[]; major: boolean; summary: string; traits: Fact[]; inner?: string }[];
		picks: DraftPick[];
	};
	relations: {
		relations: { a: string; b: string; text: string; textB?: string }[];
		secrets: { owner: string; attr: string; text: string; knownTo: string[] }[];
		address: { from: string; to: string; terms: string[]; register?: string }[];
		picks: DraftPick[];
	};
	plot: { beats: TitledText[]; chapters: { title: string; points: string[] }[]; picks: DraftPick[] };
	style: {
		examples: { character: string; scenes: string[]; lines: string[] }[];
		principles: TitledText[];
	};
}
export interface DraftStageView {
	id: StageId;
	label: string;
	status: 'empty' | 'generated' | 'approved' | 'stale';
	staleBecause?: string;
	/** 먼저 승인하기를 권하는데 아직 승인하지 않은 단계 (경고만) */
	recommend: string[];
	/** 승인해야 만들 수 있는데 아직 승인하지 않은 단계 */
	blockedBy: string[];
	approvedAt?: string;
	parts: { name: string; generated?: string; stale: boolean }[];
	value?: StageValues[StageId];
	history: { index: number; at: string; why: string }[];
	/** 승인 전에 AI와 나눈 말 */
	chat: { role: 'author' | 'ai'; text: string; at: string }[];
}
export interface DraftMetricsView {
	valid: boolean;
	validationProblems: string[];
	bibleWarnings: string[];
	homogeneity: { majorCount: number; sharedKeywords: { word: string; count: number; characters: string[] }[]; pairwiseLexicalOverlap: number; dialogueLengthStd: number };
	cohesion: { castUtilization: number; unusedCharacters: string[]; relationDensity: number; factsBudgetOverflow: { name: string; count: number; limit: number }[]; chapterCount: number; avgPointsPerChapter: number };
	style: { totalChars: number; defectCount: number; defectsPer1kChars: number; byRule: Record<string, number>; sampleDefects: string[] };
	pass: boolean;
}
export interface DraftView {
	created: string;
	finalized?: string;
	running: boolean;
	voicePreset?: string;
	metrics?: DraftMetricsView;
	/** 도는 초안 작업 (생성, 골라 다시 뽑기, 대화, 전체 자동 생성) */
	jobs: { job: string; stage: StageId; part?: string; kind: 'generate' | 'redo' | 'chat' | 'auto'; keys?: string[] }[];
	stages: DraftStageView[];
}
export type SetupEvent =
	| { type: 'setup.changed'; stage: string; why: string; note?: string; job?: string }
	| { type: 'setup.delta'; stage: string; text: string; kind?: 'chat'; job?: string }
	| { type: 'setup.failed'; stage: string; error: string; job?: string };
export const PART_LABEL: Record<string, string> = { main: '', beats: '뼈대', chapters: '장별 아웃라인', examples: '예시와 서술 원칙' };

// ── 문체 실험 (runtime/src/core/style/lab.ts)
export interface LabModel {
	backend: 'siwc' | 'openrouter' | 'mock';
	model: string;
	effort?: string;
}
export interface LabSource {
	author: string;
	work: string;
	year: number;
	url: string;
	basis: string;
}
export interface LabTag {
	key: string;
	label: string;
}
export interface VoicePresetInfo {
	id: string;
	label: string;
	description: string;
}
export interface LabOverview {
	defaults: { rules: string; repeats: number; model: LabModel };
	fixtures: {
		id: string;
		genre: string;
		title: string;
		scenes: { id: string; label: string }[];
		/** 따로 골라야 들어가는 묶음 (원작 묶음) */
		optIn: boolean;
		source?: LabSource;
		/** 원작 장면의 수와, 그 가운데 이미 표를 던져 본 것의 수 */
		references: number;
		referencesSeen: number;
	}[];
	tags: LabTag[];
	voicePresets?: VoicePresetInfo[];
	/** 채택 기준: 승패가 갈린 표의 수, 같은 안이 앞서야 하는 장르의 수 */
	adopt: { votes: number; genres: number };
	experiments: {
		id: string;
		title: string;
		created: string;
		model: LabModel;
		a: string;
		b: string;
		running: boolean;
		done: number;
		total: number;
		error?: string;
		voted: number;
	}[];
}
export interface LabNote {
	tags: string[];
	marks: string[];
}
export type LabChoice = 'left' | 'right' | 'same' | 'neither';
export interface LabSample {
	text: string;
	complete: boolean;
}
export interface LabPair {
	id: string;
	label: string;
	genre: string;
	round: number;
	/** 놓인 순서의 글. 둘이면 두 안의 글, 셋이면 원작이 하나 섞여 있다 (어느 것인지는 오지 않는다) */
	items: LabSample[];
	/** 두 글이면 choice, 세 글이면 best와 worst(놓인 자리). notes는 놓인 순서대로다 */
	vote?: { choice?: LabChoice; best?: number; worst?: number | null; notes: LabNote[] };
}
export interface LabCount {
	a: number;
	b: number;
	same: number;
	neither: number;
}
export interface LabDuel {
	win: number;
	lose: number;
	same: number;
}
export interface LabSummary {
	pairs: number;
	voted: number;
	/** 승패가 갈린 표 (A나 B를 고른 표) */
	decisive: number;
	overall: LabCount;
	byGenre: Record<string, LabCount>;
	tags: { a: Record<string, number>; b: Record<string, number>; ref: Record<string, number> };
	marks: { a: { text: string; n: number }[]; b: { text: string; n: number }[]; ref: { text: string; n: number }[] };
	/** 원작이 섞인 세 글 비교. counted는 그 원작을 처음 본 표, seen은 이미 본 원작이라 뺀 표 */
	ref: {
		trios: number;
		counted: number;
		seen: number;
		best: number;
		worst: number;
		vs: { a: LabDuel; b: LabDuel };
		shared: { label: string; a: number; b: number }[];
	};
	verdict: { enough: boolean; winner?: 'a' | 'b'; note: string };
}
export interface LabView {
	id: string;
	title: string;
	created: string;
	model: LabModel;
	repeats: number;
	fixtures: { id: string; genre: string; title: string; source?: LabSource }[];
	a: { name: string; rules: string; voicePreset?: string; polish?: boolean };
	b: { name: string; rules: string; voicePreset?: string; polish?: boolean };
	diff: { onlyA: string[]; onlyB: string[] };
	status: { running: boolean; done: number; total: number; error?: string };
	tags: LabTag[];
	pairs: LabPair[];
	/** 표를 던진 쌍의 수. 집계는 여기에 없다 (따로 묻는다) */
	voted: number;
}
