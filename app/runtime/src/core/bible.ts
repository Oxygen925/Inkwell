// bible 읽기 (6부 5절). 엔티티 파일의 머리말과 `- 속성: 값` 줄, 구역 옵션, 범주 규칙.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { AddressRule, Category, Entity, EntityKind, Fact, Id, Note, WorldRule } from "./types.ts";
import { hash, readText } from "./util.ts";

export interface BannedEntry {
  pattern: RegExp;
  label: string;
  replace?: string;
  by: "author" | "default";
}

export interface Bible {
  entities: Entity[];
  facts: Fact[];
  notes: Note[];
  address: AddressRule[];
  examples: Record<Id, string[]>;
  rules: WorldRule[];
  voice: string;
  instructions: string;
  banned: BannedEntry[];
  /** banned.md를 뺀 bible 전체의 해시 (7부 5절) */
  hash: string;
  /** 줄마다 어떤 범주로 읽혔는지 (6부 5.2절) */
  categoryLog: string[];
  warnings: string[];
}

const CATEGORY_TITLES: Record<string, Category> = { 특성: "trait", 상태: "state", 관계: "relation", 사건: "event" };
const REGISTERS = new Set(["존댓말", "반말", "혼용"]);

interface RawFile {
  file: string;
  text: string;
  front: Record<string, string | string[] | boolean>;
  bodyStart: number;
}

function parseFront(text: string): { front: RawFile["front"]; bodyStart: number } | undefined {
  if (!text.startsWith("---\n")) return undefined;
  const end = text.indexOf("\n---", 4);
  if (end < 0) return undefined;
  const front: RawFile["front"] = {};
  for (const line of text.slice(4, end).split("\n")) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (!m) continue;
    const v = m[2]!.trim();
    if (v.startsWith("[") && v.endsWith("]"))
      front[m[1]!] = v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
    else if (v === "true" || v === "false") front[m[1]!] = v === "true";
    else front[m[1]!] = v;
  }
  const bodyStart = text.indexOf("\n", end + 4);
  return { front, bodyStart: bodyStart < 0 ? text.length : bodyStart + 1 };
}

export function loadBible(dir: string, statusAttrs: string[], defaultBanned: BannedEntry[] = []): Bible {
  const warnings: string[] = [];
  const categoryLog: string[] = [];
  const entDir = join(dir, "entities");
  const files = existsSync(entDir)
    ? readdirSync(entDir).filter((f) => f.endsWith(".md")).sort()
    : [];
  let hashSrc = "";

  // 1차: 머리말에서 엔티티와 이름을 모은다 (범주 규칙 3이 bible 전체의 이름을 봐야 한다)
  const raws: RawFile[] = [];
  const entities: Entity[] = [];
  for (const f of files) {
    const text = readText(join(entDir, f));
    hashSrc += `${f}\n${text}\n`;
    const p = parseFront(text);
    if (!p) {
      throw new Error(`bible/entities/${f}: 머리말을 읽지 못했습니다`);
    }
    const { front } = p;
    const id = String(front.id ?? "");
    const name = String(front.name ?? "");
    if (!id || !name) throw new Error(`bible/entities/${f}: id와 name이 필요합니다`);
    if (entities.some((e) => e.id === id)) throw new Error(`bible/entities/${f}: id ${id}가 겹칩니다`);
    entities.push({
      id,
      kind: (String(front.kind ?? "person") as EntityKind),
      name,
      aliases: Array.isArray(front.aliases) ? front.aliases : [],
      major: front.major === true,
      origin: "author",
    });
    raws.push({ file: f, text, ...p });
  }

  const nameMap = buildNameMap(entities);
  const facts: Fact[] = [];
  const notes: Note[] = [];
  const address: AddressRule[] = [];
  const examples: Record<Id, string[]> = {};

  // 2차: 본문
  for (const raw of raws) {
    const ent = entities.find((e) => e.id === String(raw.front.id))!;
    const lines = raw.text.slice(raw.bodyStart).split("\n");
    const lineBase = raw.text.slice(0, raw.bodyStart).split("\n").length - 1;
    let section = "";
    let audience: Id[] | undefined;
    let always = false;
    let para: string[] = [];
    const flushPara = () => {
      if (para.length) notes.push({ id: `${ent.id}.note${notes.filter((n) => n.entity === ent.id).length + 1}`, entity: ent.id, text: para.join(" "), audience });
      para = [];
    };
    const seenAttr = new Map<string, number>();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const h = line.match(/^##\s+([^(]+?)\s*(?:\((.+)\))?\s*$/);
      if (h) {
        flushPara();
        section = h[1]!.trim();
        audience = undefined;
        always = false;
        const opt = h[2]?.trim();
        if (opt?.startsWith("아는 사람:")) {
          const names = opt.slice("아는 사람:".length).split(",").map((s) => s.trim()).filter(Boolean);
          const ids = names.map((n) => nameMap.get(n)).filter((x): x is Id => !!x);
          if (ids.length !== names.length) {
            warnings.push(`${raw.file}: '${section}' 구역의 아는 사람 이름을 풀지 못해 아무도 모르는 것으로 읽었습니다`);
            audience = [];
          } else audience = ids;
        } else if (opt === "항상 포함") always = true;
        continue;
      }
      const item = line.match(/^-\s+(.*)$/);
      if (!item) {
        if (line.trim()) para.push(line.trim());
        else flushPara();
        continue;
      }
      flushPara();
      const content = item[1]!.trim();
      if (section === "예시 대사") {
        (examples[ent.id] ??= []).push(content);
        continue;
      }
      const colon = content.indexOf(":");
      if (colon < 0) {
        warnings.push(`${raw.file}:${lineBase + i + 1} 쌍점이 없어 사실로 읽지 않았습니다: ${content}`);
        notes.push({ id: `${ent.id}.note${notes.filter((n) => n.entity === ent.id).length + 1}`, entity: ent.id, text: content, audience });
        continue;
      }
      const attr = content.slice(0, colon).trim();
      const value = content.slice(colon + 1).trim();
      if (section === "호칭") {
        const listenerName = attr.replace(/에게$/, "").trim();
        const listener = nameMap.get(listenerName);
        if (!listener) {
          warnings.push(`${raw.file}:${lineBase + i + 1} 호칭의 상대 '${listenerName}'를 찾지 못했습니다`);
          continue;
        }
        const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
        const last = parts[parts.length - 1];
        const register = last && REGISTERS.has(last) ? (parts.pop() as AddressRule["register"]) : undefined;
        address.push({ id: `addr.${ent.id}.${listener}`, speaker: ent.id, listener, terms: parts, register });
        continue;
      }
      // 범주 규칙 (6부 5.2절)
      let category: Category;
      let rule: number;
      let object: Id | undefined;
      const titled = CATEGORY_TITLES[section];
      if (titled) {
        category = titled;
        rule = 1;
      } else if (statusAttrs.includes(attr)) {
        category = "state";
        rule = 2;
      } else if ((object = findOther(`${attr} ${value}`, nameMap, entities, ent.id))) {
        category = "relation";
        rule = 3;
      } else {
        category = "trait";
        rule = 4;
      }
      if (category === "relation" && !object) object = findOther(`${attr} ${value}`, nameMap, entities, ent.id);
      const n = (seenAttr.get(attr) ?? 0) + 1;
      seenAttr.set(attr, n);
      facts.push({
        id: `${ent.id}.${attr}`,
        subject: ent.id,
        attr,
        value,
        category,
        object,
        origin: "author",
        authority: "hard",
        audience,
        always: always || undefined,
        validFrom: "root",
        basis: { file: `bible/entities/${raw.file}`, line: lineBase + i + 1 },
      });
      categoryLog.push(`${ent.name} · ${attr}: ${value} → ${category} (규칙 ${rule})`);
    }
    flushPara();
  }

  // 같은 속성이 여럿이면 값을 섞어 id를 가른다 (6부 5.4절)
  const counts = new Map<string, number>();
  for (const f of facts) counts.set(f.id, (counts.get(f.id) ?? 0) + 1);
  for (const f of facts) if ((counts.get(f.id) ?? 0) > 1) f.id = `${f.id}#${hash(f.value).slice(0, 6)}`;

  const rulesText = readText(join(dir, "rules.md"));
  const voice = readText(join(dir, "voice.md"));
  const instructions = readText(join(dir, "instructions.md"));
  hashSrc += `rules\n${rulesText}\nvoice\n${voice}\ninstr\n${instructions}`;
  const rules: WorldRule[] = rulesText
    .split("\n")
    .map((l) => l.match(/^-\s+(.+)$/)?.[1]?.trim())
    .filter((x): x is string => !!x)
    .map((text) => ({ id: `w_${hash(text).slice(0, 6)}`, text }));

  const banned = [...parseBanned(readText(join(dir, "banned.md"))), ...defaultBanned];

  return { entities, facts, notes, address, examples, rules, voice, instructions, banned, hash: hash(hashSrc), categoryLog, warnings };
}

export function buildNameMap(entities: Entity[]): Map<string, Id> {
  const m = new Map<string, Id>();
  for (const e of entities) for (const n of [e.name, ...e.aliases]) if (n) m.set(n, e.id);
  return m;
}

/** 텍스트에 다른 인물·세력의 이름이 있는가 (규칙 3). 긴 이름부터 본다 */
function findOther(text: string, nameMap: Map<string, Id>, entities: Entity[], self: Id): Id | undefined {
  const names = [...nameMap.keys()].sort((a, b) => b.length - a.length);
  for (const n of names) {
    const id = nameMap.get(n)!;
    if (id === self) continue;
    const kind = entities.find((e) => e.id === id)?.kind;
    if (kind !== "person" && kind !== "faction") continue;
    if (text.includes(n)) return id;
  }
  return undefined;
}

/** bible/banned.md (7부 5절) */
export function parseBanned(text: string): BannedEntry[] {
  const out: BannedEntry[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^-\s+(.+)$/);
    if (!m) continue;
    const body = m[1]!.trim();
    const re = body.match(/^\/(.+)\/$/);
    if (re) {
      out.push({ pattern: new RegExp(re[1]!, "g"), label: body, by: "author" });
      continue;
    }
    const [phrase, replace] = body.split("=>").map((s) => s.trim());
    if (!phrase) continue;
    out.push({ pattern: new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), label: phrase, replace: replace || undefined, by: "author" });
  }
  return out;
}

/** 실험 2의 기본 클리셰 목록 (soft) */
export function loadDefaultBanned(text: string): BannedEntry[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => ({ pattern: new RegExp(l, "g"), label: l, by: "default" as const }));
}
