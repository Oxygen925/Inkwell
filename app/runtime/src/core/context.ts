// 컨텍스트 조립 (2부). 구역 순서는 static → slow(요약) → history(직전 장면) → volatile.
// 블록마다 우선순위와 필수 여부가 있고, 토큰 예산(한도 − 출력 몫 − 여유)을 넘으면 낮은 블록부터 줄이거나 뺀다 (2부 6절).
// 토큰은 글자 수 × 계수로 어림한다. 계수는 실제 사용량으로 보정한다.

import type { Bible } from "./bible.ts";
import { StopError } from "./llm.ts";
import { reAddTags } from "./speech.ts";
import { clockOf, knownTo, openThreads, type StateView, threadIdle, threadRefs } from "./state.ts";
import type { Work } from "./store.ts";
import type { AssemblyCheckpoint, AssemblyMeta, CountNote, Fact, Id, Node, NodeId, SceneContract, Summary } from "./types.ts";
import { hash } from "./util.ts";

export interface Ctx {
  work: Work;
  bible: Bible;
  view: StateView;
  path: Node[];
  summaries: Summary[];
  /** 계약 없는 장면을 같은 자리에서 다시 쓸 때의 원본 본문 */
  original?: string;
  /** 글자당 토큰. 장면 시작 때 정한다 (보정값은 다음 장면부터) */
  coef?: number;
}

export interface Assembled {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  /** 번호 → id */
  refs: Record<string, Id>;
  /** 블록별 글자 수와 뺀 항목 수 */
  meta: { block: string; chars: number; dropped?: number }[];
  /** 집필에 들어간 사실. 검수가 그대로 받는다 (3부 6.2절) */
  facts?: Fact[];
  /** 조립 기록 */
  assembly?: AssemblyMeta;
  /** 한도 초과로 거절되면 예산을 줄여 다시 조립한다 (2부 6.5절) */
  reassemble?: (factor: number) => Assembled;
}

export function nameOf(view: StateView, id: Id | undefined): string {
  if (!id) return "?";
  return view.entities.get(id)?.name ?? id;
}

export function factLine(view: StateView, f: Fact, num?: string): string {
  const who = nameOf(view, f.subject);
  const n = num ? `[${num}] ` : "";
  if (f.standing === "claim") return `${n}${f.speaker ? nameOf(view, f.speaker) : "누군가"}의 말: ${who} · ${f.attr}: ${f.value} (확인되지 않음)`;
  const tag = f.origin === "author" ? "" : f.origin === "approved" ? " (승인)" : " (추출)";
  return `${n}${who} · ${f.attr}: ${f.value}${tag}`;
}

const coefOf = (ctx: Ctx) => ctx.coef ?? ctx.work.tokensPerChar();
export const tokens = (chars: number, coef: number) => Math.ceil(chars * coef);

// ────────────────────────────────────────── 블록과 예산

type Zone = "static" | "slow" | "history" | "volatile";
interface Block {
  id: string;
  zone: Zone;
  role: "system" | "user";
  /** 높을수록 늦게 줄인다 */
  priority: number;
  required?: boolean;
  text: string;
  /** 줄이기: 글자 상한을 받아 줄인 글과 뺀 항목 수 */
  fit?: (maxChars: number) => { text: string; dropped: number };
}

function assemble(ctx: Ctx, blocks: Block[], output: number, factor = 1, extra: Partial<AssemblyMeta> = {}): { messages: Assembled["messages"]; assembly: AssemblyMeta } {
  const b = ctx.work.config.budget;
  const coef = coefOf(ctx);
  const budget = Math.floor((b.contextLimit * (1 - b.margin) - output) * factor);
  const warnings: string[] = [...(extra.warnings ?? [])];
  const rec = blocks.map((x) => ({ block: x, text: x.text, kept: !!x.text, why: undefined as string | undefined, dropped: 0 }));
  const total = () => rec.reduce((s, r) => s + (r.kept ? tokens(r.text.length + 2, coef) : 0), 0);
  let over = total() - budget;
  if (over > 0) {
    for (const r of [...rec].filter((x) => x.kept && !x.block.required).sort((a, z) => a.block.priority - z.block.priority)) {
      if (over <= 0) break;
      const have = tokens(r.text.length, coef);
      const want = Math.floor((have - over) / coef);
      if (r.block.fit && want > 200) {
        const f = r.block.fit(want);
        r.text = f.text;
        r.dropped = f.dropped;
        r.why = `예산 초과로 줄임 (${have}→${tokens(f.text.length, coef)} 토큰)`;
      } else {
        r.kept = false;
        r.why = `예산 초과로 뺌 (${have} 토큰)`;
      }
      over = total() - budget;
    }
    // 필수 블록만으로 넘치면 조립 실패 (2부 3절). 넘친 블록을 알린다
    if (over > 0) {
      const req = rec.filter((r) => r.kept && r.block.required).map((r) => `${r.block.id} ${tokens(r.text.length, coef)}`);
      throw new StopError("overflow", `필수 블록만으로 예산 ${budget} 토큰을 ${over} 토큰 넘습니다 (${req.join(", ")})`);
    }
  }
  const join = (role: Block["role"]) => rec.filter((r) => r.kept && r.block.role === role && r.text).map((r) => r.text).join("\n\n");
  const system = join("system");
  const user = join("user");
  const slow = rec.filter((r) => r.kept && (r.block.zone === "static" || r.block.zone === "slow")).map((r) => r.text).join("\n\n");
  const assembly: AssemblyMeta = {
    blocks: rec.filter((r) => r.block.text).map((r) => ({ id: r.block.id, zone: r.block.zone, kept: r.kept, tokens: tokens(r.text.length, coef), why: r.why, dropped: r.dropped || undefined })),
    zoneHash: hash(slow),
    budget,
    estimate: total(),
    coefficient: coef,
    warnings,
    window: extra.window,
    stateAt: extra.stateAt,
  };
  const messages: Assembled["messages"] = [];
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: user });
  return { messages, assembly };
}

/** 줄 단위 목록을 앞(오래된 것)부터 빼서 맞춘다 */
const fitLines = (head: string, lines: string[], fromEnd = false) => (max: number) => {
  const out = [...lines];
  let dropped = 0;
  while (out.length && `${head}\n${out.join("\n")}`.length > max) {
    if (fromEnd) out.pop();
    else out.shift();
    dropped++;
  }
  return { text: out.length ? `${head}\n${out.join("\n")}` : "", dropped };
};

// ────────────────────────────────────────── 구역별 내용

/** static 구역: 공통 지시, 세계 규칙, 문체 예문, 주요 인물 설정 (2부 4.1절) */
function staticBlock(ctx: Ctx, opts: { numberRules?: Record<string, Id>; voice?: boolean; majors?: boolean } = {}): string {
  const { bible, view } = ctx;
  const parts: string[] = [];
  if (bible.instructions) parts.push(`# 작품 공통 지시\n${bible.instructions.trim()}`);
  if (bible.rules.length) {
    parts.push(
      `# 세계 규칙\n${bible.rules
        .map((r, i) => {
          if (opts.numberRules) {
            opts.numberRules[`w${i + 1}`] = r.id;
            return `- [w${i + 1}] ${r.text}`;
          }
          return `- ${r.text}`;
        })
        .join("\n")}`,
    );
  }
  if (opts.voice !== false && bible.voice.trim()) parts.push(`# 문체 예문 (이 문체를 따른다)\n${bible.voice.trim()}`);
  if (opts.majors !== false) {
    // 캐시 앞부분이므로 bible의 작가 설정 가운데 잘 바뀌지 않는 것만 쓴다.
    // 상태 범주와, 승인·추출로 바뀌어 현행이 아닌 작가 사실은 장면 사실 쪽으로 간다
    const majors = bible.entities.filter((e) => e.major);
    for (const e of majors) {
      const notes = bible.notes.filter((n) => n.entity === e.id && !n.audience).map((n) => n.text);
      const facts = view.facts.filter((f) => f.subject === e.id && inStatic(ctx, f));
      const ex = bible.examples[e.id] ?? [];
      parts.push(
        [
          `# 주요 인물: ${e.name}${e.aliases.length ? ` (${e.aliases.join(", ")})` : ""}`,
          ...notes,
          ...facts.map((f) => `- ${f.attr}: ${f.value}`),
          ex.length ? `예시 대사:\n${ex.map((x) => `- ${x}`).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
  }
  return parts.join("\n\n");
}

/** static 구역에 들어가는 사실: 주요 인물의 작가 설정 가운데 현행이고 상태 범주가 아닌 것 */
function inStatic(ctx: Ctx, f: Fact): boolean {
  return f.origin === "author" && !f.audience && f.category !== "state" && !!ctx.bible.entities.find((e) => e.id === f.subject)?.major;
}

/** 원문 창: 직전 장면. 화자 표식을 다시 붙인다 (7부 4.3절) */
function history(ctx: Ctx): { text: string; node?: Node } {
  const last = [...ctx.path].reverse().find((n) => n.body);
  if (!last) return { text: "" };
  return { text: reAddTags(last.body!, last.speech), node: last };
}

type Entry = AssemblyCheckpoint["entries"][number];

/**
 * 요약 구역 (4부 6.2절, 계단식 창). 체크포인트의 항목을 그대로 두고 뒤에 장면 요약을 붙인다.
 * 위 계단(summaryUpper)을 넘으면 오래된 닫힌 챕터부터 챕터 요약으로 바꾸고, 아래 계단(summaryLower)까지 줄인 뒤 새 체크포인트를 남긴다.
 * 그래서 계단을 넘기 전까지는 이 구역의 글이 앞부분을 바꾸지 않고 늘어나기만 한다 (프롬프트 캐시).
 */
export function summaryZone(ctx: Ctx, windowNode?: Id, opts: { persist?: boolean } = {}): { text: string; dropped: number; chapters: number; warnings: string[] } {
  const b = ctx.work.config.budget;
  const scenes = ctx.path.filter((n) => n.body && n.id !== windowNode);
  const index = new Map(ctx.path.filter((n) => n.body).map((n, i) => [n.id, i]));
  const sceneSum = new Map<Id, Summary>();
  const chapterSum = new Map<Id, Summary>();
  for (const s of ctx.summaries) (s.level === "chapter" ? chapterSum : sceneSum).set(s.node, s);
  const warnings: string[] = [];
  const render = (e: Entry): string => {
    if (e.kind === "chapter") {
      const s = chapterSum.get(e.node);
      if (s?.stale) warnings.push(`챕터 ${e.chapter} 요약은 고친 장면이 반영되지 않은 옛 요약이다`);
      return `- [챕터 ${e.chapter} 요약] ${s?.text ?? "(요약 없음)"}`;
    }
    const s = sceneSum.get(e.node);
    const p = ctx.view.presences.get(e.node);
    const cast = p?.cast.length ? ` (출연: ${p.cast.map((c) => nameOf(ctx.view, c)).join(", ")})` : "";
    return `- 장면 ${(index.get(e.node) ?? 0) + 1}${cast}: ${s?.text ?? "(요약 없음)"}`;
  };
  const sceneIds = new Set(scenes.map((n) => n.id));
  // 경로 위의 가장 나중 체크포인트. 항목이 모두 경로에 있고 bible이 같아야 쓴다
  const cp = ctx.work
    .checkpoints()
    .filter((c) => sceneIds.has(c.node) && c.bible === ctx.bible.hash && c.entries.every((e) => index.has(e.node)))
    .sort((a, z) => index.get(a.node)! - index.get(z.node)!)
    .pop();
  let entries: Entry[] = cp ? [...cp.entries] : [];
  let coef = cp?.coefficient ?? coefOf(ctx);
  const start = cp ? scenes.findIndex((n) => n.id === cp.node) + 1 : 0;
  let chapters = 0;
  let dropped = 0;
  const size = () => tokens(entries.map(render).join("\n").length, coef);
  for (const n of scenes.slice(start)) {
    entries.push({ kind: "scene", node: n.id });
    if (size() <= b.summaryUpper) continue;
    // 계단을 넘었다: 아래 계단까지 줄인다
    coef = coefOf(ctx);
    while (size() > b.summaryLower) {
      const closer = entries.find((e) => e.kind === "scene" && chapterSum.has(e.node));
      if (!closer) break;
      const ch = ctx.path.find((x) => x.id === closer.node)?.chapter;
      const first = entries.findIndex((e) => e.kind === "scene" && ctx.path.find((x) => x.id === e.node)?.chapter === ch);
      const last = entries.indexOf(closer);
      entries = [...entries.slice(0, first), { kind: "chapter", node: closer.node, chapter: ch }, ...entries.slice(last + 1)];
      chapters++;
    }
    while (size() > b.summaryLower && entries.length > 1) {
      entries.shift();
      dropped++;
    }
    if (opts.persist && !ctx.work.checkpoints().some((c) => c.node === n.id && c.bible === ctx.bible.hash)) {
      ctx.work.addCheckpoint({ node: n.id, entries, coefficient: coef, bible: ctx.bible.hash, at: new Date().toISOString() });
    }
  }
  const lines = entries.map(render);
  return { text: lines.length ? `# 지난 이야기\n${lines.join("\n")}` : "", dropped, chapters, warnings: [...new Set(warnings)] };
}

/**
 * 장면 사실: 출연진·장소·항상 포함. 시점 인물이 모르는 것은 뺀다 (2부 5절).
 * 원문 창(직전 장면)에서 나온 사실은 본문에 보이므로 뺀다. 엔티티마다 factsPerEntity개까지
 */
function sceneFacts(ctx: Ctx, contract: SceneContract, windowNode?: NodeId): { facts: Fact[]; dropped: number } {
  const focus = new Set<Id>([...contract.cast, ...(contract.location ? [contract.location] : [])]);
  const per = ctx.work.config.budget.factsPerEntity;
  let facts = [...ctx.view.facts, ...ctx.view.claims].filter((f) => focus.has(f.subject) || (f.object && focus.has(f.object)) || f.always);
  facts = knownTo(ctx.view, facts, contract.pov);
  facts = facts.filter((f) => !windowNode || f.evidence?.node !== windowNode);
  // static에 있는 주요 인물 설정은 다시 넣지 않는다
  facts = facts.filter((f) => !inStatic(ctx, f));
  const rank = (f: Fact) => (f.always ? 0 : 4) + (f.standing === "claim" ? 2 : 0) + (f.origin === "author" ? 0 : 1);
  facts.sort((a, z) => rank(a) - rank(z));
  const count = new Map<Id, number>();
  const out: Fact[] = [];
  let dropped = 0;
  for (const f of facts) {
    const n = count.get(f.subject) ?? 0;
    if (n >= per && !f.always) {
      dropped++;
      continue;
    }
    count.set(f.subject, n + 1);
    out.push(f);
  }
  return { facts: out, dropped };
}

/**
 * 언급될 인물 (자리에 없음). 인물마다 설명 한 문단과 핵심 사실 몇 줄. 시점 인물이 모르는 것은 뺀다.
 * 주요 인물의 작가 설정은 static에 있으므로 승인·추출 사실만 더한다
 */
function mentionBlock(ctx: Ctx, contract: SceneContract): { text: string; facts: Fact[] } {
  const ids = (contract.mentions ?? []).filter((id) => !contract.cast.includes(id));
  if (!ids.length) return { text: "", facts: [] };
  const per = Math.min(6, ctx.work.config.budget.factsPerEntity);
  const all: Fact[] = [];
  const parts = ids.map((id) => {
    const e = ctx.view.entities.get(id);
    if (!e) return "";
    let facts = knownTo(ctx.view, ctx.view.facts.filter((f) => f.subject === id), contract.pov);
    facts = facts.filter((f) => !inStatic(ctx, f));
    // 고정 범주(특성·사건)를 먼저, 작가 설정을 먼저
    const rank = (f: Fact) => (f.category === "trait" || f.category === "event" ? 0 : 1) + (f.origin === "author" ? 0 : 2);
    facts = facts.sort((a, b) => rank(a) - rank(b)).slice(0, per);
    all.push(...facts);
    const note = e.major ? undefined : ctx.bible.notes.find((n) => n.entity === id && (!n.audience || (contract.pov && n.audience.includes(contract.pov))));
    return [`- ${e.name}${e.aliases.length ? ` (${e.aliases.join(", ")})` : ""}${e.major ? " · 주요 인물 설정 참고" : ""}`, note ? `  ${note.text}` : "", ...facts.map((f) => `  - ${f.attr}: ${f.value}`)]
      .filter(Boolean)
      .join("\n");
  });
  return { text: `# 언급될 인물 (이 장면에 나오지 않는다. 회상이나 대화 속에서만)\n${parts.filter(Boolean).join("\n")}`, facts: all };
}

function addressBlock(ctx: Ctx, cast: Id[], numbered?: Record<string, Id>): string {
  const rules = ctx.view.address.filter((a) => cast.includes(a.speaker) && cast.includes(a.listener));
  if (!rules.length) return "";
  return `# 호칭·말투\n${rules
    .map((a, i) => {
      const num = numbered ? `[a${i + 1}] ` : "";
      if (numbered) numbered[`a${i + 1}`] = a.id;
      return `- ${num}${nameOf(ctx.view, a.speaker)} → ${nameOf(ctx.view, a.listener)}: ${a.terms.join(", ")}${a.register ? `, ${a.register}` : ""}`;
    })
    .join("\n")}`;
}

/**
 * 설정 재주입 (2부 7절). 직전 몇 장면의 검수에서 voice.drift가 나온 출연 인물의 설명 문단, 예시 대사, 지목된 사실을 넣는다
 */
export function reinforceBlock(ctx: Ctx, cast: Id[]): { text: string; entities: Id[] } {
  const k = ctx.work.config.reinforce.scenes;
  const max = ctx.work.config.reinforce.maxChars;
  const scenes = ctx.path.filter((n) => n.body).map((n) => n.sameAs ?? n.id);
  const recent = new Set(scenes.slice(Math.max(0, scenes.length - k)));
  const notes = ctx.work.reinforceNotes().filter((r) => recent.has(r.node) && cast.includes(r.entity));
  if (!notes.length) return { text: "", entities: [] };
  const byEntity = new Map<Id, typeof notes>();
  for (const n of notes) byEntity.set(n.entity, [...(byEntity.get(n.entity) ?? []), n]);
  const parts: string[] = [];
  for (const [id, list] of byEntity) {
    const e = ctx.view.entities.get(id);
    if (!e) continue;
    const note = ctx.bible.notes.find((x) => x.entity === id && !x.audience);
    const ex = (ctx.bible.examples[id] ?? []).slice(0, 4);
    const factIds = new Set(list.flatMap((x) => x.facts ?? []));
    const facts = ctx.view.facts.filter((f) => factIds.has(f.id) || (f.subject === id && (f.category === "trait") && f.origin !== "extracted")).slice(0, 4);
    const drift = list[list.length - 1]!.finding;
    parts.push(
      [
        `- ${e.name}: 앞 장면에서 설정과 다르게 말했다${drift.quote ? ` ("${drift.quote.slice(0, 60)}")` : ""}`,
        note ? `  ${note.text}` : "",
        ...facts.map((f) => `  - ${f.attr}: ${f.value}`),
        ex.length ? `  예시 대사: ${ex.join(" / ")}` : "",
      ].filter(Boolean).join("\n"),
    );
  }
  let text = `# 인물 설정 다시 보기 (말투가 설정에서 벗어나지 않게)\n${parts.join("\n")}`;
  if (text.length > max) text = `${text.slice(0, max - 1)}…`;
  return { text, entities: [...byEntity.keys()] };
}

function contractBlock(ctx: Ctx, c: SceneContract): string {
  const v = ctx.view;
  const refs = new Map(threadRefs(v).map((t) => [t.thread.id, t]));
  return [
    "# 장면 계약",
    `요지: ${c.gist}`,
    `출연: ${c.cast.map((id) => nameOf(v, id)).join(", ")}${c.introduces.length ? ` / 새 인물: ${c.introduces.join(", ")}` : ""}`,
    c.pov ? `시점 인물: ${nameOf(v, c.pov)}` : "",
    c.location ? `장소: ${nameOf(v, c.location)}` : "",
    c.mentions?.length ? `언급만 되는 인물: ${c.mentions.map((id) => nameOf(v, id)).join(", ")}` : "",
    c.time ? `시간: ${TIME_TEXT[c.time.relation]}${c.time.label ? ` (${c.time.label})` : ""}` : "",
    c.threads?.move.length ? `움직일 줄기: ${c.threads.move.map((id) => { const t = refs.get(id); return t ? `[${t.ref}] ${t.thread.description}` : id; }).join(" / ")}` : "",
    `반드시 일어날 일:\n${c.must.map((m) => `- [${m.id}] ${m.text}`).join("\n")}`,
    c.mustNot.length ? `일어나면 안 되는 일:\n${c.mustNot.map((m) => `- [${m.id}] ${m.text}`).join("\n")}` : "",
    `길이: ${c.length.min}~${c.length.max}자, 목표 ${c.length.target}자`,
  ]
    .filter(Boolean)
    .join("\n");
}

const TIME_TEXT = { same: "직전 장면과 같은 때", later: "직전 장면보다 뒤", earlier: "직전 장면보다 앞 (회상)", unknown: "정하지 않음" } as const;

/** 이야기 시점 블록 */
function clockBlock(ctx: Ctx): string {
  const c = clockOf(ctx.view, ctx.path);
  if (ctx.view.moments.length <= 1 && !c.last) return "";
  return `# 이야기 시점\n직전 장면: ${c.moment.label}${c.flashback ? " (회상 중. 이야기의 현재는 그보다 뒤다)" : ""}\n지금까지 (이야기 순서): ${ctx.view.moments.map((m) => m.label).join(" → ")}`;
}

/** 열린 줄기. 기획은 모두, 집필은 계약이 움직일 줄기만 */
function threadBlock(ctx: Ctx, only?: Id[]): string {
  const warn = ctx.work.config.threads.idleWarn;
  const list = threadRefs(ctx.view).filter((t) => (t.thread.status === "open" || t.thread.status === "advanced") && (!only || only.includes(t.thread.id)));
  if (!list.length) return "";
  return `# ${only ? "이 장면에서 움직일 줄기" : "열린 이야기 줄기"}\n${list
    .map((t) => {
      const idle = threadIdle(ctx.path, t.thread);
      return `- [${t.ref}] ${t.thread.description}${t.thread.status === "advanced" ? " (진행 중)" : ""}${!only && idle >= warn ? ` · ${idle}장면째 그대로` : ""}`;
    })
    .join("\n")}`;
}

/** 문체 교정 지침 (7부 9.3절). 경로의 검출 집계에서 계산한다 */
const GUIDE_TEXT: Record<string, string> = {
  "style.translationese/~에 대해": "'~에 대해'는 목적어나 서술어로 풀어 쓴다.",
  "style.translationese/그녀": "'그녀' 대신 이름을 쓰거나 주어를 생략한다.",
  "style.translationese/~로부터": "'~로부터'는 '~에게서', '~에서'로 쓴다.",
  "style.translationese/~에 의해": "'~에 의해' 피동문을 능동문으로 바꿔 쓴다.",
  "style.translationese/~을 가지다": "'관심을 가지다' 같은 표현 대신 동사로 쓴다.",
  "style.translationese/~지 않을 수 없었다": "'~지 않을 수 없었다' 이중 부정을 쓰지 않는다.",
  "style.pronoun/대명사 밀도": "'그', '그녀' 대신 이름을 쓰거나 주어를 생략한다.",
  "style.passive/이중 피동": "'되어지다', '보여지다' 같은 이중 피동을 쓰지 않는다.",
  "style.passive.loose/-지게 되다": "'-지게 되다'를 줄이고 능동으로 쓴다.",
  "style.repeat/최근 본문 반복": "앞 장면에서 쓴 문장을 되풀이하지 않는다.",
  "style.paragraph/대사 단독 문단": "대사를 늘 따로 한 문단에 두지 않는다. 행동이나 관찰과 대사를 한 문단에 함께 쓰는 곳을 늘린다.",
  "style.tell/강조": "이미 보여 준 단서나 숫자를 다시 세워 힘주지 않는다. 힘주는 문장은 한 장면에 한두 곳만 둔다.",
  "style.tell/정보": "장면에 필요한 정보만 드러낸다. 같은 배경 묘사를 되풀이하지 않는다.",
  "style.tell/설명": "인물의 말과 행동, 단서의 뜻을 화자가 풀어 해석하지 않는다. 짐작은 독자에게 맡긴다.",
  "style.paragraph/서술 문단 길이 고름": "서술 문단을 2~4문장으로 고르게 맞추지 않는다. 한 문장 문단과 긴 문단을 섞는다.",
};

export function styleGuides(ctx: Ctx): string[] {
  const cfg = ctx.work.config.style;
  if (!cfg.enabled) return [];
  const byNode = new Map<Id, CountNote>();
  for (const n of ctx.work.countNotes()) byNode.set(n.node, n);
  const recorded = ctx.path.map((n) => byNode.get(n.id)).filter((x): x is CountNote => !!x);
  const on = new Map<string, number>();
  const terms = new Map<string, Set<string>>();
  for (let i = 0; i < recorded.length; i++) {
    const win = recorded.slice(Math.max(0, i - cfg.window + 1), i + 1);
    const keys = new Set(win.flatMap((n) => Object.keys(n.counts)));
    for (const k of keys) {
      const sum = win.reduce((s, n) => s + (n.counts[k] ?? 0), 0);
      if (sum >= cfg.threshold) on.set(k, sum);
    }
    for (const k of [...on.keys()]) {
      const tail = recorded.slice(Math.max(0, i - cfg.offAfter + 1), i + 1);
      if (tail.length >= cfg.offAfter && tail.every((n) => !n.counts[k])) on.delete(k);
    }
    for (const [k, list] of Object.entries(recorded[i]!.terms ?? {})) for (const t of list) {
      if (!terms.has(k)) terms.set(k, new Set());
      terms.get(k)!.add(t);
    }
  }
  const sorted = [...on.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, cfg.maxGuides);
  const out = sorted.map(([k]) => {
    if (k.startsWith("style.banned")) return `다음 표현을 쓰지 않는다: ${[...(terms.get(k) ?? [])].slice(0, 8).join(", ")}`;
    return GUIDE_TEXT[k] ?? `문체 지적이 되풀이되었다: ${k}`;
  });
  // 경로에서 가장 최근에 닫힌 챕터의 문체 판정 (7부 7.5절 → 9절). 본문 노드로 맞춘다 (편집 뒤 다시 붙은 경로 포함)
  const onPath = new Set(ctx.path.map((n) => n.sameAs ?? n.id));
  const judge = ctx.work.judgeNotes().filter((j) => onPath.has(j.node)).pop();
  for (const f of judge?.findings ?? []) {
    if (out.length >= cfg.maxGuides) break;
    const label = JUDGE_TEXT[f.rule] ?? f.message;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

const JUDGE_TEXT: Record<string, string> = {
  "style.judge.voice": "문체 예문의 어조, 문장 길이, 서술 거리를 따른다.",
  "style.judge.translationese": "번역투 표현을 쓰지 않는다.",
  "style.judge.cliche": "상투적인 표현 대신 구체적인 묘사를 쓴다.",
  "style.judge.rhythm": "문장 길이와 끝맺음을 단조롭게 반복하지 않는다.",
  "style.judge.overwrought": "수식을 줄인다.",
  "style.judge.connective": "접속사를 줄인다.",
  "style.judge.nominal": "명사화와 형식명사를 줄이고 동사로 쓴다.",
};

const TAG_RULE = `대사(큰따옴표)마다 여는 따옴표 바로 앞에 화자 표식을 붙인다. 형식은 [[화자>청자]]이다.
- 이름은 출연진에 적힌 이름을 그대로 쓴다. 청자가 여럿이면 쉼표로 잇고, 모두에게 하는 말이면 '모두', 혼잣말이면 '혼잣말'이라고 쓴다.
- 예: [[화자 이름>청자 이름]] "대사"
- 표식 말고는 다른 메타 표기를 쓰지 않는다.`;

/**
 * 하네스 기본 집필 지시 (2026-11-16 실사용 조정, 사용자 결정). 작품과 상관없이 모든 집필 과업에 붙는다.
 * 작품마다 다른 것은 bible/instructions.md에 둔다. 작가 지시가 이것과 다르면 작가 지시가 앞선다
 */
export const WRITING_RULES = `# 기본 집필 원칙 (작가 지시와 다르면 작가 지시를 따른다)
문장과 낱말
- 긴 문장과 짧은 문장을 섞는다. 짧은 문장은 힘을 줄 곳에만 쓰고, 서너 개를 연달아 늘어놓지 않는다.
- 같은 짜임의 문장(예: '달라진 건 ~였다')을 가까이에서 되풀이하지 않는다.
- 그 장르의 독자에게 익숙한 보통 말을 쓴다. 어려운 한자어나 전문 용어는 인물이 그 말을 쓸 사람이 아니면 쉬운 말로 바꾼다. 다만 흔히 쓰는 한자어와 외래어를 고유어로 바꾸거나, 고유어를 이어 붙인 낯선 말을 지어내지 않는다.
- 숫자는 아라비아 숫자로 쓴다. 시각(6시), 날짜(11월 3일), 나이(26살), 기간(2년), 거리와 수량(300미터, 150명)이 해당한다. '한두 번', '두 사람', '하나'처럼 굳어진 말과 '첫 번째' 같은 서수만 한글로 쓴다.
반복과 설정
- 인물의 버릇이나 같은 반응은 한 장면에 한두 번만 쓴다. 같은 질문과 같은 회피를 되풀이해 강조하지 않는다. 강조가 필요하면 반복 대신 한 번의 변화(말투가 바뀌거나, 태도가 무너지거나, 새 정보가 나오는 순간)로 보여 준다.
- 세계 규칙과 사실 목록의 문장을 본문에 설명으로 옮기지 않는다. 설정은 사건과 행동, 대사 속에서 드러낸다.
- 인물의 예시 대사와 행동 예시는 말투와 성격의 기준일 뿐이다. 그 문장을 본문에 그대로 쓰지 않는다.
강조와 설명
- 힘주는 문장은 한 장면에 한두 곳만 쓴다. 한 줄 문단으로 의미를 세우기, 같은 단서나 숫자를 되풀이해 짚기, '~가 아니라 ~였다' 같은 대비가 여기에 든다.
- 인물의 말과 행동, 단서의 뜻을 화자가 풀어 해석하지 않는다. 독자가 알아챌 수 있는 것은 보여 주기만 하고 짐작은 독자에게 맡긴다.
- 한 장면에서 모든 것을 알려 주려 하지 않는다. 장면에 필요한 정보만 드러내고 나머지는 남겨 둔다.
- 앞에서 이미 보여 준 배경(날씨, 장소의 모습 등)을 장면마다 다시 묘사하지 않는다. 달라졌을 때만 쓴다.
문단 구성
- 문단 길이를 섞는다. 한 문장짜리 문단, 대여섯 문장 이상 이어지는 긴 문단, 그 사이를 장면에 맞게 둔다.
- 대사를 늘 따로 한 문단에 두지 않는다. 인물의 행동이나 관찰과 대사를 한 문단에 함께 쓰기도 한다. 이때도 대사 앞에 화자 표식을 붙인다.
- 대사마다 반응 문단을 붙이지 않는다. 대사가 서술 없이 몇 번 바로 오가기도 한다.
- 문단의 끝을 늘 관찰이나 여운 문장으로 맺지 않는다.`;

// ────────────────────────────────────────── 과업별 조립

/** 집필 계열의 공통 메시지 (write, continue, regenerate, rewrite) */
export function writeMessages(ctx: Ctx, contract: SceneContract, opts: { avoid?: string[]; factor?: number } = {}): Assembled {
  const hist = history(ctx);
  const sum = summaryZone(ctx, hist.node?.id, { persist: true });
  const sf = sceneFacts(ctx, contract, hist.node?.id);
  const mb = mentionBlock(ctx, contract);
  const rb = reinforceBlock(ctx, contract.cast);
  const guides = styleGuides(ctx);
  // 첫 장면은 독자가 이 세계와 인물을 처음 만나는 자리다. 설명을 줄이라는 기본 원칙에 밀려 도입이 빠지지 않게 범위를 정해 준다 (2026-11-20)
  const where = hist.text
    ? "직전 장면에 바로 이어지게 쓴다."
    : "이야기의 첫 장면으로 쓴다. 독자는 이 세계와 인물을 처음 만난다. 사건으로 들어가기 전에 시점 인물이 누구이고 어디에 있으며 무엇을 원하거나 무엇에 막혀 있는지, 이 장면을 따라가는 데 필요한 세계의 규칙 한두 가지를 인물의 행동과 감각, 주변의 반응 속에서 세운다. 설정을 목록처럼 늘어놓지는 않지만, 독자가 따라오는 데 필요한 것은 빼지 않는다. 이 장면에서는 이것이 '설명을 줄인다'는 기본 원칙보다 앞선다.";
  const task = ctx.original
    ? `장면 계약대로, 아래 '원래 장면'과 같은 자리에서 같은 사건을 다른 버전으로 쓴다. 원래 장면의 문장을 옮기지 않는다. 원래 장면 뒤에 일어날 일은 쓰지 않는다. ${where}`
    : `장면 계약대로 다음 장면 하나를 소설 본문으로 쓴다. ${where}`;
  const factLines = sf.facts.map((f) => `- ${factLine(ctx.view, f)}`);
  const sumLines = sum.text ? sum.text.split("\n").slice(1) : [];
  const blocks: Block[] = [
    { id: "static", zone: "static", role: "system", priority: 10, required: true, text: staticBlock(ctx) },
    { id: "summaries", zone: "slow", role: "user", priority: 3, text: sum.text, fit: fitLines("# 지난 이야기", sumLines) },
    { id: "history", zone: "history", role: "user", priority: 8, text: hist.text ? `# 직전 장면\n${hist.text}` : "", fit: (max) => ({ text: `# 직전 장면\n…${hist.text.slice(-(max - 12))}`, dropped: 0 }) },
    { id: "scene-facts", zone: "volatile", role: "user", priority: 6, text: factLines.length ? `# 이 장면에 필요한 사실\n${factLines.join("\n")}` : "", fit: fitLines("# 이 장면에 필요한 사실", factLines, true) },
    { id: "mentions", zone: "volatile", role: "user", priority: 5, text: mb.text },
    { id: "clock", zone: "volatile", role: "user", priority: 4, text: clockBlock(ctx) },
    { id: "threads", zone: "volatile", role: "user", priority: 4, text: threadBlock(ctx, contract.threads?.move ?? []) },
    { id: "address", zone: "volatile", role: "user", priority: 8, text: addressBlock(ctx, contract.cast) },
    { id: "reinforce", zone: "volatile", role: "user", priority: 7, text: rb.text },
    { id: "guides", zone: "volatile", role: "user", priority: 2, text: guides.length ? `# 문체 교정 지침\n${guides.map((g) => `- ${g}`).join("\n")}` : "" },
    { id: "contract", zone: "volatile", role: "user", priority: 10, required: true, text: contractBlock(ctx, contract) },
    { id: "original", zone: "volatile", role: "user", priority: 10, required: true, text: ctx.original ? `# 원래 장면 (같은 자리를 다시 쓴다)\n${ctx.original}` : "" },
    { id: "avoid", zone: "volatile", role: "user", priority: 10, required: true, text: opts.avoid?.length ? `# 피해야 할 것 (앞선 시도에서 나온 문제)\n${opts.avoid.map((a) => `- ${a}`).join("\n")}` : "" },
    { id: "task", zone: "volatile", role: "user", priority: 10, required: true, text: `# 과업\n과업: write\n${task} 제목, 설명, 메모 없이 본문만 쓴다.\n${TAG_RULE}\n\n${WRITING_RULES}` },
  ];
  const { messages, assembly } = assemble(ctx, blocks, ctx.work.config.budget.outputWrite, opts.factor ?? 1, {
    warnings: sum.warnings, window: hist.node?.id, stateAt: ctx.path[ctx.path.length - 1]?.id,
  });
  const facts = [...sf.facts, ...mb.facts.filter((f) => !sf.facts.some((x) => x.id === f.id))];
  const meta = assembly.blocks.map((b) => ({ block: b.id, chars: b.tokens, dropped: b.dropped }));
  return {
    messages, refs: {}, meta, facts, assembly,
    reassemble: (factor) => writeMessages(ctx, contract, { ...opts, factor: (opts.factor ?? 1) * factor }),
  };
}

/**
 * 기획에 싣는 아웃라인 (사용자 결정 2026-11-19: 지금 장까지만).
 * "# N장" 머리로 나뉘어 있으면 지난 장과 지금 장은 그대로, 뒤 장은 제목만 싣는다. 장 머리가 없는 아웃라인(작가가 쓴 글)은 그대로 싣는다.
 * 반전과 결말(ending)은 마지막 장(이나 그 뒤)에서만 싣는다. 장 머리가 없으면 싣지 않는다
 */
export function outlineFor(outline: string, ending: string, chapter: string): string {
  const text = outline.replace(/\r\n?/g, "\n").trim();
  const cur = Number(chapter.replace(/\D/g, "")) || 1;
  const head = /^#\s*(\d+)\s*장/;
  const lines = text.split("\n");
  const nums = lines.map((l) => l.match(head)?.[1]).filter(Boolean).map(Number);
  if (!nums.length) return text;
  const out: string[] = [];
  let n = 0;
  for (const l of lines) {
    const m = l.match(head);
    if (m) {
      n = Number(m[1]);
      out.push(n > cur ? `${l} (뒤 장. 제목만)` : l);
      continue;
    }
    if (n <= cur) out.push(l);
  }
  const last = Math.max(...nums);
  const end = ending.trim();
  return [out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), cur >= last && end ? end : ""].filter(Boolean).join("\n\n");
}

/** 기획 (3부 4절). id 대신 이름으로 받아 코드가 되돌린다. 스레드는 번호(t3)로 지목한다 */
export function planMessages(ctx: Ctx, opts: { direction?: string; chapter: string; index: number; errors?: string[]; mustClose?: boolean; factor?: number }): Assembled {
  const { view } = ctx;
  const ents = [...view.entities.values()];
  const hist = history(ctx);
  const sum = summaryZone(ctx, hist.node?.id);
  const lastPresence = hist.node ? view.presences.get(hist.node.id) : undefined;
  const focus = new Set(lastPresence?.cast ?? ents.filter((e) => e.major).map((e) => e.id));
  const per = ctx.work.config.budget.factsPerEntity;
  const seen = new Map<Id, number>();
  // static에 이미 실린 주요 인물 설정은 세지 않는다. 세면 특성이 자리를 다 써서 비밀과 상태가 잘린다
  const facts = view.facts.filter((f) => focus.has(f.subject) && !inStatic(ctx, f) && (seen.set(f.subject, (seen.get(f.subject) ?? 0) + 1).get(f.subject)! <= per));
  const outline = outlineFor(ctx.work.outline(), ctx.work.ending(), opts.chapter);
  const rewrite = !!ctx.original;
  const refs: Record<string, Id> = {};
  for (const t of threadRefs(view)) refs[t.ref] = t.thread.id;
  const factLines = facts.map((f) => `- ${factLine(view, f)}`);
  const blocks: Block[] = [
    { id: "static", zone: "static", role: "system", priority: 10, required: true, text: staticBlock(ctx) },
    { id: "entities", zone: "volatile", role: "user", priority: 10, required: true, text: `# 등장할 수 있는 엔티티\n${ents.map((e) => `- ${e.name} (${e.kind}${e.aliases.length ? `, 별칭 ${e.aliases.join("/")}` : ""})`).join("\n")}` },
    // 다시 쓰기에서는 현재 상태·줄기·아웃라인을 넣지 않는다. 원래 장면 뒤의 일로 끌려가기 때문이다
    { id: "state", zone: "volatile", role: "user", priority: 5, text: facts.length && !rewrite ? `# 현재 상태 (일부)\n${factLines.join("\n")}` : "", fit: fitLines("# 현재 상태 (일부)", factLines, true) },
    { id: "threads", zone: "volatile", role: "user", priority: 6, text: rewrite ? "" : threadBlock(ctx) },
    { id: "clock", zone: "volatile", role: "user", priority: 6, text: rewrite ? "" : clockBlock(ctx) },
    { id: "summaries", zone: "slow", role: "user", priority: 3, text: sum.text },
    { id: "history", zone: "history", role: "user", priority: 8, text: hist.text ? `# 직전 장면\n${hist.text}` : "" },
    { id: "outline", zone: "volatile", role: "user", priority: 7, text: outline && !rewrite ? `# 아웃라인\n${outline}` : "" },
    { id: "original", zone: "volatile", role: "user", priority: 10, required: true, text: rewrite ? `# 원래 장면 (이 장면을 같은 자리에서 다시 쓴다)\n${ctx.original}` : "" },
    { id: "direction", zone: "volatile", role: "user", priority: 10, required: true, text: opts.direction ? `# 작가의 방향 메모\n${opts.direction}` : "" },
    { id: "errors", zone: "volatile", role: "user", priority: 10, required: true, text: opts.errors?.length ? `# 앞선 계약의 문제 (고쳐서 다시 낸다)\n${opts.errors.map((e) => `- ${e}`).join("\n")}` : "" },
    {
      id: "task", zone: "volatile", role: "user", priority: 10, required: true, text: `# 과업
과업: plan
${rewrite
  ? `위 '원래 장면'을 같은 자리에서 다시 쓰기 위한 계약을 JSON 하나로만 낸다. gist와 must는 원래 장면에서 실제로 일어난 핵심 사건으로 채운다. 원래 장면 뒤에 일어날 일은 넣지 않는다.`
  : `다음 장면의 계약을 JSON 하나로만 낸다. 지금은 ${opts.chapter}의 ${opts.index}번째 장면이다.`}
{
  "gist": "장면의 요지 한두 문장",
  "cast": ["출연 인물 이름. 위 목록의 이름을 그대로"],
  "pov": "시점 인물 이름 (cast 안에서)",
  "location": "장소 이름 (위 목록에 있으면) 또는 null",
  "mentions": ["이 장면에 나오지 않지만 회상이나 대화에서 언급될 인물 이름. 위 목록의 이름을 그대로. 없으면 빈 배열"],
  "introduces": ["처음 나오는 인물의 이름. 없으면 빈 배열"],
  "threads": ["이 장면에서 움직일 열린 줄기 번호(t1). 없으면 빈 배열"],
  "time": {"relation": "same|later|earlier (직전 장면 대비)", "label": "later·earlier면 시점 표지(예: 다음 날 아침), 아니면 null"},
  "must": ["반드시 일어날 일. 1~3개"],
  "mustNot": ["일어나면 안 되는 일을 긍정문으로. 예: '두 사람이 서로의 정체를 알게 된다'. 아직 밝혀지면 안 되는 것, 시점 인물이 모르는 것"],
  "closesChapter": false
}
- mustNot에는 '~하지 않는다' 같은 부정문을 쓰지 않는다. 일어나면 안 되는 사건 자체를 적는다.
- closesChapter는 이 장면으로 챕터가 끝나면 true다.${opts.mustClose ? "\n- 이 챕터는 장면 수 상한에 닿았다. 이 장면으로 챕터를 마무리한다 (closesChapter: true)." : ""}${rewrite ? "" : `
- 한 챕터는 장면 여러 개(많아야 ${ctx.work.config.chapterMaxScenes}개)로 나눠 쓴다. 이 장면에는 아웃라인의 지금 챕터에서 아직 일어나지 않은 다음 항목 하나만 담고(짧은 항목이면 둘까지), 그 뒤 항목은 다음 장면에 남긴다. 남긴 항목이 이 장면에서 일어나지 않게 mustNot에 적는다. 챕터의 마지막 항목을 담은 장면에서만 closesChapter를 true로 한다.`}${!rewrite && !hist.text ? `
- 이 장면은 이야기의 첫 장면이다. 사건에 들어가기 전에 시점 인물의 평소 처지와 장소, 이 이야기의 핵심 규칙 하나를 세우는 도입을 둔다. must의 첫 항목을 그 도입으로 적는다(예: '시점 인물이 평소 하던 일을 하며 이 세계에서 자신이 놓인 처지를 드러낸다').` : ""}`,
    },
  ];
  const { messages, assembly } = assemble(ctx, blocks, ctx.work.config.budget.outputOther, opts.factor ?? 1, { warnings: sum.warnings, window: hist.node?.id });
  return { messages, refs, meta: [], assembly, reassemble: (factor) => planMessages(ctx, { ...opts, factor: (opts.factor ?? 1) * factor }) };
}

/** LLM 검수 (3부 6.2절, 7부 7절). 사실 목록, 계약, 출연 인물의 말투 기준, 초안만 본다 */
export function reviewMessages(ctx: Ctx, contract: SceneContract, facts: Fact[], draftWithTags: string): Assembled {
  const refs: Record<string, Id> = {};
  const sys = staticBlock(ctx, { numberRules: refs, voice: false, majors: false });
  const majors = ctx.bible.entities.filter((e) => e.major).map((e) => e.id);
  const all = [
    ...facts,
    ...ctx.view.facts.filter((f) => majors.includes(f.subject) && (contract.cast.includes(f.subject) || contract.mentions?.includes(f.subject))),
  ].filter((f, i, arr) => arr.findIndex((x) => x.id === f.id) === i);
  const lines = all.map((f, i) => {
    refs[`f${i + 1}`] = f.id;
    return `- ${factLine(ctx.view, f, `f${i + 1}`)}`;
  });
  // voice.drift의 기준: 출연 인물의 설명 첫 문단과 예시 대사 (2부 7절)
  const voices = contract.cast
    .map((id) => {
      const e = ctx.view.entities.get(id);
      const note = ctx.bible.notes.find((n) => n.entity === id && !n.audience);
      const ex = (ctx.bible.examples[id] ?? []).slice(0, 3);
      if (!e || (!note && !ex.length)) return "";
      return `- ${e.name}: ${note ? note.text.slice(0, 200) : ""}${ex.length ? ` / 예시 대사: ${ex.join(" / ")}` : ""}`;
    })
    .filter(Boolean);
  const user = [
    `# 사실 목록\n${lines.join("\n")}`,
    addressBlock(ctx, contract.cast, refs),
    voices.length ? `# 인물 말투 기준\n${voices.join("\n")}` : "",
    contractBlock(ctx, contract),
    `# 초안\n${draftWithTags}`,
    `# 과업
과업: review
초안을 위 사실 목록, 세계 규칙, 호칭·말투, 인물 말투 기준, 장면 계약과 대조한다. 서술 문체는 style.tell 말고는 판정하지 않는다.
JSON 하나로만 낸다.
{
  "must": [{"id": "m1", "status": "done 또는 missing", "quote": "done이면 그 일이 일어난 초안의 문장 그대로"}],
  "findings": [{"rule": "fact.contradiction | world.rule | contract.mustnot | voice.register | voice.address | voice.drift | scene.continuity | style.tell", "quote": "문제가 된 초안의 문장 그대로", "basis": ["f3", "w1", "n1", "a1" 중 근거 번호"], "entity": "voice.drift면 그 인물 이름", "against": "scene.continuity면 어긋나는 초안의 다른 문장 그대로", "type": "style.tell이면 강조, 정보, 설명 중 하나", "message": "무엇이 어긋났는지 한 문장"}]
}
- style.tell은 서술이 독자에게 맡길 것을 대신 해 줄 때 낸다. 설명: 인물의 말이나 행동, 단서의 뜻을 화자가 풀어 짚는 문장. 강조: 이미 보여 준 것을 다시 세워 힘주는 문장(같은 단서나 숫자를 되풀이, 한 줄 문단으로 의미를 세움). 정보: 장면에 필요 없는 정보를 늘어놓거나 같은 배경 묘사를 장면 안에서 되풀이하는 문장. 근거 번호 없이 type을 적는다. 뚜렷한 것만, type마다 가장 두드러진 하나씩만 낸다.
- voice.drift는 인물의 대사가 말투 기준(설명, 예시 대사)에서 뚜렷하게 벗어났을 때만 낸다. 근거 번호 대신 entity를 적는다.
- scene.continuity는 초안 안에서 앞뒤가 어긋나거나, 본문에 설명 없이 상황이 바뀔 때 낸다. 동선과 이동 수단(걸어가던 인물이 차에 탔다는 서술 없이 차를 몰고 있음), 날씨(안개만 묘사된 장면에 앞에서 내린 적 없는 비나 빗물), 시간, 장소, 소지품, 누가 어디에 있는지가 해당한다.
- scene.continuity는 너그럽게 읽지 않는다. '그럴 수도 있다'고 메워 읽어야 이어지는 비약이라면, 독자가 멈칫할 곳으로 보고 낸다. 바뀐 이유나 과정이 본문에 한 문장이라도 나와 있으면 내지 않는다.
- scene.continuity의 quote에는 어긋남이 처음 드러나는 문장을 옮긴다. 빠진 과정이 있으면 그 과정이 있어야 했는데 없이 넘어간 첫 문장이다(예: 걷던 인물이 차에 탔다는 말 없이 처음 차 안에 있는 문장). 그 뒤에 이어지는 문장이 아니다. against에는 그와 맞지 않는 앞의 상황을 정한 문장을 옮긴다. 근거 번호 대신 against를 적는다.
- quote와 against는 초안에서 글자 그대로 옮긴다. 화자 표식은 빼고 옮긴다.
- 근거 번호가 없는 지적은 내지 않는다(voice.drift, scene.continuity, style.tell 제외). 문제가 없으면 findings를 빈 배열로 낸다.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  for (const m of contract.must) refs[m.id] = m.id;
  for (const m of contract.mustNot) refs[m.id] = m.id;
  return { messages: [{ role: "system", content: sys }, { role: "user", content: user }], refs, meta: [] };
}

export function summarizeMessages(ctx: Ctx, body: string, cast: string[]): Assembled {
  return {
    messages: [
      { role: "system", content: "너는 소설 장면을 요약한다. 꾸미지 않은 평서문으로 쓴다." },
      {
        role: "user",
        content: `# 등장 인물\n${cast.join(", ")}\n\n# 장면\n${body}\n\n# 과업\n과업: summarize\n이 장면에서 일어난 일을 3~5문장으로 요약한다. 인물 이름은 위 목록대로 쓴다. 요약만 낸다.`,
      },
    ],
    refs: {},
    meta: [],
  };
}

/** 챕터 요약 (4부 4.2절). 장면 요약들과 그 챕터의 사건 사실. 원문은 주지 않는다 */
export function chapterSummaryMessages(ctx: Ctx, chapter: string, sceneSummaries: string[], events: Fact[]): Assembled {
  const user = [
    `# 챕터 ${chapter}의 장면 요약 (순서대로)\n${sceneSummaries.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
    events.length ? `# 이 챕터에서 일어난 사건\n${events.map((f) => `- ${factLine(ctx.view, f)}`).join("\n")}` : "",
    `# 과업\n과업: chapter\n이 챕터에서 일어난 일을 장면 요약들보다 짧게 요약한다. 인물 이름과 주어를 분명히 쓴다. 사건 목록에 있는 일은 빠뜨리지 않는다. 요약만 낸다.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { messages: [{ role: "system", content: "너는 소설의 챕터를 요약한다. 꾸미지 않은 평서문으로 쓴다." }, { role: "user", content: user }], refs: {}, meta: [] };
}

/** 문체 판정 (7부 7.5절). 문체 예문과 그 챕터의 모델 본문. 뒤쪽 장면부터 넣는다 */
export function judgeMessages(ctx: Ctx, bodies: string[]): Assembled {
  const LIMIT = 24000;
  const picked: string[] = [];
  let size = 0;
  for (const b of [...bodies].reverse()) {
    if (size + b.length > LIMIT && picked.length) break;
    picked.unshift(b);
    size += b.length;
  }
  const user = [
    ctx.bible.voice.trim() ? `# 문체 예문\n${ctx.bible.voice.trim()}` : "",
    `# 본문\n${picked.join("\n\n---\n\n")}`,
    `# 과업
과업: judge
본문의 문체를 아래 범주로 판정한다. 해당하는 범주만, 범주마다 본문에서 글자 그대로 옮긴 인용 하나를 붙인다. JSON 하나로만 낸다.
- style.judge.voice: 문체 예문과 어조, 문장 길이, 서술 거리가 다르다
- style.judge.translationese: 번역투
- style.judge.cliche: 상투적 표현
- style.judge.rhythm: 문장의 길이와 끝맺음이 단조롭다
- style.judge.overwrought: 수식이 지나치다
- style.judge.connective: 접속사가 지나치게 많다
- style.judge.nominal: 명사화와 형식명사가 지나치다
{"findings": [{"rule": "style.judge.cliche", "quote": "본문 인용", "message": "한 문장 설명"}]}
해당하는 것이 없으면 findings를 빈 배열로 낸다.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { messages: [{ role: "system", content: "너는 한국어 소설의 문체를 판정한다. JSON만 낸다." }, { role: "user", content: user }], refs: {}, meta: [] };
}

/**
 * 문단 재작성 (수리 2단). 바로 앞뒤 문단을 따로 보여 준다.
 * 앞에서 이미 일어난 일을 고친 문단에 다시 넣어 겹치던 문제(2026-11-16 실사용)를 막는다
 */
export function rewriteTask(paragraph: string, problems: string[], around: { prev?: string; next?: string } = {}): string {
  return [
    around.prev ? `# 바로 앞 문단 (고치지 않는다)\n${around.prev}` : "",
    `# 고칠 문단\n${paragraph}`,
    around.next ? `# 바로 뒤 문단 (고치지 않는다)\n${around.next}` : "",
    `# 문제\n${problems.map((p) => `- ${p}`).join("\n")}`,
    `# 과업
과업: rewrite
위 '고칠 문단' 하나만 문제를 고쳐 다시 쓴다. 문단 밖의 내용은 쓰지 않는다. 대사의 화자 표식 형식은 그대로 지킨다. 고친 문단만 낸다.
- 앞 문단과 그 앞에서 이미 일어난 일(이동, 탑승, 도착, 물건을 꺼내거나 넣기, 이미 한 말)을 고친 문단에 다시 쓰지 않는다.
- 고친 문단이 바로 앞 문단, 바로 뒤 문단과 겹치거나 어긋나지 않게 잇는다.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export { openThreads };
