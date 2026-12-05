// 컨텍스트 조립 (2부). 구역 순서는 static → slow(요약) → history(직전 장면) → volatile.
// 블록마다 우선순위와 필수 여부가 있고, 토큰 예산(한도 − 출력 몫 − 여유)을 넘으면 낮은 블록부터 줄이거나 뺀다 (2부 6절).
// 토큰은 글자 수 × 계수로 어림한다. 계수는 실제 사용량으로 보정한다.

import type { Bible } from "../bible.ts";
import { StopError } from "../llm.ts";
import { reAddTags } from "../speech.ts";
import type { Work } from "../store.ts";
import type { AssemblyMeta, Fact, Id, Node, SceneContract, Summary } from "../types.ts";
import { hash } from "../util.ts";
import { type StateView, threadRefs } from "../kernel/state.ts";
import { voicePreset } from "../style/voices.ts";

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
  /** 문체 실험(core/style/lab.ts)이 기본 집필 원칙을 바꿔 끼울 때만 넣는다. 평소 실행에서는 없다 */
  writingRules?: string;
  /** 문체 실험이 내장 문체 표본을 지정할 때 넣는다. 평소 실행에서는 work.config.style.voicePreset을 쓴다 */
  voicePreset?: string;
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

export const coefOf = (ctx: Ctx) => ctx.coef ?? ctx.work.tokensPerChar();
export const tokens = (chars: number, coef: number) => Math.ceil(chars * coef);

// ────────────────────────────────────────── 블록과 예산

export type Zone = "static" | "slow" | "history" | "volatile";
export interface Block {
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

export function assemble(ctx: Ctx, blocks: Block[], output: number, factor = 1, extra: Partial<AssemblyMeta> = {}): { messages: Assembled["messages"]; assembly: AssemblyMeta } {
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
export const fitLines = (head: string, lines: string[], fromEnd = false) => (max: number) => {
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
export function staticBlock(ctx: Ctx, opts: { numberRules?: Record<string, Id>; voice?: boolean; majors?: boolean } = {}): string {
  const { bible, view } = ctx;
  const parts: string[] = [];
  if (bible.instructions) parts.push(`# 작품 공통 지시\n${bible.instructions.trim()}`);
  if (bible.rules.length) {
    const heading = opts.numberRules
      ? "# 세계 규칙"
      : "# 세계 규칙 (배경 전제 — 본문에 규칙을 나열·해설하지 않고 사건에 걸릴 때만 드러낸다)";
    parts.push(
      `${heading}\n${bible.rules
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
  const voiceSample = bible.voice.trim() || voicePreset(ctx.voicePreset ?? ctx.work.config.style.voicePreset)?.sample || "";
  if (opts.voice !== false && voiceSample) parts.push(`# 문체 예문 (이 문체를 따른다)\n${voiceSample}`);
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

/** 작가 설정 가운데 공개·고정(상태 범주가 아닌) 사실 */
export function isFixedAuthorFact(f: Fact): boolean {
  return f.origin === "author" && !f.audience && f.category !== "state";
}

/** static 구역에 들어가는 사실: 주요 인물의 작가 설정 가운데 현행이고 상태 범주가 아닌 것 (기획·아웃라인 갱신용) */
export function inStatic(ctx: Ctx, f: Fact): boolean {
  return isFixedAuthorFact(f) && !!ctx.bible.entities.find((e) => e.id === f.subject)?.major;
}

/** 매 장면 반복되면 체크리스트처럼 보이는 세부 행동 트리거 속성 */
const TRIGGER_ATTRS = new Set(["버릇", "습관", "감정 표현"]);

/** 최근 2장면 본문에 이미 쓰인 버릇·습관인지 확인 (쿨다운) */
function usedRecently(ctx: Ctx, value: string): boolean {
  const recent = ctx.path
    .filter((n) => n.body)
    .slice(-2)
    .map((n) => n.body!)
    .join("\n");
  if (!recent) return false;
  // 2글자 이상 한글 어절 2개 이상이 최근 본문에 겹치면 이미 소비된 것으로 본다
  const words = [...new Set(value.match(/[가-힣]{2,}/g) ?? [])].filter((w) => w.length >= 2);
  if (!words.length) return false;
  const hits = words.filter((w) => recent.includes(w)).length;
  return hits >= Math.min(2, words.length);
}

/**
 * 집필용 출연 인물 프로필. static에서 주요 인물을 빼고 이번 장면 출연진(contract.cast)만 동적으로 싣는다.
 * - 불출연 인물과의 관계(object가 cast·mentions 밖)는 제외해 캐릭터 블리딩을 막는다.
 * - 예시 대사는 매 장면 넣으면 복붙되므로 기본 집필에서 빼고 검수·재주입에 맡긴다.
 * - 버릇·습관·감정 표현은 최근 2장면에 이미 등장했으면 쿨다운으로 빼서 체크리스트 반복을 막는다.
 */
export function castProfilesBlock(ctx: Ctx, contract: SceneContract): { text: string; facts: Fact[] } {
  const { bible, view } = ctx;
  const inScene = new Set<Id>([...contract.cast, ...(contract.mentions ?? [])]);
  const allFacts: Fact[] = [];
  const parts: string[] = [];
  for (const id of contract.cast) {
    const e = view.entities.get(id);
    if (!e) continue;
    const notes = bible.notes
      .filter((n) => n.entity === id && (!n.audience || (contract.pov && n.audience.includes(contract.pov))))
      .map((n) => n.text);
    const facts = view.facts.filter(
      (f) =>
        f.subject === id &&
        isFixedAuthorFact(f) &&
        (!f.object || inScene.has(f.object)) &&
        !(TRIGGER_ATTRS.has(f.attr.trim()) && usedRecently(ctx, f.value)),
    );
    allFacts.push(...facts);
    if (!notes.length && !facts.length) continue;
    parts.push(
      [
        `## ${e.name}${e.aliases.length ? ` (${e.aliases.join(", ")})` : ""}`,
        ...notes,
        ...facts.map((f) => `- ${f.attr}: ${f.value}`),
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  return { text: parts.length ? `# 출연 인물\n${parts.join("\n\n")}` : "", facts: allFacts };
}

/** 원문 창: 직전 장면. 화자 표식을 다시 붙인다 (7부 4.3절) */
export function history(ctx: Ctx): { text: string; node?: Node } {
  const last = [...ctx.path].reverse().find((n) => n.body);
  if (!last) return { text: "" };
  return { text: reAddTags(last.body!, last.speech), node: last };
}

/** 직전 장면의 마지막 1~2문단(끝부분 앵커). 응답 직전과 퇴고에 실어 재오프닝·문장 중복을 막는다 */
export function historyTail(text: string, maxChars = 420): string {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return "";
  const picked: string[] = [];
  let len = 0;
  for (let i = paras.length - 1; i >= 0 && picked.length < 2; i--) {
    const p = paras[i]!;
    if (picked.length > 0 && len + p.length + 2 > maxChars) break;
    picked.unshift(p);
    len += p.length + 2;
  }
  return picked.join("\n\n");
}

export function addressBlock(ctx: Ctx, cast: Id[], numbered?: Record<string, Id>): string {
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

export function contractBlock(ctx: Ctx, c: SceneContract): string {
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
    c.scenario?.length ? `시나리오 (이 순서로 일어난다):\n${c.scenario.map((x, i) => `${i + 1}. [${x.id}] ${x.text}`).join("\n")}` : "",
    `길이: 최대 ${c.length.max}자 (목표 분량은 따로 없다. 장면 내용에 맞게 자연스럽게 맺고 분량을 채우려고 늘이지 않는다)`,
  ]
    .filter(Boolean)
    .join("\n");
}

const TIME_TEXT = { same: "직전 장면과 같은 때", later: "직전 장면보다 뒤", earlier: "직전 장면보다 앞 (회상)", unknown: "정하지 않음" } as const;

/** 기본 조립 뒤에 메시지를 붙인다. 한도 초과로 다시 조립해도 붙인 메시지가 따라간다 */
export function extend(base: Assembled, tail: Assembled["messages"]): Assembled {
  return {
    ...base,
    messages: [...base.messages, ...tail],
    reassemble: base.reassemble ? (f) => extend(base.reassemble!(f), tail) : undefined,
  };
}

// ────────────────────────────────────────── 모듈이 끼우는 블록

/** 블록을 내줄 때 받는 것 */
export interface BlockRequest {
  ctx: Ctx;
  /** 이 장면의 계약 (집필 계열에서만 있다) */
  contract?: SceneContract;
  /** 원문 창에 실린 직전 장면. 본문이 그대로 보이므로 이 장면의 요약과 사실은 겹치지 않게 뺀다 */
  window?: Node;
}

/** 모듈이 내준 블록. id와 자리는 과업의 표가 정한다 */
export interface Provided extends Omit<Block, "id"> {
  /** 블록에 실은 사실. 집필에 실은 사실은 검수가 그대로 받는다 */
  facts?: Fact[];
  /** 조립 기록에 남길 경고 */
  warnings?: string[];
}

export type BlockProvider = (req: BlockRequest) => Provided | undefined;

/** 과업 → 블록 id의 순서. 과업의 주인이 정한다. 예산을 넘겨 줄일 때 같은 우선순위는 이 순서로 줄인다 */
const tables = new Map<string, string[]>();
/** "과업/블록 id" → 내주는 함수 */
const providers = new Map<string, { by: string; provide: BlockProvider }>();

export function defineRecipe(recipe: string, order: string[]): void {
  if (tables.has(recipe) && tables.get(recipe)!.join() !== order.join()) throw new Error(`과업 ${recipe}의 블록 순서가 두 번 정해졌습니다`);
  tables.set(recipe, order);
}

/** 과업의 한 자리에 블록을 끼운다. 한 자리에는 하나만 끼울 수 있다 */
export function provideBlock(recipe: string, id: string, provide: BlockProvider, by: string): void {
  const key = `${recipe}/${id}`;
  const prev = providers.get(key);
  if (prev && prev.provide !== provide) throw new Error(`블록 ${key}는 ${prev.by}가 이미 끼웠습니다 (${by}가 다시 끼우려 했습니다)`);
  providers.set(key, { by, provide });
}

/**
 * 과업의 주인이 만든 블록(own)과 모듈이 끼운 블록을 표의 순서대로 합친다.
 * 표에 없는 id는 오류다 (끼울 자리가 없는 블록이 말없이 빠지지 않게). omit에 든 자리는 이번에는 비워 둔다
 */
export function compose(recipe: string, own: Block[], req: BlockRequest, omit: string[] = []): { blocks: Block[]; facts: Fact[]; warnings: string[] } {
  const order = tables.get(recipe);
  if (!order) throw new Error(`과업 ${recipe}의 블록 순서가 정해져 있지 않습니다`);
  const mine = new Map(own.map((b) => [b.id, b]));
  for (const id of mine.keys()) if (!order.includes(id)) throw new Error(`과업 ${recipe}의 표에 블록 ${id}의 자리가 없습니다`);
  for (const [key, p] of providers) {
    const [r, id] = key.split("/") as [string, string];
    if (r !== recipe) continue;
    if (!order.includes(id)) throw new Error(`과업 ${recipe}의 표에 ${p.by}가 끼운 블록 ${id}의 자리가 없습니다`);
    if (mine.has(id)) throw new Error(`블록 ${key}는 과업의 주인이 직접 만듭니다 (${p.by}가 끼울 수 없습니다)`);
  }
  const blocks: Block[] = [];
  const facts: Fact[] = [];
  const warnings: string[] = [];
  for (const id of order) {
    const b = mine.get(id);
    if (b) {
      blocks.push(b);
      continue;
    }
    if (omit.includes(id)) continue;
    const got = providers.get(`${recipe}/${id}`)?.provide(req);
    if (!got) continue;
    const { facts: f, warnings: w, ...block } = got;
    blocks.push({ id, ...block });
    for (const x of f ?? []) if (!facts.some((y) => y.id === x.id)) facts.push(x);
    warnings.push(...(w ?? []));
  }
  return { blocks, facts, warnings };
}
