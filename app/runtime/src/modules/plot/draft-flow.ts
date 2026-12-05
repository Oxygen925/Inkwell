// 작품 초안 만들기의 단계 엔진 (8부 1~2절, 12절). 저장, 상태 전이, 단계 값 → DraftContent 조립.
// LLM을 부르지 않는다. 호출은 engine.ts가 하고, 여기서는 지시 조립과 응답 정리만 한다.
// 단계 값은 인물을 이름으로 가리킨다. id는 조립할 때 코드가 붙인다.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Assembled } from "../../core/assemble/assemble.ts";
import { voicePreset } from "../../core/style/voices.ts";
import { DRAFT_SYSTEM, STAGE_INPUT_LABEL, taskText } from "./draft-prompts.ts";
import type { DraftBeat, DraftChapter, DraftContent, DraftFact, DraftRegister, DraftRule } from "./draft.ts";
import { nowIso, writeJsonAtomic } from "../../core/util.ts";

export const STAGES = ["premise", "questions", "world", "characters", "relations", "plot", "style"] as const;
export type StageId = (typeof STAGES)[number];
export const isStage = (s: string): s is StageId => (STAGES as readonly string[]).includes(s);

export const STAGE_LABEL: Record<StageId, string> = {
  premise: "전제", questions: "질문", world: "배경과 규칙", characters: "인물", relations: "관계와 비밀", plot: "줄거리", style: "말투와 문체",
};

/**
 * 단계마다 만드는 부분. 뒤 부분은 앞 부분의 후보를 고른 뒤 만든다 (줄거리: 뼈대 → 장별 아웃라인. 사용자 결정 2026-11-16).
 * 말투와 문체의 '문체 예문과 금지 표현' 부분은 뺐다 (사용자 결정 2026-11-26). 부분 이름 examples는 옛 초안이 그대로 읽히게 남긴다
 */
export const STAGE_PARTS: Record<StageId, string[]> = {
  premise: [], questions: ["main"], world: ["main"], characters: ["main"], relations: ["main"], plot: ["beats", "chapters"], style: ["examples"],
};
/** 부분의 이름 (화면과 오류 문구) */
export const PART_LABEL: Record<string, string> = { main: "본문", beats: "뼈대", chapters: "장별 아웃라인", examples: "예시와 서술 원칙" };
const partName = (p: string) => PART_LABEL[p] ?? p;
/** 부분마다 바꾸는 값 */
const PART_FIELDS: Record<string, string[]> = {
  "plot.beats": ["beats", "picks"],
  "plot.chapters": ["chapters"],
  "style.examples": ["examples", "principles"],
};
/** 순서대로 승인하는 단계 (사용자 결정 2026-11-18). 나머지 단계는 이 둘을 승인한 뒤 아무 순서로 만든다 */
export const FIXED_STAGES: readonly StageId[] = ["premise", "questions"];
/** 이 단계를 만들거나 승인하기 전에 승인해야 하는 단계 */
export const requiredBefore = (stage: StageId): StageId[] =>
  FIXED_STAGES.includes(stage) ? STAGES.slice(0, STAGES.indexOf(stage)) : [...FIXED_STAGES];
/** 막지는 않고 먼저 승인하기를 권하는 단계 (사용자 결정 2026-11-18: 경고만). 인물 이름을 가리키는 단계 */
export const RECOMMEND_BEFORE: Partial<Record<StageId, StageId[]>> = { relations: ["characters"], plot: ["characters"], style: ["characters"] };

/** 뒤 부분이 기대는 앞 부분 */
const PART_DEPENDS: Record<string, string> = { "plot.chapters": "beats" };

// ── 후보

/** 후보를 고른 값이 들어가는 자리 */
export type PickTarget =
  | { kind: "answer" }
  | { kind: "trait"; character: string; attr: string }
  | { kind: "secret"; owner: string; attr: string; knownTo: string[] }
  | { kind: "beat"; title: string };

/** 서로 다른 후보 여러 개에서 하나를 고르거나 직접 쓴다. answer가 최종 값이다 (고른 뒤에도 고칠 수 있다) */
export interface DraftPick {
  id: string;
  label: string;
  options: string[];
  answer: string;
  target: PickTarget;
}

/** 후보는 답해야 승인한다. 숨기는 사실 후보는 비워 둘 수 있다: 비우면 그 인물에게 비밀을 두지 않는다 (사용자 결정 2026-11-28) */
const pickDone = (p: DraftPick) => !!p.answer.trim() || p.target.kind === "secret";

/**
 * 모델이 낸 생성 결과를 다듬는다. 후보의 답은 작가가 고르므로 비운다(모델이 미리 골라 두는 일이 있다).
 * 관계와 비밀은 숨기는 사실을 후보로만 낸다: 모델이 secrets에 바로 넣은 것은 버린다 (사용자 결정 2026-11-28.
 * 후보와 같은 사실이 두 번 들어가거나, 고르지 않은 후보가 비밀로 남았다)
 */
export function cleanGenerated(stage: StageId, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  if (Array.isArray(raw.picks)) out.picks = raw.picks.map((p) => (p && typeof p === "object" ? { ...(p as Raw), answer: "" } : p));
  if (stage === "relations") out.secrets = [];
  return out;
}

// ── 단계 값

export interface PremiseValue {
  premise: string;
  title: string;
  genre: string;
  /** 시점 요청 (예: "주인공 1인칭"). 비워도 된다. 시점 문장은 인물 단계가 쓴다 */
  pov: string;
}
export interface QuestionsValue {
  picks: DraftPick[];
}
export interface NamedPlace {
  id?: string;
  name: string;
  aliases: string[];
  summary: string;
  traits: DraftFact[];
  events: DraftFact[];
}
export interface WorldValue {
  places: NamedPlace[];
  rules: DraftRule[];
  picks: DraftPick[];
}
export interface NamedCharacter {
  id?: string;
  name: string;
  aliases: string[];
  major: boolean;
  summary: string;
  traits: DraftFact[];
  inner?: string;
}
export interface CharactersValue {
  /** 시점을 정하는 문장 */
  pov: string;
  characters: NamedCharacter[];
  picks: DraftPick[];
}
export interface RelationsValue {
  relations: { a: string; b: string; text: string; textB?: string }[];
  secrets: { owner: string; attr: string; text: string; knownTo: string[] }[];
  address: { from: string; to: string; terms: string[]; register?: DraftRegister }[];
  picks: DraftPick[];
}
export interface PlotValue {
  beats: DraftBeat[];
  chapters: DraftChapter[];
  picks: DraftPick[];
}
export interface StyleValue {
  examples: { character: string; scenes: string[]; lines: string[] }[];
  principles: DraftRule[];
}
export interface StageValues {
  premise: PremiseValue;
  questions: QuestionsValue;
  world: WorldValue;
  characters: CharactersValue;
  relations: RelationsValue;
  plot: PlotValue;
  style: StyleValue;
}

// ── 값 정리 (모델 응답과 작가 편집을 같은 모양으로)

type Raw = Record<string, unknown>;
const obj = (x: unknown): Raw => (x && typeof x === "object" && !Array.isArray(x) ? (x as Raw) : {});
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (typeof x === "string" ? x.trim() : typeof x === "number" ? String(x) : "");
const strs = (x: unknown): string[] => arr(x).map(str).filter(Boolean);
const facts = (x: unknown): DraftFact[] => arr(x).map((f) => ({ attr: str(obj(f).attr), value: str(obj(f).value) })).filter((f) => f.attr || f.value);
const rules = (x: unknown): DraftRule[] =>
  arr(x)
    .map((r) => (typeof r === "string" ? { text: r.trim() } : { ...(str(obj(r).title) ? { title: str(obj(r).title) } : {}), text: str(obj(r).text) }))
    .filter((r) => r.text || r.title);
const optId = (x: unknown) => (str(x) ? { id: str(x) } : {});

function target(x: unknown): PickTarget {
  const t = obj(x);
  switch (str(t.kind)) {
    case "trait":
      return { kind: "trait", character: str(t.character), attr: str(t.attr) };
    case "secret":
      return { kind: "secret", owner: str(t.owner), attr: str(t.attr), knownTo: strs(t.knownTo) };
    case "beat":
      return { kind: "beat", title: str(t.title) };
    default:
      return { kind: "answer" };
  }
}

function picks(x: unknown): DraftPick[] {
  const seen = new Set<string>();
  return arr(x).map((p, i) => {
    const o = obj(p);
    let id = str(o.id) || `p${i + 1}`;
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    return { id, label: str(o.label) || str(o.question), options: strs(o.options), answer: str(o.answer), target: target(o.target) };
  });
}

export function normalizeValue<S extends StageId>(stage: S, raw: unknown): StageValues[S] {
  const r = obj(raw);
  const v: Record<StageId, () => unknown> = {
    premise: () => ({ premise: str(r.premise), title: str(r.title), genre: str(r.genre), pov: str(r.pov) }),
    questions: () => ({ picks: picks(r.picks) }),
    world: () => ({
      places: arr(r.places).map((p) => {
        const o = obj(p);
        return { ...optId(o.id), name: str(o.name), aliases: strs(o.aliases), summary: str(o.summary), traits: facts(o.traits), events: facts(o.events) };
      }),
      rules: rules(r.rules),
      picks: picks(r.picks),
    }),
    characters: () => ({
      pov: str(r.pov),
      characters: arr(r.characters).map((c) => {
        const o = obj(c);
        return {
          ...optId(o.id), name: str(o.name), aliases: strs(o.aliases), major: o.major === true, summary: str(o.summary), traits: facts(o.traits),
          ...(str(o.inner) ? { inner: str(o.inner) } : {}),
        };
      }),
      picks: picks(r.picks),
    }),
    relations: () => ({
      relations: arr(r.relations).map((x) => {
        const o = obj(x);
        return { a: str(o.a), b: str(o.b), text: str(o.text), ...(str(o.textB) ? { textB: str(o.textB) } : {}) };
      }),
      secrets: arr(r.secrets).map((x) => {
        const o = obj(x);
        return { owner: str(o.owner), attr: str(o.attr), text: str(o.text), knownTo: strs(o.knownTo) };
      }),
      address: arr(r.address).map((x) => {
        const o = obj(x);
        const reg = str(o.register);
        // 높임이 아닌 값도 그대로 둔다. 확정 전 검사(validateDraft)가 걸러 보여 준다
        return { from: str(o.from), to: str(o.to), terms: strs(o.terms), ...(reg ? { register: reg as DraftRegister } : {}) };
      }),
      picks: picks(r.picks),
    }),
    plot: () => ({
      beats: rules(r.beats),
      chapters: arr(r.chapters).map((c) => ({ title: str(obj(c).title), points: strs(obj(c).points) })),
      picks: picks(r.picks),
    }),
    style: () => ({
      examples: arr(r.examples).map((e) => {
        const o = obj(e);
        return { character: str(o.character), scenes: strs(o.scenes), lines: strs(o.lines) };
      }),
      principles: rules(r.principles),
      // 옛 초안의 voice, banned, 문체 예문 후보(picks)는 여기서 떨어진다 (사용자 결정 2026-11-26)
    }),
  };
  return v[stage]() as StageValues[S];
}

// ── 항목 단위 다시 뽑기 (사용자 결정 2026-11-18: 항목 단위, 살리기와 이것만 다시, 같은 개수)

/** 부분마다 다시 뽑을 수 있는 항목. 목록 칸은 원소 하나가 항목(키 "칸:번호"), 글 칸은 칸 전체가 항목(키 "칸") */
const ITEM_FIELDS: Record<string, string[]> = {
  "questions.main": ["picks"],
  "world.main": ["places", "rules"],
  "characters.main": ["pov", "characters", "picks"],
  "relations.main": ["relations", "secrets", "address", "picks"],
  "plot.beats": ["beats", "picks"],
  "plot.chapters": ["chapters"],
  "style.examples": ["examples", "principles"],
};

/** 그 부분의 지금 항목들 */
export function itemsOf(stage: StageId, part: string, value: unknown): { key: string; value: unknown }[] {
  const v = obj(value);
  const out: { key: string; value: unknown }[] = [];
  for (const f of ITEM_FIELDS[`${stage}.${part}`] ?? []) {
    if (Array.isArray(v[f])) (v[f] as unknown[]).forEach((x, i) => out.push({ key: `${f}:${i}`, value: x }));
    else if (v[f] !== undefined) out.push({ key: f, value: v[f] });
  }
  return out;
}

/** 항목 키가 속한 부분 */
export function partOfKey(stage: StageId, key: string): string | undefined {
  const field = key.split(":")[0]!;
  return STAGE_PARTS[stage].find((p) => ITEM_FIELDS[`${stage}.${p}`]?.includes(field));
}

/** 새로 만든 항목을 제자리에 넣는다. 다시 뽑기로 정한 키가 아니면 버린다 */
export function applyItems<S extends StageId>(stage: S, current: StageValues[S], redo: string[], items: unknown): { value: StageValues[S]; missing: string[] } {
  const v = structuredClone(current) as unknown as Raw;
  const got = new Map<string, unknown>();
  for (const it of arr(items)) {
    const o = obj(it);
    if (typeof o.key === "string" && redo.includes(o.key) && o.value !== undefined) got.set(o.key, o.value);
  }
  for (const [key, val] of got) {
    const [field, idx] = key.split(":");
    if (idx === undefined) v[field!] = val;
    else if (Array.isArray(v[field!]) && Number(idx) < (v[field!] as unknown[]).length) (v[field!] as unknown[])[Number(idx)] = val;
  }
  return { value: normalizeValue(stage, v), missing: redo.filter((k) => !got.has(k)) };
}

/** 부분 생성 결과를 지금 값에 합친다. 그 부분이 맡는 값만 바꾼다 */
export function mergePart<S extends StageId>(stage: S, part: string, current: StageValues[S] | undefined, raw: unknown): StageValues[S] {
  const fields = PART_FIELDS[`${stage}.${part}`];
  if (!fields) return normalizeValue(stage, raw);
  const r = obj(raw);
  const base = { ...((current ?? normalizeValue(stage, {})) as unknown as Raw) };
  for (const f of fields) base[f] = r[f];
  return normalizeValue(stage, base);
}

// ── 저장 (works/<id>/draft/)

export type StageStatus = "empty" | "generated" | "approved" | "stale";

export interface StageHistory {
  at: string;
  /** 무엇 때문에 밀려났는지 */
  why: "generate" | "restore";
  value: unknown;
  parts: Record<string, string>;
}

export interface StageFile {
  value?: unknown;
  /** 부분 → 마지막으로 만든 때 */
  parts: Record<string, string>;
  /** 앞 부분이 바뀐 뒤 그대로인 부분 (표시만 한다. 사용자 결정 2026-11-16) */
  partsStale: string[];
  history: StageHistory[];
  /** 승인 전에 작가와 AI가 나눈 말 (값은 바꾸지 않는다. 사용자 결정 2026-11-18) */
  chat?: ChatTurn[];
  /** 이 단계를 만들 때 입력으로 쓴 단계 (바뀜 표시에 쓴다). 없으면 옛 초안이다 */
  uses?: StageId[];
}

/** 입력으로 쓴 단계 → 그때 승인한 값(JSON). 같은 값을 다시 승인한 것은 바뀐 것이 아니다 */
export type InputStamp = Partial<Record<StageId, string>>;

export interface ChatTurn {
  role: "author" | "ai";
  text: string;
  at: string;
}

export interface DraftState {
  created: string;
  finalized?: string;
  stages: Partial<Record<StageId, { approved?: unknown; approvedAt?: string; stale?: StageId }>>;
}

export class DraftError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 값 안의 모든 글 */
function leaves(x: unknown, out: string[] = []): string[] {
  if (typeof x === "string") out.push(x);
  else if (Array.isArray(x)) for (const y of x) leaves(y, out);
  else if (x && typeof x === "object") for (const y of Object.values(x)) leaves(y, out);
  return out;
}
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/**
 * 옛 초안의 값을 지금 꼴로 읽는다. 말투와 문체에서 뺀 문체 예문, 금지 표현, 문체 예문 후보가 떨어진다 (사용자 결정 2026-11-26).
 * 파일을 고쳐 쓰지는 않는다. 작가가 그 단계를 저장하거나 승인할 때 지금 꼴로 남는다
 */
function legacyValue(stage: StageId, value: unknown): unknown {
  return stage === "style" && value !== undefined ? normalizeValue("style", value) : value;
}

export class DraftStore {
  constructor(readonly dir: string) {}

  static path(workDir: string) {
    return join(workDir, "draft");
  }
  exists() {
    return existsSync(join(this.dir, "state.json"));
  }
  state(): DraftState {
    if (!this.exists()) throw new DraftError(404, "초안이 없습니다");
    const st = JSON.parse(readFileSync(join(this.dir, "state.json"), "utf8")) as DraftState;
    for (const s of STAGES) {
      const a = st.stages[s];
      if (a?.approved !== undefined) a.approved = legacyValue(s, a.approved);
    }
    return st;
  }
  private saveState(s: DraftState) {
    writeJsonAtomic(join(this.dir, "state.json"), s);
  }
  file(stage: StageId): StageFile {
    const p = join(this.dir, "stages", `${stage}.json`);
    const f = existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Partial<StageFile>) : {};
    // 이제 없는 부분(옛 초안의 '문체 예문과 금지 표현')의 기록과 값은 읽을 때 떨어뜨린다. 승인한 값(state)도 같은 꼴로 읽으므로 둘이 어긋나지 않는다
    const known = STAGE_PARTS[stage];
    const keep = (parts: Record<string, string> | undefined) => Object.fromEntries(Object.entries(parts ?? {}).filter(([k]) => known.includes(k)));
    const out: StageFile = {
      ...f,
      parts: keep(f.parts),
      partsStale: (f.partsStale ?? []).filter((x) => known.includes(x)),
      history: (f.history ?? []).map((h) => ({ ...h, value: legacyValue(stage, h.value), parts: keep(h.parts) })),
    };
    if (out.value !== undefined) out.value = legacyValue(stage, out.value);
    // 뺀 부분만 만들어 둔 옛 초안이면 아직 만들지 않은 단계로 읽는다
    if (Object.keys(f.parts ?? {}).length && !Object.keys(out.parts).length) delete out.value;
    return out;
  }
  private saveFile(stage: StageId, f: StageFile) {
    writeJsonAtomic(join(this.dir, "stages", `${stage}.json`), f);
  }

  /** 전제로 초안을 시작한다. 전제는 작가가 쓴 것이라 바로 승인한다 */
  start(premise: PremiseValue) {
    if (this.exists()) throw new DraftError(409, "이미 초안이 있습니다");
    if (!premise.premise) throw new DraftError(400, "전제가 비어 있습니다");
    const at = nowIso();
    this.saveFile("premise", { value: premise, parts: {}, partsStale: [], history: [] });
    this.saveState({ created: at, stages: { premise: { approved: clone(premise), approvedAt: at } } });
  }

  status(stage: StageId, st = this.state(), f = this.file(stage)): StageStatus {
    const s = st.stages[stage];
    if (f.value === undefined) return "empty";
    if (s?.stale) return "stale";
    return s?.approved !== undefined && same(s.approved, f.value) ? "approved" : "generated";
  }

  assertOpen(st = this.state()) {
    if (st.finalized) throw new DraftError(409, "확정한 초안은 고칠 수 없습니다. bible 파일을 고치세요");
  }
  /** 반드시 먼저 승인할 단계가 승인되어 있어야 한다 (전제 → 질문 → 나머지. 나머지는 순서 자유) */
  private assertBefore(stage: StageId, st: DraftState) {
    for (const s of requiredBefore(stage)) {
      const status = this.status(s, st);
      if (status !== "approved") throw new DraftError(409, `'${STAGE_LABEL[s]}' 단계를 먼저 승인하세요 (지금: ${status})`);
    }
  }

  /**
   * 생성 지시의 입력 (사용자 결정 2026-11-18: 승인한 단계 전부).
   * 전제와 질문은 앞 단계만, 나머지는 전제·질문과 승인한 값이 있는 다른 자유 단계 모두. stamp는 쓴 단계의 승인한 값이다
   */
  inputs(stage: StageId, st = this.state()): { values: Partial<StageValues>; stamp: InputStamp } {
    const values: Partial<Record<StageId, unknown>> = {};
    const stamp: InputStamp = {};
    const from = FIXED_STAGES.includes(stage) ? STAGES.slice(0, STAGES.indexOf(stage)) : STAGES.filter((s) => s !== stage);
    for (const s of from) {
      const a = st.stages[s];
      if (a?.approved === undefined) continue;
      values[s] = a.approved;
      stamp[s] = JSON.stringify(a.approved);
    }
    return { values: values as Partial<StageValues>, stamp };
  }

  /** 이 단계가 입력으로 쓴 단계. 기록이 없는 옛 초안은 번호가 앞선 단계를 쓴 것으로 본다 */
  usesOf(stage: StageId, f = this.file(stage)): StageId[] {
    return f.uses ?? STAGES.slice(0, STAGES.indexOf(stage));
  }

  /** 만든 결과를 넣을 때: 쓴 입력을 기록하고, 만드는 동안 입력이 다시 승인되어 바뀌었으면 바뀜 표시를 붙인다 */
  private recordUses(stage: StageId, f: StageFile, stamp: InputStamp | undefined, st: DraftState): boolean {
    if (!stamp) return false;
    const used = Object.keys(stamp) as StageId[];
    f.uses = STAGES.filter((s) => used.includes(s) || f.uses?.includes(s));
    const moved = used.find((s) => JSON.stringify(st.stages[s]?.approved) !== stamp[s]);
    if (!moved) return false;
    st.stages[stage] = { ...st.stages[stage], stale: moved };
    return true;
  }

  /** 생성 전에 확인한다. 저장은 응답을 읽은 뒤에만 한다 */
  checkGenerate(stage: StageId, part: string) {
    const st = this.state();
    this.assertOpen(st);
    if (!STAGE_PARTS[stage].includes(part)) throw new DraftError(400, `'${STAGE_LABEL[stage]}' 단계에는 '${part}' 부분이 없습니다`);
    this.assertBefore(stage, st);
    const dep = PART_DEPENDS[`${stage}.${part}`];
    if (dep) {
      const f = this.file(stage);
      if (!f.parts[dep]) throw new DraftError(409, `'${partName(dep)}' 부분을 먼저 만드세요`);
      const open = (obj(f.value).picks as DraftPick[] | undefined)?.filter((p) => !pickDone(p)) ?? [];
      if (open.length) throw new DraftError(409, `후보를 먼저 고르세요: ${open.map((p) => p.label).join(", ")}`);
    }
  }

  /** 생성 결과를 넣는다. 지금 값은 이전 결과로 보관한다 */
  putGenerated(stage: StageId, part: string, raw: unknown, stamp?: InputStamp) {
    const st = this.state();
    const f = this.file(stage);
    if (f.value !== undefined) f.history.push({ at: nowIso(), why: "generate", value: f.value, parts: { ...f.parts } });
    f.value = mergePart(stage, part, f.value as never, raw);
    f.parts = { ...f.parts, [part]: nowIso() };
    f.partsStale = f.partsStale.filter((p) => p !== part);
    // 앞 부분을 다시 만들면 그것에 기대는 뒤 부분에 표시한다
    for (const [k, dep] of Object.entries(PART_DEPENDS)) {
      const [s, p] = k.split(".") as [StageId, string];
      if (s === stage && dep === part && f.parts[p] && !f.partsStale.includes(p)) f.partsStale.push(p);
    }
    const s = st.stages[stage];
    const had = !!s?.stale;
    if (s?.stale) delete s.stale;
    const moved = this.recordUses(stage, f, stamp, st);
    this.saveFile(stage, f);
    if (had || moved) this.saveState(st);
    return f;
  }

  /** 다시 뽑을 항목을 정한다. only가 있으면 그것만, 아니면 keep을 뺀 나머지 */
  redoKeys(stage: StageId, part: string, opts: { keep?: string[]; only?: string[] }): string[] {
    const f = this.file(stage);
    if (!f.parts[part]) throw new DraftError(409, "아직 만들지 않은 부분입니다. 먼저 만드세요");
    const all = itemsOf(stage, part, f.value).map((x) => x.key);
    const bad = [...(opts.only ?? []), ...(opts.keep ?? [])].filter((k) => !all.includes(k));
    if (bad.length) throw new DraftError(400, `이 부분에 없는 항목입니다: ${bad.join(", ")}`);
    const keys = opts.only?.length ? opts.only : all.filter((k) => !(opts.keep ?? []).includes(k));
    if (!keys.length) throw new DraftError(400, "다시 뽑을 항목이 없습니다. 모두 살렸습니다");
    return keys;
  }

  /** 항목 단위 다시 뽑기의 결과를 넣는다. 지금 값은 이전 결과로 보관한다 */
  putRedo(stage: StageId, part: string, keys: string[], items: unknown, stamp?: InputStamp) {
    const f = this.file(stage);
    const prevVal = f.value;
    const { value, missing } = applyItems(stage, f.value as never, keys, items);
    if (missing.length === keys.length) throw new Error("다시 만든 항목이 응답에 없습니다");
    // 인물 항목을 다시 뽑아 이름이 바뀌면 같은 단계의 후보(picks) 대상 이름도 함께 맞춘다
    if (stage === "characters" && prevVal) {
      const before = (prevVal as CharactersValue).characters ?? [];
      const after = (value as CharactersValue).characters ?? [];
      const renamed = new Map<string, string>();
      for (const k of keys) {
        if (!k.startsWith("characters:")) continue;
        const idx = Number(k.split(":")[1]);
        const oldName = before[idx]?.name;
        const newName = after[idx]?.name;
        if (oldName && newName && oldName !== newName) renamed.set(oldName, newName);
      }
      if (renamed.size) {
        const cv = value as CharactersValue;
        cv.picks = cv.picks.map((p) => {
          if (p.target.kind === "trait" && renamed.has(p.target.character)) {
            const next = renamed.get(p.target.character)!;
            return {
              ...p,
              label: p.label.replaceAll(p.target.character, next),
              target: { ...p.target, character: next },
            };
          }
          return p;
        });
      }
    }
    f.history.push({ at: nowIso(), why: "generate", value: f.value, parts: { ...f.parts } });
    f.value = value;
    f.parts = { ...f.parts, [part]: nowIso() };
    for (const [k, dep] of Object.entries(PART_DEPENDS)) {
      const [s, p] = k.split(".") as [StageId, string];
      if (s === stage && dep === part && f.parts[p] && !f.partsStale.includes(p)) f.partsStale.push(p);
    }
    const st = this.state();
    const had = !!st.stages[stage]?.stale;
    if (had) delete st.stages[stage]!.stale;
    const moved = this.recordUses(stage, f, stamp, st);
    this.saveFile(stage, f);
    if (had || moved) this.saveState(st);
    return { file: f, missing };
  }

  /** 작가가 고친 값. 승인한 단계를 고치면 다시 승인해야 한다 */
  edit(stage: StageId, raw: unknown) {
    const st = this.state();
    this.assertOpen(st);
    const f = this.file(stage);
    if (f.value === undefined && stage !== "premise") throw new DraftError(409, "먼저 만드세요");
    const next = normalizeValue(stage, raw);
    // 줄거리: 뼈대나 반전·결말 선택을 바꾸면 장별 아웃라인에 표시만 한다 (사용자 결정 2026-11-16)
    for (const [k, dep] of Object.entries(PART_DEPENDS)) {
      const [s, p] = k.split(".") as [StageId, string];
      if (s !== stage || !f.parts[p] || f.partsStale.includes(p)) continue;
      const before = obj(f.value);
      const after = next as unknown as Raw;
      if (PART_FIELDS[`${stage}.${dep}`]!.some((field) => !same(before[field], after[field]))) f.partsStale.push(p);
    }
    f.value = next;
    this.saveFile(stage, f);
    return f;
  }

  /** 승인. 승인한 내용이 바뀌었으면 이 단계를 입력으로 쓴 단계에 "참고한 단계가 바뀌었다"를 표시한다 (사용자 결정 2026-11-18) */
  approve(stage: StageId) {
    const st = this.state();
    this.assertOpen(st);
    this.assertBefore(stage, st);
    const f = this.file(stage);
    if (f.value === undefined) throw new DraftError(409, "승인할 내용이 없습니다");
    const missing = STAGE_PARTS[stage].filter((p) => !f.parts[p]);
    if (missing.length) throw new DraftError(409, `만들지 않은 부분이 있습니다: ${missing.map(partName).join(", ")}`);
    const open = ((obj(f.value).picks as DraftPick[] | undefined) ?? []).filter((p) => !pickDone(p));
    if (open.length) throw new DraftError(409, `후보를 고르거나 직접 쓰세요: ${open.map((p) => p.label || p.id).join(", ")}`);
    const prev = st.stages[stage]?.approved;
    if (prev !== undefined && !same(prev, f.value)) {
      for (const other of STAGES) {
        if (other === stage) continue;
        const of = this.file(other);
        if (of.value !== undefined && this.usesOf(other, of).includes(stage)) st.stages[other] = { ...st.stages[other], stale: stage };
      }
    }
    st.stages[stage] = { approved: clone(f.value), approvedAt: nowIso() };
    this.saveState(st);
    if (f.partsStale.length) {
      f.partsStale = [];
      this.saveFile(stage, f);
    }
  }

  /** 이전 결과로 되돌린다. 지금 값은 이전 결과에 쌓는다 */
  restore(stage: StageId, index: number) {
    this.assertOpen();
    const f = this.file(stage);
    const h = f.history[index];
    if (!h) throw new DraftError(404, "그 이전 결과가 없습니다");
    f.history.splice(index, 1);
    if (f.value !== undefined) f.history.push({ at: nowIso(), why: "restore", value: f.value, parts: { ...f.parts } });
    f.value = h.value;
    f.parts = h.parts;
    f.partsStale = [];
    this.saveFile(stage, f);
    return f;
  }

  /** 단계 대화를 잇는다. 값은 바꾸지 않는다 */
  addChat(stage: StageId, turns: ChatTurn[]) {
    this.assertOpen();
    const f = this.file(stage);
    f.chat = [...(f.chat ?? []), ...turns];
    this.saveFile(stage, f);
    return f;
  }
  clearChat(stage: StageId) {
    this.assertOpen();
    const f = this.file(stage);
    delete f.chat;
    this.saveFile(stage, f);
    return f;
  }

  /** 확정 전 검사: 일곱 단계가 모두 승인되고 "앞 단계가 바뀜"이 없어야 한다 (사용자 결정 2026-11-16) */
  approvedAll(): StageValues {
    const st = this.state();
    this.assertOpen(st);
    const out: Partial<Record<StageId, unknown>> = {};
    for (const s of STAGES) {
      const status = this.status(s, st);
      if (status !== "approved") throw new DraftError(409, `'${STAGE_LABEL[s]}' 단계가 승인되지 않았습니다 (지금: ${status})`);
      out[s] = st.stages[s]!.approved;
    }
    return out as unknown as StageValues;
  }

  markFinalized() {
    const st = this.state();
    st.finalized = nowIso();
    this.saveState(st);
  }

  /** 화면과 API용 */
  view() {
    const st = this.state();
    return {
      created: st.created,
      finalized: st.finalized,
      stages: STAGES.map((id) => {
        const f = this.file(id);
        return {
          id,
          label: STAGE_LABEL[id],
          status: this.status(id, st, f),
          staleBecause: st.stages[id]?.stale,
          /** 먼저 승인하기를 권하는데 아직 승인하지 않은 단계 (경고만) */
          recommend: (RECOMMEND_BEFORE[id] ?? []).filter((s) => st.stages[s]?.approved === undefined),
          /** 승인해야 만들 수 있는 단계 가운데 아직 승인하지 않은 것 */
          blockedBy: requiredBefore(id).filter((s) => this.status(s, st) !== "approved"),
          approvedAt: st.stages[id]?.approvedAt,
          parts: STAGE_PARTS[id].map((p) => ({ name: p, generated: f.parts[p], stale: f.partsStale.includes(p) })),
          value: f.value,
          history: f.history.map((h, index) => ({ index, at: h.at, why: h.why })),
          chat: f.chat ?? [],
        };
      }),
    };
  }
}

// ── 조립 (단계 값 → DraftContent)

const ID_OK = /^ent_[a-z0-9_]+$/;

/** 승인한 단계 값을 DraftContent로 모은다. 이름을 id로 바꾸고 고른 후보를 제자리에 넣는다 */
export function assembleDraft(v: StageValues): { content: DraftContent; problems: string[] } {
  const problems: string[] = [];
  const used = new Set<string>();
  const idFor = (given: string | undefined, fallback: string) => {
    let id = given && ID_OK.test(given) && !used.has(given) ? given : fallback;
    while (used.has(id)) id = `${id}_`;
    used.add(id);
    return id;
  };
  const characters = v.characters.characters.map((c, i) => ({ ...c, id: idFor(c.id, `ent_c${i + 1}`) }));
  const places = v.world.places.map((p, i) => ({ ...p, id: idFor(p.id, `ent_p${i + 1}`) }));
  const byName = new Map<string, string>();
  for (const c of characters) for (const n of [c.name, ...c.aliases]) if (n && !byName.has(n)) byName.set(n, c.id);
  const who = (name: string, where: string) => {
    const id = byName.get(name);
    if (!id) problems.push(`${where}: 인물 '${name}'이(가) 인물 단계에 없습니다`);
    return id ?? name;
  };

  const content: DraftContent = {
    title: v.premise.title,
    genre: v.premise.genre || undefined,
    pov: v.characters.pov,
    places: places.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, summary: p.summary, traits: p.traits, events: p.events })),
    rules: v.world.rules,
    characters: characters.map((c) => ({ id: c.id, name: c.name, aliases: c.aliases, major: c.major, summary: c.summary, traits: [...c.traits], ...(c.inner ? { inner: c.inner } : {}) })),
    relations: v.relations.relations.map((r) => ({ a: who(r.a, "관계"), b: who(r.b, "관계"), text: r.text, ...(r.textB ? { textB: r.textB } : {}) })),
    secrets: v.relations.secrets.map((s) => ({ owner: who(s.owner, "비밀"), attr: s.attr, text: s.text, knownTo: s.knownTo.map((k) => who(k, "비밀"))})),
    address: v.relations.address.map((a) => ({ from: who(a.from, "호칭"), to: who(a.to, "호칭"), terms: a.terms, ...(a.register ? { register: a.register } : {}) })),
    beats: [...v.plot.beats],
    ending: [],
    chapters: v.plot.chapters,
    examples: v.style.examples.map((e) => ({ character: who(e.character, "예시"), scenes: e.scenes, lines: e.lines })),
    principles: v.style.principles,
  };

  // 고른 후보를 제자리에 넣는다. 단계 순서대로 넣어 결과가 늘 같게 한다
  for (const s of STAGES) {
    const ps = (v[s] as { picks?: DraftPick[] }).picks ?? [];
    for (const p of ps) {
      const t = p.target;
      const answer = p.answer.trim();
      if (!answer) {
        // 비워 둔 숨기는 사실 후보: 그 인물에게 비밀을 두지 않는다
        if (t.kind === "secret") continue;
        problems.push(`${STAGE_LABEL[s]}: 후보 '${p.label}'을(를) 고르지 않았습니다`);
        continue;
      }
      switch (t.kind) {
        case "trait": {
          const id = who(t.character, `후보 '${p.label}'`);
          content.characters.find((c) => c.id === id)?.traits.push({ attr: t.attr, value: answer });
          break;
        }
        case "secret":
          content.secrets.push({ owner: who(t.owner, `후보 '${p.label}'`), attr: t.attr, text: answer, knownTo: t.knownTo.map((k) => who(k, `후보 '${p.label}'`)) });
          break;
        case "beat":
          // 반전과 결말은 뼈대와 따로 둔다. 기획에는 마지막 장에서만 싣는다 (사용자 결정 2026-11-19)
          (content.ending ??= []).push({ title: t.title || undefined, text: answer });
          break;
        case "answer":
          break;
      }
    }
  }
  return { content, problems: [...new Set(problems)] };
}

// ── 지시 조립과 응답 읽기

/** 과업 이름. mock은 마지막 메시지의 "과업: 이름"을 보고 응답을 고른다 (영문과 밑줄만) */
export const draftTask = (stage: StageId, part: string) => (part === "main" ? `draft_${stage}` : `draft_${stage}_${part}`);

/** 승인한 단계를 지시에 싣는 모양. 후보는 고른 답만 싣는다 */
function forPrompt(v: unknown): unknown {
  const o = obj(v);
  if (!Array.isArray(o.picks)) return v;
  const { picks, ...rest } = o;
  // 고른 답이 어디에 들어가는지(누구의 특성·비밀인지, 누가 아는지)도 싣는다
  const chosen = (picks as DraftPick[]).filter((p) => p.answer.trim()).map((p) => ({ label: p.label, answer: p.answer, ...(p.target.kind === "answer" ? {} : { target: p.target }) }));
  return chosen.length ? { ...rest, chosen } : rest;
}

function render(inputs: Partial<StageValues>): string {
  return STAGES.filter((s) => inputs[s] !== undefined)
    .map((s) => `## ${STAGE_INPUT_LABEL[s] ?? s}\n${JSON.stringify(forPrompt(inputs[s]), null, 1)}`)
    .join("\n\n");
}

/** 생성 지시 (8부 4절). 공통 원칙 + 승인한 단계 + (뒤 부분이면) 이 단계의 지금 값 + 작가의 방향 + 과업 */
export function draftMessages(task: string, inputs: Partial<StageValues>, opts: { direction?: string; current?: unknown; chat?: ChatTurn[]; voicePreset?: string } = {}): Assembled {
  const preset = task === "draft_style_examples" ? voicePreset(opts.voicePreset) : undefined;
  const blocks = [
    `# 승인한 단계\n${render(inputs) || "(아직 없음)"}`,
    opts.current !== undefined ? `# 이 단계의 지금 값\n${JSON.stringify(opts.current, null, 1)}` : "",
    opts.chat?.length ? `# 작가와 나눈 대화 (합의한 것을 따른다. 작가의 말이 AI의 말보다 앞선다)\n${transcript(opts.chat)}` : "",
    opts.direction?.trim() ? `# 작가의 방향 (가장 앞선다)\n${opts.direction.trim()}` : "",
    preset ? `# 문체 예문 (이 어조와 호흡에 맞춰 예시 장면과 대사를 쓴다)\n${preset.sample}` : "",
    `${taskText(task)}\n\n과업: ${task}`,
  ].filter(Boolean);
  return {
    messages: [
      { role: "system", content: DRAFT_SYSTEM },
      { role: "user", content: blocks.join("\n\n") },
    ],
    refs: {},
    meta: blocks.map((b, i) => ({ block: `b${i}`, chars: b.length })),
  };
}

const transcript = (chat: ChatTurn[]) => chat.map((t) => `${t.role === "author" ? "작가" : "AI"}: ${t.text}`).join("\n");

export const CHAT_TASK = "draft_chat";
export const REDO_TASK = "draft_redo";
export const CONCEPT_TASK = "draft_concept";
export const SELECT_TASK = "draft_select";

export interface ConceptOption {
  title: string;
  genre: string;
  pov: string;
  voicePreset: string;
  hook: string;
  conflict: string;
  tone: string;
  slots: string[];
}

export function normalizeConcepts(raw: unknown): ConceptOption[] {
  const r = obj(raw);
  return arr(r.concepts)
    .map((c) => {
      const o = obj(c);
      const vp = str(o.voicePreset);
      return {
        title: str(o.title),
        genre: str(o.genre),
        pov: str(o.pov),
        voicePreset: voicePreset(vp) ? vp : "plain",
        hook: str(o.hook),
        conflict: str(o.conflict),
        tone: str(o.tone),
        slots: strs(o.slots),
      };
    })
    .filter((c) => c.conflict || c.hook);
}

/** 선택된 컨셉 기획안을 questions 단계의 확정 답안(picks)으로 변환한다 */
export function conceptToQuestions(c: ConceptOption): QuestionsValue {
  const mk = (id: string, label: string, answer: string): DraftPick => ({
    id,
    label,
    options: answer ? [answer] : [],
    answer,
    target: { kind: "answer" },
  });
  return {
    picks: [
      mk("c_hook", "장르적 재미와 훅", c.hook),
      mk("c_conflict", "핵심 갈등과 대가", c.conflict),
      mk("c_tone", "결말이 남길 정서", c.tone),
      mk("c_slots", "필수 인물 자리 (주인공·사건 당사자·대립축)", c.slots.join(" / ")),
    ].filter((p) => p.answer),
  };
}

/** 컨셉 확장(3안 발산) 지시 조립 */
export function conceptMessages(premise: PremiseValue, opts: { direction?: string } = {}): Assembled {
  const blocks = [
    `# 작가의 전제\n${JSON.stringify(premise, null, 1)}`,
    opts.direction?.trim() ? `# 작가의 방향 (가장 앞선다)\n${opts.direction.trim()}` : "",
    `${taskText(CONCEPT_TASK)}\n\n과업: ${CONCEPT_TASK}`,
  ].filter(Boolean);
  return {
    messages: [
      { role: "system", content: DRAFT_SYSTEM },
      { role: "user", content: blocks.join("\n\n") },
    ],
    refs: {},
    meta: blocks.map((b, i) => ({ block: `b${i}`, chars: b.length })),
  };
}

/** 발산된 후보(컨셉 3안, 인물 성격, 비밀, 반전·결말) 중 최적 안을 자동 선별하는 지시 조립 */
export function selectMessages(
  inputs: Partial<StageValues>,
  items: { id: string; label: string; options: string[]; allowEmpty?: boolean }[],
  opts: { context?: unknown; direction?: string } = {},
): Assembled {
  const blocks = [
    `# 승인한 단계\n${render(inputs) || "(아직 없음)"}`,
    opts.context !== undefined ? `# 현재 단계 맥락\n${JSON.stringify(opts.context, null, 1)}` : "",
    opts.direction?.trim() ? `# 작가의 방향 (가장 앞선다)\n${opts.direction.trim()}` : "",
    `# 선별할 후보 목록\n${JSON.stringify(items, null, 1)}`,
    `${taskText(SELECT_TASK)}\n\n과업: ${SELECT_TASK}`,
  ].filter(Boolean);
  return {
    messages: [
      { role: "system", content: DRAFT_SYSTEM },
      { role: "user", content: blocks.join("\n\n") },
    ],
    refs: {},
    meta: blocks.map((b, i) => ({ block: `b${i}`, chars: b.length })),
  };
}

/** 다시 만들 자리를 가린 값. 다른 칸(뼈대, 살린 항목)은 맥락으로 남기되 버린 안의 내용은 보여 주지 않는다 (사용자 결정 2026-11-20) */
function maskItems(value: unknown, keys: string[]): unknown {
  const v = clone(obj(value));
  for (const k of keys) {
    const [f, i] = k.split(":");
    if (i === undefined) v[f!] = `(다시 만들 자리: ${k})`;
    else if (Array.isArray(v[f!])) (v[f!] as unknown[])[Number(i)] = `(다시 만들 자리: ${k})`;
  }
  return v;
}

/** 버린 안을 한 줄로 줄인다. 무엇을 피할지만 알리고, 고쳐 쓸 거리는 주지 않는다 */
function brief(x: unknown): string {
  const cut = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n)}…` : s);
  if (typeof x === "string") return cut(x);
  const o = obj(x);
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  if (s("label")) return `질문 '${s("label")}'의 후보: ${cut((Array.isArray(o.options) ? (o.options as unknown[]).map(String) : []).join(" / "), 120)}`;
  if (s("name")) return `${s("name")}: ${cut(s("summary"))}`;
  if (s("character")) return `${s("character")}의 예시 (장면과 대사)`;
  if (s("owner")) return `${s("owner")}의 숨기는 사실 '${s("attr")}': ${cut(s("text"))}`;
  if (s("from")) return `${s("from")} → ${s("to")}의 호칭`;
  if (s("a")) return `${s("a")}–${s("b")}: ${cut(s("text"))}`;
  if (s("phrase")) return s("phrase");
  if (s("title") || s("text")) return `${s("title")}${s("title") && s("text") ? ": " : ""}${cut(s("text"))}`;
  return cut(JSON.stringify(x));
}

/** 항목 단위 다시 뽑기 지시. 그 부분의 규칙을 그대로 싣고, 살린 항목은 그대로, 다시 만들 항목은 버린 안 한 줄로만 보여 준다 */
export function redoMessages(
  stage: StageId,
  part: string,
  inputs: Partial<StageValues>,
  current: unknown,
  keys: string[],
  opts: { direction?: string; chat?: ChatTurn[]; voicePreset?: string } = {},
): Assembled {
  const items = itemsOf(stage, part, current);
  const show = (pred: (k: string) => boolean) =>
    items.filter((x) => pred(x.key)).map((x) => `- ${x.key}: ${JSON.stringify(x.value)}`).join("\n") || "(없음)";
  const preset = stage === "style" ? voicePreset(opts.voicePreset) : undefined;
  const blocks = [
    `# 승인한 단계\n${render(inputs) || "(아직 없음)"}`,
    // 다시 만들 항목의 지금 값은 보여 주지 않는다. 보여 주면 모델이 새로 만들지 않고 고쳐 쓴다 (사용자 결정 2026-11-20)
    `# 이 단계의 지금 값 (다시 만들 자리는 가렸다)\n${JSON.stringify(maskItems(current, keys), null, 1)}`,
    opts.chat?.length ? `# 작가와 나눈 대화 (합의한 것을 따른다. 작가의 말이 AI의 말보다 앞선다)\n${transcript(opts.chat)}` : "",
    opts.direction?.trim() ? `# 작가의 방향 (가장 앞선다)\n${opts.direction.trim()}` : "",
    preset ? `# 문체 예문 (이 어조와 호흡에 맞춰 예시 장면과 대사를 쓴다)\n${preset.sample}` : "",
    `# 이 단계의 규칙과 항목의 모양 (답의 형식은 맨 아래 과업을 따른다)\n${taskText(draftTask(stage, part), false)}`,
    `# 작가가 살린 항목 (바꾸지 않는다)\n${show((k) => !keys.includes(k))}\n\n# 버린 안 (작가가 버린 것. 이것과 다른 것을 새로 만든다)\n${items.filter((x) => keys.includes(x.key)).map((x) => `- ${x.key}: ${brief(x.value)}`).join("\n")}`,
    `${taskText(REDO_TASK)}\n\n다시 만들 키: ${keys.join(", ")}\n과업: ${REDO_TASK}`,
  ].filter(Boolean);
  return {
    messages: [
      { role: "system", content: DRAFT_SYSTEM },
      { role: "user", content: blocks.join("\n\n") },
    ],
    refs: {},
    meta: blocks.map((b, i) => ({ block: `b${i}`, chars: b.length })),
  };
}

/**
 * 단계 대화 (사용자 결정 2026-11-18: 말만 주고받는다). 승인한 단계와 이 단계의 지금 값(작가가 고치는 중인 값)을 싣고,
 * 지난 대화는 차례대로 주고받은 메시지로 싣는다
 */
export function chatMessages(stage: StageId, inputs: Partial<StageValues>, current: unknown, chat: ChatTurn[], message: string): Assembled {
  const context = [
    `# 승인한 단계\n${render(inputs) || "(아직 없음)"}`,
    `# 지금 이야기하는 단계: ${STAGE_LABEL[stage]}\n${current === undefined ? "(아직 만들지 않았다)" : JSON.stringify(current, null, 1)}`,
    taskText(CHAT_TASK),
  ].join("\n\n");
  return {
    messages: [
      { role: "system", content: DRAFT_SYSTEM },
      { role: "user", content: context },
      { role: "assistant", content: "알겠습니다. 말씀하세요." },
      ...chat.map((t) => ({ role: t.role === "author" ? ("user" as const) : ("assistant" as const), content: t.text })),
      { role: "user", content: `${message}\n\n과업: ${CHAT_TASK}` },
    ],
    refs: {},
    meta: [
      { block: "context", chars: context.length },
      { block: "chat", chars: chat.reduce((n, t) => n + t.text.length, 0) },
    ],
  };
}

/**
 * 생성 결과의 후보 순서를 섞는다. 모델은 첫 번째 후보에 가장 먼저 떠오른 생각을 두기 쉬워,
 * 작가가 첫 번째를 고르는 버릇이 그 생각으로 돌아가게 만든다 (4단계 검증, 사용자 결정 2026-11-16).
 */
export function shufflePicks(raw: Record<string, unknown>, rand: () => number = Math.random): Record<string, unknown> {
  if (!Array.isArray(raw.picks)) return raw;
  const picks = raw.picks.map((p) => {
    if (!p || typeof p !== "object" || !Array.isArray((p as Raw).options)) return p;
    const options = [...((p as Raw).options as unknown[])];
    for (let i = options.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [options[i], options[j]] = [options[j], options[i]];
    }
    return { ...(p as Raw), options };
  });
  return { ...raw, picks };
}
