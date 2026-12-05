// 초안 정량 지표 및 결정적 코드 검사(Draft Lint).
// LLM 호출 없이 초안 단계별 결함(국소 자동 수리용 키 포함)과 1~2계층 정량 지표를 계산한다.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadBible, loadDefaultBanned, type BannedEntry, type Bible } from "../../core/bible.ts";
import { runChecks } from "../../core/style/engine.ts";
import { DEFAULT_BANNED_FILE, LATIN_ALLOW } from "../../core/style/rules-prose.ts";
import { readText } from "../../core/util.ts";
import { draftToBible, validateDraft, writeDraftFiles, type DraftContent } from "./draft.ts";
import type { CharactersValue, PlotValue, RelationsValue, StageId, StageValues, StyleValue, WorldValue } from "./draft-flow.ts";

const DRAFT_CHECK_RULES = new Set([
  "style.banned.default",
  "style.passive",
  "style.passive.loose",
  "style.translationese",
  "style.contrast",
  "style.explanatory",
  "form.script",
  "form.meta",
]);

let cachedBanned: BannedEntry[] | undefined;
function defaultBanned(): BannedEntry[] {
  if (!cachedBanned) {
    cachedBanned = existsSync(DEFAULT_BANNED_FILE) ? loadDefaultBanned(readFileSync(DEFAULT_BANNED_FILE, "utf8")) : [];
  }
  return cachedBanned;
}

/** 초안 텍스트에 기존 codeCheck의 문체·문자·메타 규칙만 적용한다 */
export function lintStyleText(text: string): { rule: string; sub?: string; quote?: string; message: string }[] {
  if (!text.trim()) return [];
  const findings = runChecks({
    text,
    speech: [],
    leaks: [],
    names: new Map(),
    address: [],
    recent: [],
    banned: defaultBanned(),
    allowLatin: new Set(LATIN_ALLOW),
    finish: "complete",
    overrides: {},
  });
  return findings
    .filter((f) => DRAFT_CHECK_RULES.has(f.rule))
    .map((f) => ({ rule: f.rule, sub: f.sub, quote: f.quote, message: f.message }));
}

// ── 한국어 내용어 추출 (인물 동질화 측정용)

const STOPWORDS = new Set([
  "있다", "없다", "한다", "된다", "이다", "않는다", "못한다", "보인다", "보이며", "쓰며", "쓴다", "말한다", "말투",
  "사람", "인물", "자신", "상대", "모두", "항상", "자주", "가끔", "먼저", "다시", "함께", "서로", "때문", "정도",
  "경우", "방식", "태도", "모습", "생각", "마음", "감정", "행동", "이야기", "상황", "자리", "시간", "동안", "앞에서",
  "존댓말", "반말", "혼용", "어미", "문장", "짧은", "길게", "대한", "위해", "통해", "따라", "보다", "처럼", "같은",
  "하나", "둘", "여러", "다른", "모든", "어떤", "이런", "그런", "저런", "그냥", "조금", "매우", "아주", "가장",
  "먼저", "먼저", "직접", "스스로", "사이", "관계", "주인공", "성격", "습관", "버릇", "직업", "나이",
]);

const PARTICLE_SUFFIX = /(?:에서는|으로는|에게는|까지는|부터는|이라는|라고는|에서|으로|에게|까지|부터|처럼|보다|하고|이나|이며|이며|이고|지만|하며|하는|되는|적인|들의|들을|들은|들이|으로|로써|로서|이다|였다|한다|된다|는다|은|는|이|가|을|를|의|에|와|과|도|만|로)$/;

/** 2자 이상 한국어 핵심어(어근 근사)를 추출한다 */
export function extractContentTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const raw of text.split(/[^가-힣]+/)) {
    if (raw.length < 2) continue;
    let w = raw.replace(PARTICLE_SUFFIX, "");
    if (w.length < 2) w = raw;
    if (w.length < 2 || STOPWORDS.has(w)) continue;
    tokens.push(w);
  }
  return tokens;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

/** AI 초안에서 인물·아웃라인을 납작하게 만드는 대표 절차·태도 편중어 */
const PROCEDURAL_CLICHES = ["확인", "기록", "장부", "점검", "수첩", "단정", "신중", "절차"];

/** 주요 인물 목록에서 과반수 공유 키워드와 쌍별 어휘 겹침률을 계산한다. exclude는 인물·장소 이름 등 작품 고유명사 */
export function measureHomogeneity(
  charTexts: { name: string; text: string }[],
  exclude: Set<string> = new Set(),
): { sharedKeywords: { word: string; count: number; characters: string[] }[]; pairwiseLexicalOverlap: number; proceduralHits: { word: string; count: number; characters: string[] }[] } {
  if (charTexts.length < 2) return { sharedKeywords: [], pairwiseLexicalOverlap: 0, proceduralHits: [] };
  const sets = charTexts.map((c) => ({
    name: c.name,
    set: new Set(extractContentTokens(c.text).filter((w) => !exclude.has(w))),
  }));
  const docFreq = new Map<string, string[]>();
  for (const { name, set } of sets) {
    for (const w of set) {
      const list = docFreq.get(w) ?? [];
      list.push(name);
      docFreq.set(w, list);
    }
  }
  // 주요 인물 3명 이상이면 과반수(최소 3명)에 공통 등장하는 핵심어를 동질화 신호로 본다
  const threshold = charTexts.length >= 3 ? Math.max(3, Math.ceil(charTexts.length * 0.6)) : 2;
  const sharedKeywords = [...docFreq.entries()]
    .filter(([, names]) => names.length >= threshold)
    .map(([word, characters]) => ({ word, count: characters.length, characters }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));

  // 절차·태도 편중어는 2명 이상에게만 겹쳐도 잡아낸다
  const proceduralHits = PROCEDURAL_CLICHES
    .map((word) => {
      const characters = charTexts.filter((c) => c.text.includes(word)).map((c) => c.name);
      return { word, count: characters.length, characters };
    })
    .filter((x) => x.count >= 2)
    .sort((a, b) => b.count - a.count);

  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      sum += jaccard(sets[i]!.set, sets[j]!.set);
      pairs++;
    }
  }
  return { sharedKeywords, pairwiseLexicalOverlap: pairs ? Number((sum / pairs).toFixed(3)) : 0, proceduralHits };
}

/** 인물별 예시 대사의 평균 어절 길이 표준편차 */
function dialogueLengthStd(linesByChar: string[][]): number {
  const avgs = linesByChar
    .filter((ls) => ls.length > 0)
    .map((ls) => ls.reduce((s, l) => s + l.trim().split(/\s+/).filter(Boolean).length, 0) / ls.length);
  if (avgs.length < 2) return 0;
  const mean = avgs.reduce((a, b) => a + b, 0) / avgs.length;
  const variance = avgs.reduce((s, x) => s + (x - mean) ** 2, 0) / avgs.length;
  return Number(Math.sqrt(variance).toFixed(2));
}

// ── 단계별 실시간 Lint (국소 자동 수리 트리거용)

export interface LintIssue {
  code: string;
  severity: "error" | "warn";
  /** redoMessages에 바로 넘길 수 있는 항목 키 (예: "characters:2", "examples:0") */
  key?: string;
  message: string;
}

const ID_RE = /^ent_[a-z0-9_]+$/;

/**
 * 단계 생성 직후 결정적 검사를 돌린다.
 * severity === "error"인 항목은 국소 자동 수리(redoMessages) 대상이 된다.
 */
export function lintStage(
  stage: StageId,
  value: unknown,
  inputs: Partial<StageValues> = {},
): LintIssue[] {
  const issues: LintIssue[] = [];
  const charNames = new Set<string>();
  const majorNames: string[] = [];
  if (inputs.characters) {
    for (const c of inputs.characters.characters) {
      if (c.name) charNames.add(c.name);
      for (const a of c.aliases) if (a) charNames.add(a);
      if (c.major && c.name) majorNames.push(c.name);
    }
  }

  if (stage === "world") {
    const v = value as WorldValue;
    const ids = new Set<string>();
    v.places.forEach((p, i) => {
      const key = `places:${i}`;
      if (p.id && !ID_RE.test(p.id)) issues.push({ code: "id.format", severity: "error", key, message: `장소 '${p.name}'의 id '${p.id}' 형식이 잘못됨` });
      if (p.id && ids.has(p.id)) issues.push({ code: "id.dup", severity: "error", key, message: `장소 id '${p.id}'가 중복됨` });
      if (p.id) ids.add(p.id);
      const attrs = new Set<string>();
      for (const f of [...p.traits, ...p.events]) {
        if (!f.attr.trim()) issues.push({ code: "attr.empty", severity: "error", key, message: `장소 '${p.name}'에 빈 속성 이름이 있음` });
        else if (attrs.has(f.attr.trim())) issues.push({ code: "attr.dup", severity: "error", key, message: `장소 '${p.name}'의 속성 '${f.attr}'이(가) 중복됨` });
        attrs.add(f.attr.trim());
      }
      const defects = lintStyleText([p.summary, ...p.traits.map((t) => t.value), ...p.events.map((e) => e.value)].join("\n"));
      if (defects.length >= 2) issues.push({ code: "style.defect", severity: "warn", key, message: `장소 '${p.name}'에 문체 결함 ${defects.length}건 (${defects[0]!.message})` });
    });
    v.rules.forEach((r, i) => {
      const defects = lintStyleText(r.text);
      if (defects.length) issues.push({ code: "style.defect", severity: "warn", key: `rules:${i}`, message: `규칙 '${r.title ?? i + 1}'에 문체 결함 (${defects[0]!.message})` });
    });
  }

  if (stage === "characters") {
    const v = value as CharactersValue;
    if (!v.characters.some((c) => c.major)) {
      issues.push({ code: "cast.no-major", severity: "error", message: "주요 인물(major: true)이 한 명도 없음" });
    }
    const seenNames = new Set<string>();
    v.characters.forEach((c, i) => {
      const key = `characters:${i}`;
      if (c.id && !ID_RE.test(c.id)) issues.push({ code: "id.format", severity: "error", key, message: `인물 '${c.name}'의 id '${c.id}' 형식이 잘못됨` });
      for (const n of [c.name, ...c.aliases]) {
        if (!n) continue;
        if (/[,\[\]():\n]/.test(n)) issues.push({ code: "name.bad", severity: "error", key, message: `인물 '${c.name}' 이름/별칭 '${n}'에 금지 문자 포함` });
        if (seenNames.has(n)) issues.push({ code: "name.dup", severity: "error", key, message: `이름/별칭 '${n}'이(가) 다른 인물과 중복됨` });
        seenNames.add(n);
      }
      const attrs = new Set<string>();
      for (const f of c.traits) {
        if (!f.attr.trim()) issues.push({ code: "attr.empty", severity: "error", key, message: `인물 '${c.name}'에 빈 속성 이름이 있음` });
        else if (attrs.has(f.attr.trim())) issues.push({ code: "attr.dup", severity: "error", key, message: `인물 '${c.name}'의 속성 '${f.attr}'이(가) 중복됨` });
        attrs.add(f.attr.trim());
      }
      if (!c.major && c.traits.length > 6) {
        issues.push({ code: "budget.traits", severity: "warn", key, message: `비주요 인물 '${c.name}'의 특성이 ${c.traits.length}개로 많음 (본문 예산 초과 위험)` });
      }
      const defects = lintStyleText([c.summary, ...c.traits.map((t) => t.value), c.inner ?? ""].join("\n"));
      if (defects.length >= 2) issues.push({ code: "style.defect", severity: "warn", key, message: `인물 '${c.name}'에 문체 결함 ${defects.length}건 (${defects[0]!.message})` });
    });

    const majors = v.characters.filter((c) => c.major);
    const properNouns = new Set<string>();
    for (const c of v.characters) for (const n of [c.name, ...c.aliases]) for (const t of extractContentTokens(n)) properNouns.add(t);
    for (const p of inputs.world?.places ?? []) for (const n of [p.name, ...p.aliases]) for (const t of extractContentTokens(n)) properNouns.add(t);
    const hom = measureHomogeneity(
      majors.map((c) => ({ name: c.name, text: [c.summary, ...c.traits.map((t) => t.value)].join(" ") })),
      properNouns,
    );
    let lastMajorIdx = -1;
    for (let i = v.characters.length - 1; i >= 0; i--) {
      if (v.characters[i]!.major) {
        lastMajorIdx = i;
        break;
      }
    }
    if (hom.proceduralHits.length > 0) {
      const top = hom.proceduralHits.slice(0, 3).map((k) => `'${k.word}'(${k.count}명)`).join(", ");
      issues.push({
        code: "cast.procedural",
        severity: "warn",
        key: lastMajorIdx >= 0 ? `characters:${lastMajorIdx}` : undefined,
        message: `여러 인물이 절차·기록 행위(${top})에 편중됨. 확인·기록·점검 대신 행동·거래·회피 등 다른 방식으로 바꾸세요`,
      });
    } else if (hom.sharedKeywords.length > 0) {
      const top = hom.sharedKeywords.slice(0, 3).map((k) => `'${k.word}'(${k.count}명)`).join(", ");
      issues.push({
        code: "cast.homogeneity",
        severity: "warn",
        key: lastMajorIdx >= 0 ? `characters:${lastMajorIdx}` : undefined,
        message: `주요 인물 간 성격/특성 어휘가 중복됨: ${top}`,
      });
    }
  }

  if (stage === "relations") {
    const v = value as RelationsValue;
    const pairs = new Set<string>();
    v.relations.forEach((r, i) => {
      const key = `relations:${i}`;
      if (charNames.size && (!charNames.has(r.a) || !charNames.has(r.b))) {
        issues.push({ code: "ref.unknown", severity: "error", key, message: `관계에 인물 단계에 없는 이름이 있음 (${r.a}, ${r.b})` });
      }
      if (r.a === r.b) issues.push({ code: "rel.self", severity: "error", key, message: `관계가 자기 자신을 가리킴 (${r.a})` });
      const pair = [r.a, r.b].sort().join("|");
      if (pairs.has(pair)) issues.push({ code: "rel.dup", severity: "error", key, message: `관계 ${r.a}-${r.b}가 중복됨` });
      pairs.add(pair);
    });
    if (majorNames.length >= 4) {
      const maxPairs = (majorNames.length * (majorNames.length - 1)) / 2;
      const density = v.relations.length / maxPairs;
      if (density > 0.75) {
        issues.push({ code: "rel.dense", severity: "warn", message: `관계 밀도가 과다함 (${v.relations.length}/${maxPairs}, ${(density * 100).toFixed(0)}%)` });
      }
    }
    const addrPairs = new Set<string>();
    v.address.forEach((a, i) => {
      const key = `address:${i}`;
      if (charNames.size && (!charNames.has(a.from) || !charNames.has(a.to))) {
        issues.push({ code: "ref.unknown", severity: "error", key, message: `호칭에 없는 인물이 있음 (${a.from} → ${a.to})` });
      }
      const pk = `${a.from}>${a.to}`;
      if (addrPairs.has(pk)) issues.push({ code: "addr.dup", severity: "error", key, message: `호칭 ${a.from} → ${a.to}가 중복됨` });
      addrPairs.add(pk);
    });
  }

  if (stage === "plot") {
    const v = value as PlotValue;
    if (v.chapters.length > 0 && majorNames.length > 0) {
      const outlineText = v.chapters.map((ch) => `${ch.title} ${ch.points.join(" ")}`).join("\n");
      const missing = majorNames.filter((n) => !outlineText.includes(n));
      if (missing.length > 0) {
        issues.push({
          code: "plot.unused-cast",
          severity: "warn",
          key: `chapters:${v.chapters.length - 1}`,
          message: `주요 인물이 장별 아웃라인에 등장하지 않음: ${missing.join(", ")}`,
        });
      }
    }
    v.chapters.forEach((ch, i) => {
      if (!ch.points.length) issues.push({ code: "plot.empty-chapter", severity: "error", key: `chapters:${i}`, message: `${i + 1}장 항목이 비어 있음` });
    });
  }

  if (stage === "style") {
    const v = value as StyleValue;
    const VOCATIVE_SUFFIX = /^[가-힣]{1,5}\s?(?:씨|님|아|야|형|누나|오빠|언니|선배|대표님|사장님|팀장님|대리님|과장님|선생님|교수님|아가씨|도련님|어르신),/;
    const isVocativeLead = (line: string) => {
      const t = line.trim();
      if (VOCATIVE_SUFFIX.test(t)) return true;
      const head = t.match(/^([가-힣]{2,5}),/)?.[1];
      return !!head && charNames.has(head);
    };
    const IMPERATIVE_END = /(?:하세요|마세요|주세요|두세요|십시오|시오|해|마|둬|놔|말고|봐|내놔|넣어|맞춰|말해|남겨)[.!?\s]*$/;
    let totalLines = 0;
    let imperativeLines = 0;
    v.examples.forEach((ex, i) => {
      const key = `examples:${i}`;
      if (charNames.size && !charNames.has(ex.character)) {
        issues.push({ code: "ref.unknown", severity: "error", key, message: `예시에 없는 인물 '${ex.character}'이(가) 있음` });
      }
      if (!ex.lines.length) {
        issues.push({ code: "style.no-lines", severity: "error", key, message: `'${ex.character}'의 예시 대사가 비어 있음` });
      }
      if (ex.lines.length >= 3) {
        const vocCount = ex.lines.filter(isVocativeLead).length;
        if (vocCount / ex.lines.length >= 0.6) {
          issues.push({
            code: "style.vocative-lead",
            severity: "warn",
            key,
            message: `'${ex.character}'의 예시 대사 ${ex.lines.length}줄 중 ${vocCount}줄이 '호칭,'으로 기계적으로 시작함. 호칭 없이 바로 말하거나 도치·추임새·되묻기를 섞으세요`,
          });
        }
      }
      for (const l of ex.lines) {
        totalLines++;
        if (IMPERATIVE_END.test(l.trim())) imperativeLines++;
      }
      const defects = lintStyleText([...ex.scenes, ...ex.lines].join("\n"));
      const hardLike = defects.filter((d) => d.rule === "form.script" || d.rule === "form.meta" || d.rule === "style.passive");
      if (hardLike.length > 0) {
        issues.push({ code: "style.defect", severity: "error", key, message: `'${ex.character}' 예시에 심각한 결함 (${hardLike[0]!.message})` });
      } else if (defects.length >= 2) {
        issues.push({ code: "style.defect", severity: "warn", key, message: `'${ex.character}' 예시에 문체 결함 ${defects.length}건 (${defects[0]!.message})` });
      }
    });
    if (totalLines >= 6 && imperativeLines / totalLines >= 0.6) {
      const lastIdx = v.examples.length - 1;
      issues.push({
        code: "style.imperative-flat",
        severity: "warn",
        key: lastIdx >= 0 ? `examples:${lastIdx}` : undefined,
        message: `전체 예시 대사 ${totalLines}줄 중 ${imperativeLines}줄이 명령·요구형에 편중됨. 되묻기, 빈정댐, 한탄, 얼버무림, 말끝 흐림(…)을 섞으세요`,
      });
    }
    if (v.examples.length >= 2) {
      const std = dialogueLengthStd(v.examples.map((e) => e.lines));
      if (std < 1.2) {
        const lastIdx = v.examples.length - 1;
        issues.push({
          code: "style.flat-dialogue",
          severity: "warn",
          key: `examples:${lastIdx}`,
          message: `인물별 예시 대사의 평균 길이 편차가 작음(표준편차 ${std}). '${v.examples[lastIdx]!.character}'의 대사를 다른 인물과 뚜렷이 다른 길이(아주 짧게 3~5어절 또는 길게 12어절 이상)로 다시 쓰세요`,
        });
      }
    }
    v.principles.forEach((p, i) => {
      const defects = lintStyleText(p.text);
      if (defects.length) issues.push({ code: "style.defect", severity: "warn", key: `principles:${i}`, message: `서술 원칙 '${p.title ?? i + 1}'에 문체 결함 (${defects[0]!.message})` });
    });
  }

  return issues;
}

// ── 전체 초안 정량 지표 (1~2계층)

export interface DraftMetrics {
  valid: boolean;
  validationProblems: string[];
  bibleWarnings: string[];
  homogeneity: {
    majorCount: number;
    sharedKeywords: { word: string; count: number; characters: string[] }[];
    pairwiseLexicalOverlap: number;
    dialogueLengthStd: number;
  };
  cohesion: {
    castUtilization: number;
    unusedCharacters: string[];
    relationDensity: number;
    factsBudgetOverflow: { name: string; count: number; limit: number }[];
    chapterCount: number;
    avgPointsPerChapter: number;
  };
  style: {
    totalChars: number;
    defectCount: number;
    defectsPer1kChars: number;
    byRule: Record<string, number>;
    sampleDefects: string[];
  };
  /** 1~2계층 하한선 통과 여부 */
  pass: boolean;
}

/** DraftContent 전체의 1~2계층 정량 지표를 계산한다 (LLM 호출 0) */
export function measureDraft(
  c: DraftContent,
  opts: { statusAttrs?: string[]; factsPerEntity?: number } = {},
): DraftMetrics {
  const statusAttrs = opts.statusAttrs ?? [];
  const factsLimit = opts.factsPerEntity ?? 8;
  const validationProblems = validateDraft(c, statusAttrs);

  let bibleWarnings: string[] = [];
  if (!validationProblems.length) {
    const { files } = draftToBible(c, statusAttrs);
    const tmp = mkdtempSync(join(tmpdir(), "draft-lint-"));
    try {
      writeDraftFiles(tmp, files);
      bibleWarnings = loadBible(join(tmp, "bible"), statusAttrs, defaultBanned()).warnings;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  const majors = c.characters.filter((ch) => ch.major);
  const properNouns = new Set<string>();
  for (const e of [...c.characters, ...c.places]) for (const n of [e.name, ...e.aliases]) for (const t of extractContentTokens(n)) properNouns.add(t);
  const hom = measureHomogeneity(
    majors.map((ch) => ({ name: ch.name, text: [ch.summary, ...ch.traits.map((t) => t.value)].join(" ") })),
    properNouns,
  );
  const linesByChar = majors.map((ch) => c.examples.filter((e) => e.character === ch.id).flatMap((e) => e.lines));
  const dStd = dialogueLengthStd(linesByChar);

  const outlineText = [
    ...c.beats.map((b) => `${b.title ?? ""} ${b.text}`),
    ...(c.ending ?? []).map((b) => `${b.title ?? ""} ${b.text}`),
    ...c.chapters.map((ch) => `${ch.title} ${ch.points.join(" ")}`),
  ].join("\n");
  const nameTokens = (name: string, aliases: string[]) => {
    const out = [name, ...aliases].filter(Boolean);
    // 3글자 한글 이름(예: 서정호)은 성을 뺀 이름(정호), 공백이 있는 이름(예: 에스텔 로웬)은 앞 이름(에스텔)도 허용한다
    if (/^[가-힣]{3}$/.test(name)) out.push(name.slice(1));
    if (name.includes(" ")) {
      const first = name.split(/\s+/)[0];
      if (first && first.length >= 2) out.push(first);
    }
    return out;
  };
  const unusedCharacters = outlineText.trim()
    ? c.characters
        .filter((ch) => !nameTokens(ch.name, ch.aliases).some((n) => outlineText.includes(n)))
        .map((ch) => ch.name)
    : [];
  const castUtilization = c.characters.length ? Number(((c.characters.length - unusedCharacters.length) / c.characters.length).toFixed(3)) : 0;

  const maxPairs = majors.length >= 2 ? (majors.length * (majors.length - 1)) / 2 : 0;
  const relationDensity = maxPairs ? Number((c.relations.length / maxPairs).toFixed(3)) : 0;

  const factsBudgetOverflow: { name: string; count: number; limit: number }[] = [];
  for (const ch of c.characters) {
    if (ch.major) continue; // 주요 인물은 static 구역에 실려 factsPerEntity와 별도
    const relCount = c.relations.filter((r) => r.a === ch.id || r.b === ch.id).length;
    const total = ch.traits.length + relCount;
    if (total > factsLimit) factsBudgetOverflow.push({ name: ch.name, count: total, limit: factsLimit });
  }

  const chapterCount = c.chapters.length;
  const avgPointsPerChapter = chapterCount
    ? Number((c.chapters.reduce((s, ch) => s + ch.points.length, 0) / chapterCount).toFixed(2))
    : 0;

  const allText = [
    ...c.places.flatMap((p) => [p.summary, ...p.traits.map((t) => t.value), ...p.events.map((e) => e.value)]),
    ...c.rules.map((r) => r.text),
    ...c.characters.flatMap((ch) => [ch.summary, ...ch.traits.map((t) => t.value), ch.inner ?? ""]),
    ...c.relations.flatMap((r) => [r.text, r.textB ?? ""]),
    ...c.beats.map((b) => b.text),
    ...c.chapters.flatMap((ch) => ch.points),
    ...c.examples.flatMap((e) => [...e.scenes, ...e.lines]),
    ...c.principles.map((p) => p.text),
  ]
    .filter(Boolean)
    .join("\n");

  const defects = lintStyleText(allText);
  const byRule: Record<string, number> = {};
  for (const d of defects) byRule[d.rule] = (byRule[d.rule] ?? 0) + 1;
  const totalChars = allText.replace(/\s+/g, "").length;
  const defectsPer1kChars = totalChars ? Number(((defects.length / totalChars) * 1000).toFixed(2)) : 0;

  const valid = validationProblems.length === 0 && bibleWarnings.length === 0;
  const pass = valid && hom.sharedKeywords.length === 0 && unusedCharacters.length === 0 && factsBudgetOverflow.length === 0;

  return {
    valid,
    validationProblems,
    bibleWarnings,
    homogeneity: {
      majorCount: majors.length,
      sharedKeywords: hom.sharedKeywords,
      pairwiseLexicalOverlap: hom.pairwiseLexicalOverlap,
      dialogueLengthStd: dStd,
    },
    cohesion: {
      castUtilization,
      unusedCharacters,
      relationDensity,
      factsBudgetOverflow,
      chapterCount,
      avgPointsPerChapter,
    },
    style: {
      totalChars,
      defectCount: defects.length,
      defectsPer1kChars,
      byRule,
      sampleDefects: defects.slice(0, 5).map((d) => `${d.rule}: ${d.quote ?? d.message}`),
    },
    pass,
  };
}

/** 이미 확정된 작품 폴더(bible/ + plan/outline.md)에서 동일한 1~2계층 지표를 계산한다 */
export function measureBibleDir(
  workDir: string,
  opts: { statusAttrs?: string[]; factsPerEntity?: number } = {},
): DraftMetrics {
  const statusAttrs = opts.statusAttrs ?? [];
  const factsLimit = opts.factsPerEntity ?? 8;
  const bible: Bible = loadBible(join(workDir, "bible"), statusAttrs, defaultBanned());
  const outline = readText(join(workDir, "plan", "outline.md"));

  const persons = bible.entities.filter((e) => e.kind === "person");
  const majors = persons.filter((e) => e.major);

  const textOf = (id: string) =>
    [
      ...bible.notes.filter((n) => n.entity === id && !n.audience).map((n) => n.text),
      ...bible.facts.filter((f) => f.subject === id && f.category === "trait").map((f) => String(f.value)),
    ].join(" ");

  const properNouns = new Set<string>();
  for (const e of bible.entities) for (const n of [e.name, ...e.aliases]) for (const t of extractContentTokens(n)) properNouns.add(t);
  const hom = measureHomogeneity(
    majors.map((m) => ({ name: m.name, text: textOf(m.id) })),
    properNouns,
  );
  const linesByChar = majors.map((m) => bible.examples[m.id] ?? []);
  const dStd = dialogueLengthStd(linesByChar);

  const ending = readText(join(workDir, "plan", "ending.md"));
  const plotText = `${outline}\n${ending}`;
  const nameTokens = (name: string, aliases: string[]) => {
    const out = [name, ...aliases].filter(Boolean);
    if (/^[가-힣]{3}$/.test(name)) out.push(name.slice(1));
    return out;
  };
  const unusedCharacters = plotText.trim()
    ? persons.filter((p) => !nameTokens(p.name, p.aliases).some((n) => plotText.includes(n))).map((p) => p.name)
    : [];
  const castUtilization = persons.length ? Number(((persons.length - unusedCharacters.length) / persons.length).toFixed(3)) : 0;

  // 양쪽 엔티티에 기록된 관계를 쌍 단위로 중복 제거해 센다
  const relPairs = new Set<string>();
  for (const f of bible.facts) {
    if (f.category === "relation" && f.object) relPairs.add([f.subject, f.object].sort().join("|"));
  }
  const maxPairs = majors.length >= 2 ? (majors.length * (majors.length - 1)) / 2 : 0;
  const relationDensity = maxPairs ? Number((relPairs.size / maxPairs).toFixed(3)) : 0;

  const factsBudgetOverflow: { name: string; count: number; limit: number }[] = [];
  for (const p of persons) {
    if (p.major) continue;
    const count = bible.facts.filter((f) => f.subject === p.id && !f.audience).length;
    if (count > factsLimit) factsBudgetOverflow.push({ name: p.name, count, limit: factsLimit });
  }

  const chapterMatches = [...outline.matchAll(/^#\s+\d+장[^\n]*/gm)];
  const chapterCount = chapterMatches.length;
  const pointCount = [...outline.matchAll(/^-\s+.+$/gm)].length;
  const avgPointsPerChapter = chapterCount ? Number((pointCount / chapterCount).toFixed(2)) : 0;

  const allText = [
    ...bible.facts.map((f) => String(f.value)),
    ...bible.notes.map((n) => n.text),
    ...Object.values(bible.examples).flat(),
    ...bible.rules.map((r) => r.text),
    bible.instructions,
    outline,
  ]
    .filter(Boolean)
    .join("\n");

  const defects = lintStyleText(allText);
  const byRule: Record<string, number> = {};
  for (const d of defects) byRule[d.rule] = (byRule[d.rule] ?? 0) + 1;
  const totalChars = allText.replace(/\s+/g, "").length;
  const defectsPer1kChars = totalChars ? Number(((defects.length / totalChars) * 1000).toFixed(2)) : 0;

  const valid = bible.warnings.length === 0;
  const pass = valid && hom.sharedKeywords.length === 0 && unusedCharacters.length === 0 && factsBudgetOverflow.length === 0;

  return {
    valid,
    validationProblems: [],
    bibleWarnings: bible.warnings,
    homogeneity: {
      majorCount: majors.length,
      sharedKeywords: hom.sharedKeywords,
      pairwiseLexicalOverlap: hom.pairwiseLexicalOverlap,
      dialogueLengthStd: dStd,
    },
    cohesion: {
      castUtilization,
      unusedCharacters,
      relationDensity,
      factsBudgetOverflow,
      chapterCount,
      avgPointsPerChapter,
    },
    style: {
      totalChars,
      defectCount: defects.length,
      defectsPer1kChars,
      byRule,
      sampleDefects: defects.slice(0, 5).map((d) => `${d.rule}: ${d.quote ?? d.message}`),
    },
    pass,
  };
}
