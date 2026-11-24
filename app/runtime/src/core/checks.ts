// 코드 검사 (7부 3절). 정규식 계층만 쓴다. 출발 등급은 7부의 표, 작품 설정으로 덮어쓴다.

import type { BannedEntry } from "./bible.ts";
import type { AddressRule, Finding, Id, SceneContract, SpeechSpan } from "./types.ts";
import { newId } from "./util.ts";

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

/** 출발 등급 (7부 3절) */
export const DEFAULT_SEVERITY: Record<string, "hard" | "soft" | "off"> = {
  "style.banned.author": "hard",
  "style.banned.default": "soft",
  "style.passive": "hard",
  "style.passive.loose": "soft",
  "style.translationese": "soft",
  "style.pronoun": "soft",
  "style.repeat": "soft",
  "style.ending": "soft",
  "style.paragraph": "soft",
  "voice.register": "soft",
  "cast.outside": "soft",
  "form.script": "hard",
  "form.latin": "soft",
  "form.meta": "hard",
  "form.refusal": "hard",
  "form.tag-leak": "hard",
  "form.truncated": "hard",
  "form.tag-missing": "soft",
  "form.length": "soft",
};

/** 문체 교정의 입력으로 세는 규칙 (7부 3.2절. style.ending은 사용자 결정으로 뺀다) */
export const STYLE_NOTE_RULES = new Set([
  "style.banned.author", "style.banned.default", "style.passive", "style.passive.loose",
  "style.translationese", "style.pronoun", "style.repeat", "style.paragraph",
]);

/** 문단 구성 기준값 (2026-11-16 사용자 승인) */
const PARAGRAPH_DIALOGUE_MIN = 6; // 대사가 든 문단이 이만큼은 있어야 본다
const PARAGRAPH_DIALOGUE_LONE = 0.85; // 그중 대사만 있는 문단의 비율
const PARAGRAPH_NARRATION_MIN = 8; // 서술 문단이 이만큼은 있어야 본다
const PARAGRAPH_NARRATION_MID = 0.8; // 그중 2~4문장 문단의 비율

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

/** 문체 규칙의 hard는 문단 재작성까지만 간다 (7부 6절) */
export const isStyleRule = (rule: string) => rule.startsWith("style.");

const QUOTE_RE = /["“][^"“”]*["”]/g;
function quoteSpans(text: string) {
  return [...text.matchAll(QUOTE_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, inner: m[0].slice(1, -1) }));
}
const inSpans = (pos: number, spans: { start: number; end: number }[]) => spans.some((s) => pos >= s.start && pos < s.end);
function narrationOnly(text: string) {
  let out = text;
  for (const s of quoteSpans(text)) out = out.slice(0, s.start) + " ".repeat(s.end - s.start) + out.slice(s.end);
  return out;
}

type Raw = Omit<Finding, "id" | "source" | "severity">;

function regexHits(text: string, rule: string, sub: string, re: RegExp, message: string, opts: { skipQuotes?: boolean } = {}): Raw[] {
  const spans = opts.skipQuotes ? quoteSpans(text) : [];
  const out: Raw[] = [];
  for (const m of text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))) {
    if (opts.skipQuotes && inSpans(m.index!, spans)) continue;
    out.push({ rule, sub, quote: m[0], message });
  }
  return out;
}

// 이중 피동 (실험 2의 R2를 확정 패턴과 느슨한 패턴으로 나눔)
const PASSIVE_RE = /(?:되어|잊혀|보여|쓰여|놓여|불려|열려|닫혀|짜여|나뉘어|갈려|읽혀|믿겨|씌어)(?:지|져|졌|진|질)|돼(?:져|졌|진|질)/g;
const PASSIVE_FIX: Record<string, string> = {
  되어진: "된", 되어졌: "되었", 잊혀진: "잊힌", 잊혀졌: "잊혔", 보여진: "보인", 보여졌: "보였",
  쓰여진: "쓰인", 쓰여졌: "쓰였", 놓여진: "놓인", 놓여졌: "놓였", 불려진: "불린", 불려졌: "불렸",
  열려진: "열린", 열려졌: "열렸", 닫혀진: "닫힌", 닫혀졌: "닫혔", 읽혀진: "읽힌", 읽혀졌: "읽혔",
};

const TRANSLATIONESE: [string, RegExp][] = [
  ["~에 대해", /[가-힣]+에\s?대(?:해|하여|한)/g],
  ["~을 가지다", /(?:생각|감정|의문|관심|의견|기억|느낌|믿음|확신|두려움|희망|호기심|의심|자신감)[을를]\s?(?:가지|갖)/g],
  ["~로부터", /[가-힣]+(?:으로|로)부터/g],
  ["그녀", /그녀(?:[는가를의에도와]|에게|들)?/g],
  ["~에 의해", /[가-힣]+에\s?의(?:해|하여|한)/g],
  ["~지 않을 수 없었다", /지\s?않을\s?수\s?없었/g],
];

const META: [string, RegExp][] = [
  ["생각 태그", /<(think|thinking|thought|reasoning)>[\s\S]*?<\/\1>|<\/?(?:think|thinking|thought|reasoning)>/gi],
  ["메타 머리말", /(?:^|\n)\s*(?:Thoughts?|Reasoning|Analysis|Note|Response)\s*:/gi],
  ["OOC", /[(\[]\s*OOC/gi],
  ["역할 접두", /(?:^|\n)\s*(?:assistant|user|system)\s*:/gi],
  ["AI 자기 언급", /(?:AI로서|언어\s?모델|저는\s?AI|As an AI)/gi],
];

const LATIN_ALLOW = ["OK", "AI", "SNS", "CCTV", "TV", "PC", "CPU", "GPS", "DNA", "ID", "USB"];

const HONORIFIC_END = /(?:요|니다|니까|세요|십시오|시오|죠)[.!?…~\s]*$/;
const PLAIN_END = /(?:[다아어야지냐니자라해게걸까군나네래]|구나|거든|잖아|는데|던데)[.!?…~\s]*$/;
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

  // 이중 피동
  for (const m of text.matchAll(PASSIVE_RE)) {
    const fix = PASSIVE_FIX[m[0]];
    raws.push({ rule: "style.passive", sub: "이중 피동", quote: m[0], message: `이중 피동: ${m[0]}`, fix: fix ? { replace: fix } : undefined });
  }
  raws.push(...regexHits(text, "style.passive.loose", "-지게 되다", /[가-힣]*[가-힣](?<!가)지게\s?되/g, "'-지게 되다' 피동"));

  for (const [sub, re] of TRANSLATIONESE) raws.push(...regexHits(text, "style.translationese", sub, re, `번역투: ${sub}`));

  // 대명사 밀도
  const words = narr.split(/\s+/).filter((w) => /[가-힣]/.test(w)).length;
  const pron = [...narr.matchAll(/(?<![가-힣])(?:그녀|그들|그)(?:는|가|를|의|에게|도|와|만)(?![가-힣])/g)];
  if (words && (pron.length / words) * 100 > 3)
    raws.push({ rule: "style.pronoun", sub: "대명사 밀도", quote: pron[0]?.[0], message: `대명사 밀도 100어절당 ${((pron.length / words) * 100).toFixed(1)}` });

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

  // 종결어미 반복 (기록만. 문체 교정에 넣지 않는다)
  const sents = narr.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter((s) => /[가-힣]/.test(s));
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
    const { min, max } = input.contract.length;
    if (n < min) raws.push({ rule: "form.length", sub: "짧음", message: `${n}자. 최소 ${min}자` });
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
