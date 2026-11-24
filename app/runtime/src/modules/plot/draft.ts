// 작품 초안의 값 구조와 bible 변환 (8부 2~3절). LLM을 부르지 않는다.
// 단계마다 승인한 값을 모은 것이 DraftContent이고, 확정할 때 이것을 bible 파일로 바꾼다.

import { join } from "node:path";
import type { Id } from "../../core/types.ts";
import { writeTextAtomic } from "../../core/util.ts";

export interface DraftFact {
  attr: string;
  value: string;
}

/** 배경이 되는 장소 (3단계) */
export interface DraftPlace {
  id: Id;
  name: string;
  aliases: string[];
  summary: string;
  traits: DraftFact[];
  /** 과거에 일어난 일 (예: 18년 전 실종 사건) */
  events: DraftFact[];
}

export interface DraftRule {
  title?: string;
  text: string;
}

/** 인물 (4단계). traits에는 나이, 직업, 성격, 습관, 감정 표현, 버릇, 말투 같은 드러난 특성을 둔다 (8부 11.3절) */
export interface DraftCharacter {
  id: Id;
  name: string;
  aliases: string[];
  major: boolean;
  summary: string;
  traits: DraftFact[];
  /** 마음속 갈등. 본인만 아는 사실('속마음')로 쓴다. 그 인물이 시점 인물인 장면에만 실린다 */
  inner?: string;
}

/** 두 인물의 관계 (5단계). 양쪽 파일에 쓴다. textB가 있으면 b 쪽에는 그 문장을 쓴다 */
export interface DraftRelation {
  a: Id;
  b: Id;
  text: string;
  textB?: string;
}

/** 숨기는 사실 (5단계). knownTo가 비면 아무도 모른다 (시점 인물 자신도 모르는 사실) */
export interface DraftSecret {
  owner: Id;
  attr: string;
  text: string;
  knownTo: Id[];
}

export type DraftRegister = "존댓말" | "반말" | "혼용";

export interface DraftAddress {
  from: Id;
  to: Id;
  terms: string[];
  register?: DraftRegister;
}

/** 인물별 예시 (7단계) */
export interface DraftExample {
  character: Id;
  /** 행동 예시. 짧은 장면 문단 */
  scenes: string[];
  /** 예시 대사. 따옴표는 붙이지 않고 말만 적는다 */
  lines: string[];
}

export interface DraftBeat {
  title?: string;
  text: string;
}

export interface DraftChapter {
  title: string;
  points: string[];
}

export interface DraftBanned {
  phrase: string;
  replace?: string;
}

export interface DraftContent {
  title: string;
  genre?: string;
  /** 시점을 정하는 문장 (예: "서윤하의 1인칭 시점으로 쓴다.") */
  pov: string;
  places: DraftPlace[];
  rules: DraftRule[];
  characters: DraftCharacter[];
  relations: DraftRelation[];
  secrets: DraftSecret[];
  address: DraftAddress[];
  beats: DraftBeat[];
  /** 반전과 결말. outline.md가 아니라 plan/ending.md에 쓴다 (기획이 마지막 장에서만 본다) */
  ending?: DraftBeat[];
  chapters: DraftChapter[];
  examples: DraftExample[];
  /** 서술 원칙. 작품 고유한 것만 */
  principles: DraftRule[];
  /** 문체 예문. 비워 둘 수 있다 */
  voice: string;
  banned: DraftBanned[];
}

export interface DraftBible {
  /** 작품 폴더 기준 경로 → 내용 */
  files: Record<string, string>;
  /** 비어 있어야 확정할 수 있다 */
  problems: string[];
}

const REGISTERS = new Set(["존댓말", "반말", "혼용"]);
const ID_RE = /^ent_[a-z0-9_]+$/;
/** 이름과 별칭에 쓰면 머리말이나 구역 옵션이 깨지는 글자 */
const NAME_BAD = /[,\[\]():\n]/;

/** 받침에 맞는 조사를 붙인다. 한글로 끝나지 않으면 받침 없는 쪽을 쓴다 */
function josa(word: string, withFinal: string, without: string): string {
  const c = word.charCodeAt(word.length - 1);
  return word + (c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? withFinal : without);
}
/** 따옴표로 감싸고 조사를 붙인다 */
const q = (word: string, withFinal: string, without: string) => "'" + word + "'" + josa(word, withFinal, without).slice(word.length);

/** 한 줄로 만든다 */
const line = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** 한 문단으로 만든다. 목록이나 제목으로 읽히지 않게 줄 머리의 표지를 뗀다 */
const para = (s: string | undefined) => line(s).replace(/^(?:[-#]+\s*)+/, "");
const factLine = (f: DraftFact) => `- ${line(f.attr).replace(/:/g, " ")}: ${line(f.value)}`;

/** 속마음은 본인만 아는 비밀로 다룬다. 아는 사람이 붙은 문단(note)은 집필에 실리지 않기 때문이다 */
const INNER_ATTR = "속마음";
function secretsOf(c: DraftContent, ch: DraftCharacter): DraftSecret[] {
  const own = c.secrets.filter((s) => s.owner === ch.id);
  return line(ch.inner) ? [...own, { owner: ch.id, attr: INNER_ATTR, text: ch.inner!, knownTo: [ch.id] }] : own;
}

/**
 * 초안의 값을 검사한다. bible 읽기가 조용히 틀리게 읽을 수 있는 것을 미리 막는다.
 * statusAttrs는 작품 설정의 상태 속성 목록이다
 */
export function validateDraft(c: DraftContent, statusAttrs: string[] = []): string[] {
  const out: string[] = [];
  // 제목은 작품을 만들 때 정하므로 초안에서는 비어 있어도 된다
  if (!line(c.pov)) out.push("시점이 비어 있습니다");
  if (!c.characters.length) out.push("인물이 없습니다");
  else if (!c.characters.some((x) => x.major)) out.push("주요 인물이 한 명은 있어야 합니다");
  if (!c.rules.length) out.push("세계 규칙이 없습니다");
  if (!c.beats.length && !c.chapters.length && !c.ending?.length) out.push("줄거리가 비어 있습니다");

  const ents = [...c.characters, ...c.places];
  const byId = new Map<Id, { name: string; person: boolean }>();
  const names = new Map<string, Id>();
  for (const e of ents) {
    const label = line(e.name) || e.id;
    if (!ID_RE.test(e.id)) out.push(`${label}: id '${e.id}'는 ent_ 뒤에 영문 소문자, 숫자, _ 만 씁니다`);
    if (byId.has(e.id)) out.push(`${label}: id ${q(e.id, "이", "가")} 겹칩니다`);
    byId.set(e.id, { name: line(e.name), person: c.characters.includes(e as DraftCharacter) });
    if (!line(e.name)) out.push(`${e.id}: 이름이 비어 있습니다`);
    for (const n of [e.name, ...e.aliases]) {
      const v = line(n);
      if (!v) continue;
      if (NAME_BAD.test(n)) out.push(`${label}: 이름 '${v}'에 쉼표, 괄호, 쌍점을 쓸 수 없습니다`);
      const other = names.get(v);
      if (other && other !== e.id) out.push(`${label}: 이름 ${q(v, "이", "가")} 다른 항목과 겹칩니다`);
      names.set(v, e.id);
    }
    const attrs = new Set<string>();
    const secretAttrs = ("major" in e ? secretsOf(c, e) : []).map((s) => ({ attr: s.attr, value: s.text }));
    // 상태 속성 이름을 가진 비밀은 장면마다 바뀌는 값으로 읽혀 추출이 덮어쓸 수 있다
    for (const s of secretAttrs) if (statusAttrs.includes(line(s.attr))) out.push(`${label}: 비밀 ${q(line(s.attr), "은", "는")} 상태 속성 이름이라 쓸 수 없습니다`);
    const events = "events" in e ? e.events : [];
    for (const f of [...e.traits, ...events, ...secretAttrs]) {
      const a = line(f.attr);
      if (!a) out.push(`${label}: 속성 이름이 빈 항목이 있습니다`);
      else if (f.attr.includes(":")) out.push(`${label}: 속성 '${a}'에 쌍점을 쓸 수 없습니다`);
      else if (attrs.has(a)) out.push(`${label}: 속성 ${q(a, "이", "가")} 겹칩니다`);
      attrs.add(a);
      if (!line(f.value)) out.push(`${label}: '${a}'의 값이 비어 있습니다`);
    }
  }
  const person = (id: Id) => byId.get(id)?.person === true;
  const nameOf = (id: Id) => byId.get(id)?.name || id;

  const relPairs = new Set<string>();
  for (const r of c.relations) {
    const pair = [r.a, r.b].sort().join("|");
    if (relPairs.has(pair)) out.push(`관계: ${josa(nameOf(r.a), "과", "와")} ${josa(nameOf(r.b), "이", "가")} 두 번 적혔습니다`);
    relPairs.add(pair);
    if (!person(r.a) || !person(r.b)) out.push(`관계: 없는 인물을 가리킵니다 (${r.a}, ${r.b})`);
    else if (r.a === r.b) out.push(`관계: ${josa(nameOf(r.a), "이", "가")} 자기 자신을 가리킵니다`);
    if (!line(r.text)) out.push(`관계: ${josa(nameOf(r.a), "과", "와")} ${nameOf(r.b)}의 내용이 비어 있습니다`);
  }
  for (const s of c.secrets) {
    if (!person(s.owner)) out.push(`비밀: 없는 인물 ${s.owner}의 것입니다`);
    for (const k of s.knownTo) if (!person(k)) out.push(`비밀: ${nameOf(s.owner)}의 ${q(line(s.attr), "을", "를")} 아는 사람 ${josa(k, "이", "가")} 없습니다`);
  }
  const pairs = new Set<string>();
  for (const a of c.address) {
    const label = `호칭: ${nameOf(a.from)} → ${nameOf(a.to)}`;
    if (!person(a.from) || !person(a.to)) out.push(`${label}: 없는 인물을 가리킵니다`);
    else if (a.from === a.to) out.push(`${label}: 자기 자신을 가리킵니다`);
    if (pairs.has(`${a.from}>${a.to}`)) out.push(`${label}: 두 번 적혔습니다`);
    pairs.add(`${a.from}>${a.to}`);
    if (a.register && !REGISTERS.has(a.register)) out.push(`${label}: 높임은 존댓말, 반말, 혼용 가운데 하나입니다`);
    if (!a.register && !a.terms.some((t) => line(t))) out.push(`${label}: 호칭도 높임도 없습니다`);
    for (const t of a.terms) {
      if (t.includes(",")) out.push(`${label}: 호칭 '${line(t)}'에 쉼표를 쓸 수 없습니다`);
      if (REGISTERS.has(line(t))) out.push(`${label}: ${q(line(t), "은", "는")} 호칭이 아니라 높임에 적습니다`);
    }
  }
  for (const e of c.examples) if (!person(e.character)) out.push(`예시: 없는 인물 ${e.character}의 것입니다`);
  for (const r of [...c.rules, ...c.principles]) if (!line(r.text)) out.push("내용이 빈 규칙이나 서술 원칙이 있습니다");
  for (const b of c.banned) {
    const p = line(b.phrase);
    if (!p) out.push("금지 표현: 빈 항목이 있습니다");
    else if (p.includes("=>")) out.push(`금지 표현 '${p}': '=>'를 쓸 수 없습니다`);
    else if (/^\/.+\/$/.test(p)) out.push(`금지 표현 '${p}': 정규식 꼴은 초안에서 쓰지 않습니다`);
    // 금지 표현은 낱말 경계 없이 글자열로 찾는다. 짧으면 다른 낱말 속에서 걸리므로
    // 2자는 받되 자동 치환은 붙이지 못하게 한다 (잘못 걸려도 글자가 기계적으로 바뀌지는 않는다)
    else if (p.replace(/\s/g, "").length < 2) out.push(`금지 표현 '${p}': 너무 짧아 다른 낱말 속에서 걸립니다 (2자 이상)`);
    else if (p.replace(/\s/g, "").length < 3 && line(b.replace)) out.push(`금지 표현 '${p}': 2자 표현에는 바꿔 쓸 말을 붙일 수 없습니다 (3자 이상)`);
  }
  return out;
}

/** 초안의 값을 bible 파일로 바꾼다 (8부 3절). 파일을 쓰지는 않는다 */
export function draftToBible(c: DraftContent, statusAttrs: string[] = []): DraftBible {
  const problems = validateDraft(c, statusAttrs);
  const files: Record<string, string> = {};
  const nameOf = new Map<Id, string>([...c.characters, ...c.places].map((e) => [e.id, line(e.name)]));
  const front = (e: { id: Id; name: string; aliases: string[] }, kind: string, major?: boolean) =>
    ["---", `id: ${e.id}`, `name: ${line(e.name)}`, `kind: ${kind}`, `aliases: [${e.aliases.map(line).filter(Boolean).join(", ")}]`, ...(major ? ["major: true"] : []), "---"].join("\n");
  const fileOf = (id: Id) => `bible/entities/${id.replace(/^ent_/, "")}.md`;

  for (const ch of c.characters) {
    const parts: string[] = [`${front(ch, "person", ch.major)}\n${para(ch.summary)}`];
    if (ch.traits.length) parts.push(`## 특성\n${ch.traits.map(factLine).join("\n")}`);

    const rel = c.relations
      .filter((r) => r.a === ch.id || r.b === ch.id)
      .map((r) => `- ${nameOf.get(r.a === ch.id ? r.b : r.a)}: ${(r.a === ch.id ? line(r.text) : line(r.textB) || line(r.text))}`);
    if (rel.length) parts.push(`## 관계\n${rel.join("\n")}`);

    const addr = c.address
      .filter((a) => a.from === ch.id)
      .map((a) => `- ${nameOf.get(a.to)}에게: ${[...a.terms.map(line).filter(Boolean), ...(a.register ? [a.register] : [])].join(", ")}`);
    if (addr.length) parts.push(`## 호칭\n${addr.join("\n")}`);

    // 비밀은 아는 사람이 같은 것끼리 한 구역에 둔다
    const groups = new Map<string, DraftSecret[]>();
    for (const s of secretsOf(c, ch)) {
      const key = s.knownTo.map((k) => nameOf.get(k) ?? k).join(", ");
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    for (const [who, list] of groups) parts.push(`## 비밀 (아는 사람: ${who})\n${list.map((s) => factLine({ attr: s.attr, value: s.text })).join("\n")}`);

    const ex = c.examples.filter((e) => e.character === ch.id);
    const scenes = ex.flatMap((e) => e.scenes.map(para)).filter(Boolean);
    const lines = ex.flatMap((e) => e.lines.map(line)).filter(Boolean);
    if (scenes.length) parts.push(`## 행동 예시\n${scenes.join("\n\n")}`);
    if (lines.length) parts.push(`## 예시 대사\n${lines.map((l) => `- "${l.replace(/^["“]|["”]$/g, "")}"`).join("\n")}`);
    files[fileOf(ch.id)] = `${parts.join("\n\n")}\n`;
  }

  for (const p of c.places) {
    const parts: string[] = [`${front(p, "place")}\n${para(p.summary)}`];
    if (p.traits.length) parts.push(`## 특성\n${p.traits.map(factLine).join("\n")}`);
    if (p.events.length) parts.push(`## 사건\n${p.events.map(factLine).join("\n")}`);
    files[fileOf(p.id)] = `${parts.join("\n\n")}\n`;
  }

  const titled = (r: DraftRule) => `- ${r.title && line(r.title) ? `${line(r.title)}: ` : ""}${line(r.text)}`;
  files["bible/rules.md"] = `# 세계 규칙\n${c.rules.map(titled).join("\n")}\n`;
  files["bible/instructions.md"] = `${[...(line(c.genre) ? [`- 장르: ${line(c.genre)}`] : []), `- ${line(c.pov)}`, ...c.principles.map(titled)].join("\n")}\n`;
  files["bible/voice.md"] = c.voice.trim() ? `${c.voice.replace(/\r\n?/g, "\n").trim()}\n` : "";
  files["bible/banned.md"] = `# 금지 표현\n${c.banned.map((b) => `- ${line(b.phrase)}${line(b.replace) ? ` => ${line(b.replace)}` : ""}\n`).join("")}`;

  const outline: string[] = [];
  if (c.beats.length) outline.push(`# 줄거리 뼈대\n${c.beats.map(titled).join("\n")}`);
  c.chapters.forEach((ch, i) => outline.push(`# ${i + 1}장 ${line(ch.title)}\n${ch.points.map((p) => `- ${line(p)}`).join("\n")}`));
  files["plan/outline.md"] = `${outline.join("\n\n")}\n`;
  // 반전과 결말은 따로 둔다. 기획은 마지막 장에서만 본다 (사용자 결정 2026-11-19)
  files["plan/ending.md"] = c.ending?.length ? `# 반전과 결말\n${c.ending.map(titled).join("\n")}\n` : "";

  return { files, problems };
}

/** 변환한 파일을 작품 폴더에 쓴다 */
export function writeDraftFiles(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) writeTextAtomic(join(root, ...rel.split("/")), text);
}
