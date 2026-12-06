// 교정 엔진 (7부). 코드 검사, LLM 검수, 수리 사다리, 문체 교정 지침과 챕터 문체 판정을 돌린다.
// 규칙의 내용(표와 문구)은 rules-prose.ts에 있다. 코드 검사는 정규식 계층만 쓰고, 출발 등급은 작품 설정으로 덮어쓴다.

import type { BannedEntry, Bible } from "../bible.ts";
import { buildNameMap } from "../bible.ts";
import { type Assembled, type Ctx, extend, history, historyTail } from "../assemble/assemble.ts";
import { reviewMessages, rewriteTask, writeMessages } from "../assemble/recipes.ts";
import { modules, type RunOptions, type Step } from "../kernel/module.ts";
import type { Caller } from "../llm.ts";
import { stripTags, type Stripped } from "../speech.ts";
import type { Work } from "../store.ts";
import type { AddressRule, CountNote, Fact, Finding, Id, Node, RunRecord, SceneContract, SpeechSpan, StepRecord } from "../types.ts";
import { newId, nowIso, parseJsonObject, quoteInText } from "../util.ts";
import { computeState } from "../kernel/state.ts";
import {
  BODY_ACTION_MIN_HITS, BODY_ACTION_MIN_WORDS, BODY_ACTION_PER_100_WORDS, BODY_ACTION_RE, BURSTINESS_LOW_CV, BURSTINESS_MIN_SENTS,
  CLICHE_ENDING_RE, CONTRAST_PATTERNS, DEFAULT_SEVERITY, EXPLANATORY_PATTERNS, GUIDE_TEXT, HONORIFIC_END, IN_SCENE_REPEAT_MIN,
  JUDGE_TEXT, LATIN_ALLOW, LONG_MODIFIER_CHARS, LONG_MODIFIER_COMMAS, META, PARAGRAPH_DIALOGUE_LONE, PARAGRAPH_DIALOGUE_MIN,
  PARAGRAPH_NARRATION_MID, PARAGRAPH_NARRATION_MIN, PASSIVE_FIX, PASSIVE_RE, PLAIN_END, REVIEW_RULES, SIMILE_MIN_HITS, SIMILE_MIN_WORDS,
  SIMILE_PER_100_WORDS, SIMILE_RE, STYLE_NOTE_RULES, TELL_TYPES, TIME_JUMP, TRANSLATIONESE,
} from "./rules-prose.ts";

// ────────────────────────────────────────── 코드 검사 (7부 3절)

export interface CheckInput {
  text: string;
  speech: SpeechSpan[];
  leaks: string[];
  contract?: SceneContract;
  /** 이름 → 엔티티 id (bible과 상태 전체) */
  names: Map<string, Id>;
  address: AddressRule[];
  recent: string[];
  banned: BannedEntry[];
  allowLatin: Set<string>;
  finish: "complete" | "incomplete";
  overrides: Record<string, "hard" | "soft" | "off">;
}

/** 문단 구성을 잰다. 대사가 늘 혼자 한 문단이거나, 서술 문단 길이가 고르면 지적한다 */
export function paragraphShape(text: string) {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const hasQuote = (p: string) => /["“][^"“”]*["”]/.test(p);
  // 따옴표 안을 지우고 한글이 남지 않으면 대사만 있는 문단이다
  const lone = (p: string) => !/[가-힣]/.test(p.replace(/["“][^"“”]*["”]/g, ""));
  const sentences = (p: string) => p.split(/(?<=[.!?…])["”]?\s+/).filter((s) => /[가-힣]/.test(s)).length;
  const dialogue = paras.filter(hasQuote);
  const narration = paras.filter((p) => !hasQuote(p));
  const loneCount = dialogue.filter(lone).length;
  const midCount = narration.filter((p) => sentences(p) >= 2 && sentences(p) <= 4).length;
  const findings: { sub: string; message: string; quote?: undefined }[] = [];
  if (dialogue.length >= PARAGRAPH_DIALOGUE_MIN && loneCount / dialogue.length >= PARAGRAPH_DIALOGUE_LONE)
    findings.push({ sub: "대사 단독 문단", message: `대사가 든 문단 ${dialogue.length}개 중 ${loneCount}개가 대사만 따로 있다` });
  if (narration.length >= PARAGRAPH_NARRATION_MIN && midCount / narration.length >= PARAGRAPH_NARRATION_MID)
    findings.push({ sub: "서술 문단 길이 고름", message: `서술 문단 ${narration.length}개 중 ${midCount}개가 2~4문장이다` });
  return { dialogue: dialogue.length, lone: loneCount, narration: narration.length, mid: midCount, findings };
}

/** 서술 문장 길이 분산(Burstiness)을 잰다. 변동계수(CV = 표준편차 / 평균)가 지나치게 낮으면 평탄한 호흡으로 본다 */
export function sentenceRhythm(text: string) {
  const narr = narrationOnly(text);
  const sents = narr
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => (s.match(/[가-힣]/g)?.length ?? 0) >= 2);
  const lengths = sents.map((s) => s.replace(/\s/g, "").length);
  const count = lengths.length;
  const mean = count ? lengths.reduce((a, b) => a + b, 0) / count : 0;
  const variance = count ? lengths.reduce((a, x) => a + (x - mean) ** 2, 0) / count : 0;
  const std = Math.sqrt(variance);
  const cv = mean > 0 ? std / mean : 0;
  const findings: { sub: string; message: string; quote?: undefined }[] = [];
  if (count >= BURSTINESS_MIN_SENTS && cv < BURSTINESS_LOW_CV) {
    findings.push({
      sub: "문장 길이 평탄",
      message: `서술 문장 길이가 고르다 (${count}문장, 평균 ${mean.toFixed(0)}자, 변동계수 ${cv.toFixed(2)})`,
    });
  }
  return { count, mean, std, cv, findings };
}

/** 문체 규칙의 hard는 문단 재작성까지만 간다 (7부 6절) */
export const isStyleRule = (rule: string) => rule.startsWith("style.");

const QUOTE_RE = /["“][^"“”]*["”]/g;
const THOUGHT_RE = /(?<![A-Za-z])['‘][^'‘’\n]{1,300}['’](?![A-Za-z])/g;
function quoteSpans(text: string) {
  return [...text.matchAll(QUOTE_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, inner: m[0].slice(1, -1) }));
}
/** 대사(큰따옴표)와 속말(작은따옴표) 구간. 서술 전용 검사에서 건너뛴다 */
function speechAndThoughtSpans(text: string) {
  const out = [...quoteSpans(text), ...[...text.matchAll(THOUGHT_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, inner: m[0].slice(1, -1) }))];
  return out;
}
const inSpans = (pos: number, spans: { start: number; end: number }[]) => spans.some((s) => pos >= s.start && pos < s.end);
function narrationOnly(text: string) {
  let out = text;
  for (const s of speechAndThoughtSpans(text)) out = out.slice(0, s.start) + " ".repeat(s.end - s.start) + out.slice(s.end);
  return out;
}

type Raw = Omit<Finding, "id" | "source" | "severity">;

function regexHits(text: string, rule: string, sub: string, re: RegExp, message: string, opts: { skipQuotes?: boolean } = {}): Raw[] {
  const spans = opts.skipQuotes ? speechAndThoughtSpans(text) : [];
  const out: Raw[] = [];
  for (const m of text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))) {
    if (opts.skipQuotes && inSpans(m.index!, spans)) continue;
    out.push({ rule, sub, quote: m[0], message });
  }
  return out;
}

export function quoteRegister(inner: string): "존댓말" | "반말" | undefined {
  let h = 0;
  let p = 0;
  for (const s of inner.split(/(?<=[.!?…])\s+/)) {
    const t = s.trim();
    if (t.replace(/[^가-힣]/g, "").length < 3) continue;
    if (HONORIFIC_END.test(t)) h++;
    else if (PLAIN_END.test(t)) p++;
  }
  if (h && !p) return "존댓말";
  if (p && !h) return "반말";
  return undefined;
}

export function runChecks(input: CheckInput): Finding[] {
  const { text } = input;
  const raws: Raw[] = [];
  const narr = narrationOnly(text);

  // 금지 표현
  // 작가 목록을 먼저 보고, 같은 자리를 기본 목록이 다시 잡으면 버린다
  const taken: [number, number][] = [];
  const ordered = [...input.banned].sort((a, b) => Number(a.by === "default") - Number(b.by === "default"));
  for (const b of ordered) {
    for (const m of text.matchAll(new RegExp(b.pattern.source, "g"))) {
      const s = m.index!;
      const e = s + m[0].length;
      if (taken.some(([x, y]) => s < y && x < e)) continue;
      taken.push([s, e]);
      raws.push({
        rule: b.by === "author" ? "style.banned.author" : "style.banned.default",
        sub: b.label,
        quote: m[0],
        message: `금지 표현: ${m[0]}`,
        fix: b.replace ? { replace: b.replace } : undefined,
      });
    }
  }

  // 이중 피동 (대사·속말 제외)
  const skipSpans = speechAndThoughtSpans(text);
  for (const m of text.matchAll(PASSIVE_RE)) {
    if (inSpans(m.index!, skipSpans)) continue;
    const fix = PASSIVE_FIX[m[0]];
    raws.push({ rule: "style.passive", sub: "이중 피동", quote: m[0], message: `이중 피동: ${m[0]}`, fix: fix ? { replace: fix } : undefined });
  }
  raws.push(...regexHits(text, "style.passive.loose", "-지게 되다", /(?:되어|보여|쓰여|놓여|열려|닫혀|불려|잊혀|느껴|여겨|만들어|이루어|알려|전해|밝혀)지게\s?되/g, "'-지게 되다' 피동", { skipQuotes: true }));

  for (const [sub, re] of TRANSLATIONESE) raws.push(...regexHits(text, "style.translationese", sub, re, `번역투: ${sub}`, { skipQuotes: true }));

  // AI 문체 대비·요약 구문과 설명형 종결 (서술에서만 본다)
  for (const [sub, re] of CONTRAST_PATTERNS) raws.push(...regexHits(text, "style.contrast", sub, re, `대비·요약 구문: ${sub}`, { skipQuotes: true }));
  for (const [sub, re] of EXPLANATORY_PATTERNS) raws.push(...regexHits(text, "style.explanatory", sub, re, `설명형 종결: ${sub}`, { skipQuotes: true }));

  // 대명사 밀도 ('그만' 부사 오탐 제외, '그녀'는 번역투에서 이미 집계하므로 이중 집계 방지)
  const words = narr.split(/\s+/).filter((w) => /[가-힣]/.test(w)).length;
  const pron = [...narr.matchAll(/(?<![가-힣])(?:그들(?:는|가|를|의|에게|도|와|만)|그(?:는|가|를|의|에게|도|와))(?![가-힣])/g)];
  if (words && (pron.length / words) * 100 > 3)
    raws.push({ rule: "style.pronoun", sub: "대명사 밀도", quote: pron[0]?.[0], message: `대명사 밀도 100어절당 ${((pron.length / words) * 100).toFixed(1)}` });

  // 직유 과다 밀도 (서술에서만 본다)
  const similes = [...narr.matchAll(SIMILE_RE)];
  if (words >= SIMILE_MIN_WORDS && similes.length >= SIMILE_MIN_HITS && (similes.length / words) * 100 > SIMILE_PER_100_WORDS) {
    raws.push({
      rule: "style.simile",
      sub: "직유 과다",
      quote: similes[0]?.[0].trim(),
      message: `서술 직유 밀도 100어절당 ${((similes.length / words) * 100).toFixed(1)} (${similes.length}회)`,
    });
  }

  // 신체 동작 어휘 과밀 (서술에서만 본다)
  const bodyHits = [...narr.matchAll(BODY_ACTION_RE)];
  if (words >= BODY_ACTION_MIN_WORDS && bodyHits.length >= BODY_ACTION_MIN_HITS && (bodyHits.length / words) * 100 > BODY_ACTION_PER_100_WORDS) {
    raws.push({
      rule: "style.action",
      sub: "신체 동작 과밀",
      quote: bodyHits[0]?.[0],
      message: `서술 신체 동작 어휘가 잦다 (100어절당 ${((bodyHits.length / words) * 100).toFixed(1)}, ${bodyHits.length}회)`,
    });
  }

  // 장면 내 동작·소품 표현 반복 (서술에서 같은 2어절 구가 3회 이상 반복)
  const STOP_TOKENS = new Set([
    "그", "이", "저", "것", "수", "때", "곳", "일", "말", "안", "밖", "위", "아래", "앞", "뒤", "옆", "속", "중", "채", "쪽", "등",
    "한", "두", "세", "더", "다", "또", "이미", "아직", "다시", "그냥", "없이", "있었", "없었", "했다", "였다", "이었다",
  ]);
  const nameTokens = new Set([...input.names.keys()].flatMap((n) => n.split(/\s+/)).filter(Boolean));
  const normToken = (raw: string) => {
    const k = raw.replace(/[^가-힣]/g, "");
    if (!k) return "";
    return k.length >= 3 ? k.replace(/(?:은|는|이|가|을|를|에|의|로|도|와|과|만)$/, "") : k;
  };
  const pairCounts = new Map<string, { count: number; sample: string }>();
  for (const s of narr.split(/(?<=[.!?…])\s+|\n+/)) {
    const rawWords = s.trim().split(/\s+/).filter(Boolean);
    const seenInSent = new Set<string>();
    for (let i = 0; i + 1 < rawWords.length; i++) {
      const a = normToken(rawWords[i]!);
      const b = normToken(rawWords[i + 1]!);
      if (!a || !b || a.length + b.length < 3 || b.length < 2) continue;
      if (STOP_TOKENS.has(a) || STOP_TOKENS.has(b) || nameTokens.has(a) || nameTokens.has(b)) continue;
      const key = `${a} ${b}`;
      if (seenInSent.has(key)) continue;
      seenInSent.add(key);
      const cur = pairCounts.get(key);
      if (cur) cur.count++;
      else pairCounts.set(key, { count: 1, sample: `${rawWords[i]} ${rawWords[i + 1]}` });
    }
  }
  const topRepeat = [...pairCounts.values()].filter((v) => v.count >= IN_SCENE_REPEAT_MIN).sort((a, b) => b.count - a.count)[0];
  if (topRepeat) {
    raws.push({
      rule: "style.repeat",
      sub: "장면 내 표현 반복",
      quote: topRepeat.sample,
      message: `한 장면 안에서 같은 표현이 되풀이됐다 ('${topRepeat.sample}', ${topRepeat.count}회)`,
    });
  }

  // 최근 본문과의 중복: 6어절 묶음
  const grams = (s: string) => {
    const w = s.split(/\s+/).filter(Boolean);
    const set = new Set<string>();
    for (let i = 0; i + 6 <= w.length; i++) set.add(w.slice(i, i + 6).join(" "));
    return set;
  };
  const recent = new Set(input.recent.flatMap((r) => [...grams(r)]));
  for (const g of grams(text)) if (recent.has(g)) {
    raws.push({ rule: "style.repeat", sub: "최근 본문 반복", quote: g, message: "앞 장면의 문장을 되풀이했다" });
    break;
  }

  // 문단 구성 (2026-11-16 사용자 결정. 기준값은 아래 PARAGRAPH_*)
  for (const p of paragraphShape(text).findings) raws.push({ rule: "style.paragraph", ...p });

  // 문장 길이 분산 (Burstiness)
  for (const r of sentenceRhythm(text).findings) raws.push({ rule: "style.rhythm", ...r });

  // 서술 문장 단위 검사: 억지 여운 결말, 과도한 장문·쉼표, 종결어미 반복
  const sents = narr.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter((s) => /[가-힣]/.test(s));
  const lastSent = sents[sents.length - 1];
  if (lastSent && CLICHE_ENDING_RE.test(lastSent) && !raws.some((r) => r.rule === "style.explanatory" && r.quote && lastSent.includes(r.quote))) {
    raws.push({ rule: "style.explanatory", sub: "억지 여운 결말", quote: lastSent, message: "장면 끝이 억지 여운·예고형 요약으로 닫혔다" });
  }
  for (const s of sents) {
    const commas = s.match(/,/g)?.length ?? 0;
    if (s.length >= LONG_MODIFIER_CHARS && commas >= LONG_MODIFIER_COMMAS) {
      raws.push({ rule: "style.modifier", sub: "과도한 장문·쉼표", quote: s, message: `서술 문장이 길고 쉼표가 많다 (${s.length}자, 쉼표 ${commas}개)` });
    }
  }
  let run = 1;
  for (let i = 1; i < sents.length; i++) {
    const a = sents[i - 1]!.match(/(.)다[.!?…]*$/)?.[1];
    const b = sents[i]!.match(/(.)다[.!?…]*$/)?.[1];
    run = a && a === b && sents[i]!.length <= 30 ? run + 1 : 1;
    if (run === 4) raws.push({ rule: "style.ending", sub: "짧은 문장 같은 종결 4연속", quote: sents[i], message: "같은 종결어미가 짧은 문장에서 이어진다" });
  }

  // 문자 체계
  raws.push(...regexHits(text, "form.script", "한자·가나·키릴", /[一-鿿㐀-䶿぀-ヿЀ-ӿ]+/g, "허용하지 않은 문자 체계"));
  const allow = new Set([...LATIN_ALLOW, ...[...input.allowLatin].map((s) => s.toUpperCase())]);
  for (const h of regexHits(text, "form.latin", "라틴 단어", /[A-Za-z][A-Za-z'-]+/g, "라틴 문자 단어"))
    if (!allow.has(h.quote!.toUpperCase())) raws.push(h);

  // 메타
  for (const [sub, re] of META) {
    for (const h of regexHits(text, "form.meta", sub, re, `메타 누출: ${sub}`))
      raws.push(sub === "생각 태그" && /<\/(?:think|thinking|thought|reasoning)>$/i.test(h.quote!) ? { ...h, fix: { replace: "" } } : h);
  }

  // 거부: 따옴표 밖이고 첫 문단일 때만 hard (7부 3.4절)
  const firstPara = text.split(/\n\s*\n/)[0] ?? "";
  for (const h of regexHits(text, "form.refusal", "거부 문구", /(?:죄송하지만|죄송합니다만)[^.!?\n]{0,30}(?:할 수 없|도와드릴 수 없|어렵습니다)/g, "거부 문구", { skipQuotes: true }))
    raws.push(firstPara.includes(h.quote!) ? h : { ...h, sub: "거부 문구(첫 문단 밖)" });

  // 표식
  for (const leak of input.leaks) raws.push({ rule: "form.tag-leak", sub: "표식 조각", quote: leak, message: "화자 표식 조각이 남았다", fix: { replace: "" } });
  const qs = quoteSpans(text);
  const tagged = qs.filter((q) => input.speech.some((s) => s.start === q.start)).length;
  if (qs.length && tagged < qs.length) raws.push({ rule: "form.tag-missing", sub: "표식 없는 대사", message: `대사 ${qs.length}개 가운데 ${qs.length - tagged}개에 표식이 없다` });

  // 잘림
  if (input.finish === "incomplete") {
    const lastEnd = Math.max(...[".", "!", "?", "…", "”", '"'].map((p) => text.lastIndexOf(p)));
    const tail = lastEnd >= 0 ? text.slice(lastEnd + 1) : "";
    if (tail.trim()) raws.push({ rule: "form.truncated", sub: "잘림", quote: tail, message: "응답이 잘린 채 끝났다", fix: { replace: "" } });
  }

  // 길이
  if (input.contract) {
    const n = text.replace(/\s/g, "").length;
    // 최소 길이는 없앴다 (2026-11-24 사용자 결정). 길이는 시나리오가 정하고, 넘친 것만 적는다
    const { max } = input.contract.length;
    if (n > max) raws.push({ rule: "form.length", sub: "김", message: `${n}자. 최대 ${max}자` });
  }

  // 말투와 출연진 (화자 표식으로)
  for (const s of input.speech) {
    const inner = text.slice(s.start + 1, s.end - 1);
    if (s.speaker && input.contract && !input.contract.cast.includes(s.speaker))
      raws.push({ rule: "cast.outside", sub: "출연진 밖 화자", quote: text.slice(s.start, s.end), message: `출연진에 없는 인물이 말한다 (${s.raw})` });
    if (!s.speaker || s.listeners?.length !== 1) continue;
    const rule = input.address.find((a) => a.speaker === s.speaker && a.listener === s.listeners![0]);
    if (!rule?.register || rule.register === "혼용") continue;
    const reg = quoteRegister(inner);
    if (reg && reg !== rule.register)
      raws.push({ rule: "voice.register", sub: `${rule.register}→${reg}`, quote: text.slice(s.start, s.end), basis: { address: [rule.id] }, message: `${s.raw}: 규칙은 ${rule.register}, 대사는 ${reg}` });
  }

  const out: Finding[] = [];
  for (const r of raws) {
    let sev = input.overrides[r.rule] ?? DEFAULT_SEVERITY[r.rule] ?? "soft";
    if (r.rule === "form.refusal" && r.sub !== "거부 문구") sev = "soft";
    if (sev === "off") continue;
    out.push({ id: newId("fd"), source: "code", severity: sev, ...r });
  }
  return out;
}

// ────────────────────────────────────────── 검사·검수·수리 (3부 6~7절)

export interface Evaluated {
  work: string;
  stripped: Stripped;
  findings: Finding[];
}

export async function reviewDraft(ctx: Ctx, caller: Caller, contract: SceneContract, facts: Fact[], ev: { work: string; stripped: Stripped }): Promise<{ findings: Finding[]; callId: string; ok: boolean; dropped: number }> {
  const asm = reviewMessages(ctx, contract, facts, ev.work);
  const r = await caller.call("review", "review", asm);
  const raw = parseJsonObject<{
    must?: { id?: string; status?: string; quote?: string }[];
    scenario?: { id?: string; status?: string }[];
    findings?: { rule?: string; quote?: string; basis?: string[]; message?: string; entity?: string; against?: string; type?: string }[];
  }>(r.text);
  const out: Finding[] = [];
  if (!raw) return { findings: out, callId: r.callId, ok: false, dropped: 0 };
  let dropped = 0;
  const factById = new Map(ctx.view.facts.map((f) => [f.id, f]));
  const prevTail = historyTail(history(ctx).text);
  for (const f of raw.findings ?? []) {
    if (!f.rule || !REVIEW_RULES.has(f.rule) || !quoteInText(f.quote, ev.stripped.text)) { // 인용 검증 (3부 6.2절)
      dropped++;
      continue;
    }
    const basis = (f.basis ?? []).filter((b) => asm.refs[b]);
    const facts = basis.filter((b) => b.startsWith("f")).map((b) => asm.refs[b]!);
    const rules = basis.filter((b) => b.startsWith("w")).map((b) => asm.refs[b]!);
    const address = basis.filter((b) => b.startsWith("a")).map((b) => asm.refs[b]!);
    const contractIds = basis.filter((b) => /^[mns]\d/.test(b));
    // voice.drift는 출연 인물 이름이 근거다 (2부 7절)
    const entity = f.rule === "voice.drift" && f.entity ? buildNameMap([...ctx.view.entities.values()]).get(f.entity) : undefined;
    // 종류마다 필요한 근거 (7부 7.1절)
    const need: Record<string, boolean> = {
      "fact.contradiction": facts.length > 0, "world.rule": rules.length > 0,
      "contract.mustnot": contractIds.some((x) => x.startsWith("n")), "voice.register": address.length > 0, "voice.address": address.length > 0,
      "voice.drift": !!entity && contract.cast.includes(entity),
      // 시나리오의 오류: 원인인 단계 번호가 있어야 한다. 이 검출이 있으면 루프가 시나리오를 다시 쓴다 (2026-11-24 사용자 결정, hard)
      "scenario.flaw": contractIds.some((x) => x.startsWith("s")),
      // 장면 안·장면 경계 모순: 어긋나는 앞 문장이 초안 앞부분이나 직전 장면 마지막 대목에 있어야 한다 (hard)
      "scene.continuity": !!f.against?.trim() && f.against.trim() !== f.quote?.trim() && (quoteInText(f.against, ev.stripped.text) || (prevTail ? quoteInText(f.against, prevTail) : false)),
      // 강조·정보·설명 과다: 종류만 맞으면 된다 (인용은 위에서 확인했다)
      "style.tell": TELL_TYPES.has(f.type?.trim() ?? ""),
    };
    if (!need[f.rule]) {
      dropped++;
      continue;
    }
    // 등급은 코드가 정한다 (7부 7.2절)
    let severity: Finding["severity"] = "soft";
    if (f.rule === "world.rule" || f.rule === "contract.mustnot" || f.rule === "scene.continuity" || f.rule === "scenario.flaw") severity = "hard";
    if (f.rule === "fact.contradiction" && facts.some((id) => {
      const x = factById.get(id);
      return x?.authority === "hard" && (x.category === "trait" || x.category === "event");
    })) severity = "hard";
    // scene.continuity는 수리 지시에 앞 문장이 보이도록 메시지에 붙인다
    const message = (f.message ?? f.rule) + (f.rule === "scene.continuity" ? ` (앞에서: "${f.against!.trim()}")` : "");
    const sub = f.rule === "style.tell" ? f.type!.trim() : undefined;
    out.push({ id: newId("fd"), source: "llm", rule: f.rule, sub, severity, quote: f.quote, basis: { facts, rules, address, contract: contractIds }, message, entity });
  }
  // must는 항목마다 판정. 명시적 missing만 미이행 (7부 7.3절)
  for (const m of raw.must ?? []) {
    if (m.status !== "missing" || !contract.must.some((x) => x.id === m.id)) continue;
    const text = contract.must.find((x) => x.id === m.id)!.text;
    out.push({ id: newId("fd"), source: "llm", rule: "contract.must", severity: "hard", basis: { contract: [m.id!] }, message: `반드시 일어날 일이 일어나지 않았다: ${text}` });
  }
  // 시나리오 단계: 빠졌다고 명시한 것만 soft로 적는다. 수리하지 않는다 (2026-11-24 사용자 결정)
  for (const st of raw.scenario ?? []) {
    const step = st.status === "missing" ? contract.scenario?.find((x) => x.id === st.id) : undefined;
    if (!step) continue;
    out.push({ id: newId("fd"), source: "llm", rule: "contract.scenario", severity: "soft", basis: { contract: [step.id] }, message: `시나리오 단계가 본문에 없다: ${step.text}` });
  }
  return { findings: out, callId: r.callId, ok: true, dropped };
}

export function codeCheck(ctx: Ctx, contract: SceneContract, work: string, finish: "complete" | "incomplete"): { stripped: Stripped; findings: Finding[] } {
  const names = buildNameMap([...ctx.view.entities.values()]);
  const resolve = (n: string) => names.get(n);
  const stripped = stripTags(work, resolve);
  const last = [...ctx.path].reverse().find((n) => n.body);
  const findings = runChecks({
    text: stripped.text,
    speech: stripped.speech,
    leaks: stripped.leaks,
    contract,
    names,
    address: ctx.view.address,
    recent: last?.body ? [last.body] : [],
    banned: ctx.bible.banned,
    allowLatin: new Set([...ctx.view.entities.values()].flatMap((e) => [e.name, ...e.aliases]).filter((n) => /[A-Za-z]/.test(n))),
    finish,
    overrides: ctx.work.config.rules,
  });
  // 시간 도약 (soft): 계약이 시간 흐름을 정하지 않았는데 서술 본문이 날짜를 건너뛴다 (대사 속 미래 언급은 제외)
  if (contract.time?.relation !== "later" && ctx.work.config.rules["time.jump"] !== "off") {
    const m = narrationOnly(stripped.text).match(TIME_JUMP);
    if (m) findings.push({ id: newId("fd"), source: "code", rule: "time.jump", severity: "soft", quote: m[0], message: `계약에 없는 시간 도약: '${m[0]}'` });
  }
  // 모듈이 끼운 검사
  for (const m of modules()) for (const c of m.checks ?? []) findings.push(...c({ ctx, contract, stripped }));
  return { stripped, findings };
}

function paragraphs(work: string): string[] {
  return work.split(/\n\s*\n/);
}

export async function checkAndRepair(
  ctx: Ctx, caller: Caller, contract: SceneContract, base: Assembled,
  draft: { text: string; finish: "complete" | "incomplete" }, opts: RunOptions,
  step: (s: Omit<StepRecord, "seq" | "ended">) => void, output: (r: Record<string, unknown>) => string,
  /** replan이 참이면, 첫 검수가 시나리오의 오류를 지목했을 때 수리하지 않고 그 검출을 돌려준다 (루프가 시나리오를 다시 쓴다) */
  mode: { replan?: boolean } = {},
): Promise<{ first: Evaluated; final: Evaluated; replan?: Finding[] }> {
  const facts = base.facts ?? [];
  // 사실·계약 수리 횟수와 문체 전용 수리 횟수를 분리해, 문체 hard가 3단 재생성을 막지 않게 한다
  let factRepairCalls = ctx.work.config.limits.repairCalls;
  let styleRepairCalls = Math.min(2, ctx.work.config.limits.repairCalls);

  const full = async (work: string, finish: "complete" | "incomplete"): Promise<Evaluated> => {
    const started = nowIso();
    const c = codeCheck(ctx, contract, work, finish);
    step({ stage: "check", unit: contract.id, status: "done", output: output({ kind: "findings", findings: c.findings }), calls: [], started });
    const r = await reviewDraft(ctx, caller, contract, facts, { work, stripped: c.stripped });
    if (!r.ok) opts.log("  검수 응답의 JSON을 읽지 못했습니다. 검수 없이 진행합니다");
    else if (r.dropped) opts.log(`  검수 지적 ${r.dropped}건을 인용·근거 검증에서 버렸습니다`);
    step({
      stage: "review", unit: contract.id, status: r.ok ? "done" : "failed", output: output({ kind: "findings", findings: r.findings }),
      calls: [r.callId], started, note: r.ok ? (r.dropped ? `버림 ${r.dropped}` : undefined) : "JSON을 읽지 못함",
    });
    return { work, stripped: c.stripped, findings: [...c.findings, ...r.findings] };
  };
  /** 코드 검사만 다시. LLM 검출은 인용이 아직 본문에 있으면 남는다 */
  const recheck = (prev: Evaluated, work: string): Evaluated => {
    const c = codeCheck(ctx, contract, work, "complete");
    const llm = prev.findings.filter((f) => f.source === "llm" && (!f.quote || quoteInText(f.quote, c.stripped.text)));
    return { work, stripped: c.stripped, findings: [...c.findings, ...llm] };
  };
  const report = (label: string, ev: Evaluated) => {
    const hard = ev.findings.filter((f) => f.severity === "hard");
    const soft = ev.findings.length - hard.length;
    opts.log(`[${label}] hard ${hard.length}, soft ${soft}`);
    for (const f of hard) opts.log(`  ! ${f.rule}${f.sub ? `/${f.sub}` : ""}: ${f.message}${f.quote ? ` — "${f.quote.slice(0, 40)}"` : ""}`);
    const softRules = new Map<string, number>();
    for (const f of ev.findings.filter((x) => x.severity === "soft")) softRules.set(f.rule, (softRules.get(f.rule) ?? 0) + 1);
    if (softRules.size) opts.log(`  soft: ${[...softRules].map(([r, n]) => `${r} ${n}`).join(", ")}`);
  };
  const hardOf = (ev: Evaluated) => ev.findings.filter((f) => f.severity === "hard");

  /** 1단 결정적 치환, 2단 문단 재작성 */
  const ladder12 = async (ev: Evaluated, tried: Set<string>): Promise<Evaluated> => {
    // 1단
    let work = ev.work;
    let applied = 0;
    for (const f of hardOf(ev)) {
      if (!f.fix || !f.quote || tried.has(`1|${f.rule}|${f.quote}`)) continue;
      tried.add(`1|${f.rule}|${f.quote}`);
      if (work.includes(f.quote)) {
        work = work.replace(f.quote, f.fix.replace);
        applied++;
      }
    }
    if (applied) {
      ev = recheck(ev, work);
      opts.log(`  [수리 1단] 치환 ${applied}건`);
    }
    // 2단: 위치가 있는 hard 검출을 문단 단위로 묶는다
    const targets = hardOf(ev).filter((f) => f.quote && !tried.has(`2|${f.rule}|${f.quote}`));
    if (!targets.length) return ev;
    const paras = paragraphs(ev.work);
    const byPara = new Map<number, Finding[]>();
    for (const f of targets) {
      tried.add(`2|${f.rule}|${f.quote}`);
      const idx = paras.findIndex((p) => quoteInText(f.quote, stripTags(p).text) || p.includes(f.quote!));
      if (idx < 0) continue;
      if (!byPara.has(idx)) byPara.set(idx, []);
      byPara.get(idx)!.push(f);
    }
    // 사실·계약 hard가 든 문단을 먼저 수리하고, 문체 전용 문단은 별도 횟수로 돌린다
    const ordered = [...byPara.entries()].sort((a, b) => Number(a[1].every((f) => isStyleRule(f.rule))) - Number(b[1].every((f) => isStyleRule(f.rule))));
    for (const [idx, fs] of ordered) {
      const styleOnly = fs.every((f) => isStyleRule(f.rule));
      if (styleOnly) {
        if (styleRepairCalls <= 0) continue;
        styleRepairCalls--;
      } else {
        if (factRepairCalls <= 0) continue;
        factRepairCalls--;
      }
      const asm = extend(base, [
        { role: "assistant", content: ev.work },
        { role: "user", content: rewriteTask(paras[idx]!, fs.map((f) => `${f.message}${f.quote ? ` ("${f.quote}")` : ""}`), { prev: paras[idx - 1], next: paras[idx + 1] }) },
      ]);
      const r = await caller.call("write", "rewrite", asm);
      const fixed = r.text.trim();
      if (fixed) paras[idx] = fixed;
      opts.log(`  [수리 2단] 문단 ${idx + 1} 재작성 (${fs.map((f) => f.rule).join(", ")})`);
    }
    return recheck(ev, paras.join("\n\n"));
  };

  let ev = await full(draft.text, draft.finish);
  const first = ev;
  report("검사", ev);
  // 시나리오의 오류는 본문을 고쳐서는 없어지지 않는다. 다시 쓸 횟수가 남았으면 수리하지 않고 시나리오로 돌아간다.
  // 횟수를 다 썼으면 다른 hard처럼 수리해 보고, 남으면 표시하고 수용한다
  const flaws = ev.findings.filter((f) => f.rule === "scenario.flaw");
  if (mode.replan && flaws.length) return { first, final: ev, replan: flaws };
  const tried = new Set<string>();
  ev = await ladder12(ev, tried);

  // 3단 전체 재생성: 문체가 아닌 hard가 남았을 때 한 번 (문체 규칙은 2단까지, 7부 6절)
  const blocking = hardOf(ev).filter((f) => !isStyleRule(f.rule));
  if (blocking.length && factRepairCalls > 0) {
    factRepairCalls--;
    opts.log(`  [수리 3단] 전체 재생성 (${blocking.map((f) => f.rule).join(", ")})`);
    const regen = writeMessages(ctx, contract, { avoid: blocking.map((f) => f.message) });
    const r = await caller.call("write", "regenerate", regen);
    let ev2 = await full(r.text.trim(), r.finish);
    ev2 = await ladder12(ev2, new Set());
    // 줄지 않으면 hard가 적은 쪽 (3부 7.1절 규칙 2)
    if (hardOf(ev2).length <= hardOf(ev).length) ev = ev2;
    else opts.log("  재생성본이 더 나빠 이전 것을 씁니다");
  }
  report("최종", ev);
  step({ stage: "repair", unit: contract.id, status: "done", output: output({ kind: "draft", draft: ev.work }), calls: [], started: nowIso() });
  return { first, final: ev };
}

// ────────────────────────────────────────── 집계, 교정 지침, 문체 판정 (7부 9절)

export function countNote(node: Id, run: string, findings: Finding[], chars: number): CountNote {
  const counts: Record<string, number> = {};
  const terms: Record<string, string[]> = {};
  for (const f of findings) {
    // 검수의 style.tell은 종류마다 장면당 1건으로 센다 (문단 구성과 같은 문턱)
    if (f.source === "llm" && f.rule === "style.tell") {
      counts[`${f.rule}/${f.sub ?? ""}`] = 1;
      continue;
    }
    if (f.source !== "code" || !STYLE_NOTE_RULES.has(f.rule)) continue;
    const key = f.rule.startsWith("style.banned") ? f.rule : `${f.rule}/${f.sub ?? ""}`;
    counts[key] = (counts[key] ?? 0) + 1;
    if (f.rule.startsWith("style.banned") && f.quote) (terms[key] ??= []).push(f.quote);
  }
  return { kind: "counts", node, run, chars, counts, terms };
}

const isStructuralGuide = (k: string) =>
  k.startsWith("style.paragraph/") || k.startsWith("style.rhythm/") || k.startsWith("style.tell/") || k.startsWith("style.repeat/");

const BANNED_GUIDE_TEXT =
  "상투적 신체 반응이나 관용 묘사 대신, 지금 장면의 상황에 맞는 구체적인 동작과 감각으로 감정을 드러낸다.";

export function styleGuides(ctx: Ctx): string[] {
  const cfg = ctx.work.config.style;
  if (!cfg.enabled || cfg.maxGuides <= 0) return [];
  const byNode = new Map<Id, CountNote>();
  for (const n of ctx.work.countNotes()) byNode.set(n.node, n);
  const recorded = ctx.path.map((n) => byNode.get(n.id)).filter((x): x is CountNote => !!x);
  const on = new Map<string, number>();

  for (let i = 0; i < recorded.length; i++) {
    const win = recorded.slice(Math.max(0, i - cfg.window + 1), i + 1);
    const winChars = win.reduce((s, n) => s + (n.chars > 0 ? n.chars : 0), 0);
    const keys = new Set([...on.keys(), ...win.flatMap((n) => Object.keys(n.counts))]);
    for (const k of keys) {
      const sum = win.reduce((s, n) => s + (n.counts[k] ?? 0), 0);
      const structural = isStructuralGuide(k);
      // 낱말 규칙은 1,000자당 빈도로 정규화해 긴 장면 편향을 막는다
      const score = structural || winChars <= 0 ? sum : (sum / Math.max(winChars, 500)) * 1000;
      const hit = structural || winChars <= 0 ? sum >= cfg.threshold : sum >= cfg.threshold && score >= 1;
      if (hit || on.has(k)) on.set(k, score);
    }
    for (const k of [...on.keys()]) {
      const tail = recorded.slice(Math.max(0, i - cfg.offAfter + 1), i + 1);
      if (tail.length >= cfg.offAfter && tail.every((n) => !n.counts[k])) on.delete(k);
    }
  }

  const renderKey = (k: string): string | undefined => {
    // 금지어를 집필 프롬프트에 직접 나열하면 각인 역효과가 나므로 긍정형 대안 지침으로 바꾼다
    if (k.startsWith("style.banned")) return BANNED_GUIDE_TEXT;
    return GUIDE_TEXT[k];
  };

  const sortEntries = (list: [string, number][]) =>
    list
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k]) => renderKey(k))
      .filter((x): x is string => !!x);

  const structPool = sortEntries([...on.entries()].filter(([k]) => isStructuralGuide(k)));
  const lexPool = sortEntries([...on.entries()].filter(([k]) => !isStructuralGuide(k)));

  // 경로에서 가장 최근에 닫힌 챕터의 문체 판정 (7부 7.5절 → 9절). 본문 노드로 맞춘다 (편집 뒤 다시 붙은 경로 포함)
  const onPath = new Set(ctx.path.map((n) => n.sameAs ?? n.id));
  const judge = ctx.work.judgeNotes().filter((j) => onPath.has(j.node)).pop();
  const judgePool: string[] = [];
  for (const f of judge?.findings ?? []) {
    const base = JUDGE_TEXT[f.rule] ?? f.message;
    const label = f.message && f.message !== f.rule && f.message !== base ? `${base} (지난 장 지적: ${f.message})` : base;
    if (!judgePool.includes(label)) judgePool.push(label);
  }

  // 구조 지침과 낱말 지침에 슬롯을 나눠 배정한다 (낱말 횟수가 구조 지침과 챕터 판정을 밀어내지 않게)
  const out: string[] = [];
  const pushUnique = (list: string[], limit: number) => {
    let added = 0;
    for (const item of list) {
      if (out.length >= cfg.maxGuides || added >= limit) break;
      if (out.includes(item)) continue;
      out.push(item);
      added++;
    }
  };

  const reserveJudge = judgePool.length > 0 && cfg.maxGuides >= 2 ? 1 : 0;
  const avail = cfg.maxGuides - reserveJudge;
  const structMax = Math.ceil(avail / 2);
  const lexMax = Math.floor(avail / 2);

  pushUnique(structPool, structMax);
  pushUnique(lexPool, lexMax);
  if (reserveJudge) pushUnique(judgePool, reserveJudge);
  // 남은 슬롯이 있으면 구조 → 판정 → 낱말 순으로 채운다
  pushUnique(structPool, cfg.maxGuides);
  pushUnique(judgePool, cfg.maxGuides);
  pushUnique(lexPool, cfg.maxGuides);
  return out;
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

/** 챕터가 닫힐 때의 문체 판정 (7부 7.5절). 실패해도 다시 시도하지 않는다 */
export async function styleJudge(work: Work, bible: Bible, caller: Caller, run: RunRecord, last: Node, opts: RunOptions, step: Step) {
  const path = work.path(last.id);
  const scenes = path.filter((n) => n.body && n.chapter === last.chapter);
  const view = computeState(work, bible, path);
  const ctx: Ctx = { work, bible, view, path, summaries: [] };
  const started = nowIso();
  // 문체 판정: 모델이 쓴 장면만 (7부 7.5절)
  const modelScenes = scenes.filter((n) => n.by === "model" && !n.revises);
  if (!modelScenes.length) return;
  const j = await caller.call("review", "style-judge", judgeMessages(ctx, modelScenes.map((n) => n.body!)));
  const raw = parseJsonObject<{ findings?: { rule?: string; quote?: string; message?: string }[] }>(j.text);
  const all = modelScenes.map((n) => n.body!).join("\n");
  const findings = (raw?.findings ?? [])
    .filter((f) => f.rule?.startsWith("style.judge.") && quoteInText(f.quote, all))
    .map((f) => ({ rule: f.rule!, quote: f.quote!, message: f.message ?? f.rule! }));
  work.addCountNote({ kind: "judge", node: last.id, chapter: last.chapter ?? "", run: run.id, findings });
  step({ stage: "style-judge", unit: last.id, status: raw ? "done" : "failed", calls: [j.callId], started, note: `판정 ${findings.length}건` });
  opts.log(`  문체 판정 ${findings.length}건을 다음 챕터의 지침으로 넘깁니다`);
}
