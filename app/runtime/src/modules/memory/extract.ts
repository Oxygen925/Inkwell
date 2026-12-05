// 추출 (1부 5절). 본문에서 사실·진술·스레드·이야기 시점·호칭·비밀 공개를 뽑아 연산으로 바꾼다.
// 응답은 구역마다 따로 읽는다. 한 구역이 깨져도 나머지는 쓴다. JSON 자체를 읽지 못하면 한 번 다시 묻는다.

import type { Bible } from "../../core/bible.ts";
import { buildNameMap } from "../../core/bible.ts";
import { type Assembled, type Ctx, factLine, nameOf } from "../../core/assemble/assemble.ts";
import type { Caller } from "../../core/llm.ts";
import type { StateView } from "../../core/kernel/state.ts";
import { clockOf, computeState, openThreads, threadRefs } from "./state.ts";
import type { Work } from "../../core/store.ts";
import type {
  AddressRule, Entity, Fact, Id, Node, NodeId, Op, ReviewReason, RunRecord, SceneContract, StepRecord, StoryMoment, TimeRelation,
} from "../../core/types.ts";
import { newId, nowIso, normalizeQuote, parseJsonObject, quoteInText } from "../../core/util.ts";

export interface ExtractRaw {
  entities?: { name?: string; kind?: string; role?: string | null; quote?: string }[];
  facts?: {
    subject?: string; attr?: string; value?: string; category?: string; object?: string | null; replaces?: string | null;
    source?: string; speaker?: string | null; certainty?: string; quote?: string;
  }[];
  closes?: { fact?: string; quote?: string }[];
  confirms?: { claim?: string; quote?: string }[];
  refutes?: { claim?: string; quote?: string }[];
  threads?: { ref?: string | null; description?: string; status?: string; quote?: string }[];
  time?: { label?: string | null; relation?: string; quote?: string | null };
  address?: { speaker?: string; listener?: string; terms?: string[]; register?: string | null; quote?: string }[];
  disclosures?: { fact?: string; to?: string[]; quote?: string }[];
  presence?: { cast?: string[]; location?: string | null };
}

/** 추출 프롬프트. 사실 f, 진술 c, 스레드 t에 번호를 붙인다 */
export function extractMessages(ctx: Ctx, body: string): Assembled {
  const refs: Record<string, Id> = {};
  const { view } = ctx;
  const mentioned = [...view.entities.values()].filter((e) => [e.name, ...e.aliases].some((n) => body.includes(n)));
  const ids = new Set(mentioned.map((e) => e.id));
  const facts = view.facts.filter((f) => ids.has(f.subject) || (f.object && ids.has(f.object)));
  const claims = view.claims.filter((f) => ids.has(f.subject) || (f.speaker && ids.has(f.speaker)));
  const threads = threadRefs(view).filter((t) => t.thread.status === "open" || t.thread.status === "advanced");
  const clock = clockOf(view, ctx.path);
  const user = [
    `# 알려진 엔티티\n${[...view.entities.values()].map((e) => `- ${e.name} (${e.kind}${e.aliases.length ? `, 별칭 ${e.aliases.join("/")}` : ""})`).join("\n")}`,
    facts.length
      ? `# 지금까지의 사실\n${facts.map((f, i) => {
          refs[`f${i + 1}`] = f.id;
          return `- ${factLine(view, f, `f${i + 1}`)} [${f.category}]`;
        }).join("\n")}`
      : "",
    claims.length
      ? `# 인물의 진술 (아직 사실로 확인되지 않음)\n${claims.map((f, i) => {
          refs[`c${i + 1}`] = f.id;
          return `- ${factLine(view, f, `c${i + 1}`)}`;
        }).join("\n")}`
      : "",
    threads.length ? `# 열린 이야기 줄기\n${threads.map((t) => { refs[t.ref] = t.thread.id; return `- [${t.ref}] ${t.thread.description}`; }).join("\n")}` : "",
    `# 이야기 시점\n직전 장면의 시점: ${clock.moment.label}${clock.flashback ? " (회상 중)" : ""}\n지금까지의 시점 (이야기 순서): ${view.moments.map((m) => m.label).join(" → ")}`,
    `# 본문\n${body}`,
    `# 과업
과업: extract
본문에서 서사 상태를 뽑는다. JSON 하나로만 낸다. 해당하는 것이 없는 항목은 빈 배열로 둔다.
{
  "entities": [{"name": "처음 나온 인물·장소·사물 이름", "kind": "person|place|object|faction", "role": "인물이면 누구인지 한 줄, 아니면 null", "quote": "본문 인용"}],
  "facts": [{"subject": "주체 이름", "attr": "속성", "value": "값", "category": "trait|state|relation|event", "object": "관계의 상대 이름 또는 null", "replaces": "값이 바뀐 사실이면 그 번호(f3), 아니면 null", "source": "narration|speech|document|thought", "speaker": "speech·document·thought이면 말하거나 쓰거나 생각한 인물 이름, 아니면 null", "certainty": "stated|uncertain", "quote": "근거가 되는 본문 문장 그대로"}],
  "closes": [{"fact": "더는 사실이 아닌 사실 번호(f2)", "quote": "본문 인용"}],
  "confirms": [{"claim": "서술로 사실임이 확인된 진술 번호(c1)", "quote": "본문 인용"}],
  "refutes": [{"claim": "거짓으로 밝혀진 진술 번호(c1)", "quote": "본문 인용"}],
  "threads": [{"ref": "움직인 줄기 번호(t2), 새 줄기면 null", "description": "새 줄기면 한 문장, 아니면 비워 둔다", "status": "open|advanced|resolved", "quote": "본문 인용"}],
  "time": {"label": "본문에 드러난 이 장면의 시점(예: 다음 날 아침) 또는 null", "relation": "same|later|earlier|unknown (직전 장면 대비)", "quote": "근거 인용 또는 null"},
  "address": [{"speaker": "부르는 인물", "listener": "불리는 인물", "terms": ["호칭"], "register": "존댓말|반말|혼용 또는 null", "quote": "본문 인용"}],
  "disclosures": [{"fact": "다른 인물에게 처음 알려진 비밀 사실 번호(f4)", "to": ["알게 된 인물 이름"], "quote": "본문 인용"}],
  "presence": {"cast": ["이 장면에 실제로 나온 인물 이름"], "location": "장면의 장소 이름 또는 null"}
}
- 서술자가 확정한 것은 source를 narration으로 적는다. 인물의 말은 speech, 편지·기록은 document, 속생각은 thought다. 소문, 거짓말, 추측도 말이면 speech로 적는다.
- 서술이 확정하지 않고 짐작으로 말한 것은 certainty를 uncertain으로 적는다.
- 이미 있는 사실과 같은 것은 내지 않는다. 값이 바뀐 것만 replaces를 적어 낸다.
- address는 호칭이나 말투가 바뀐 경우만 낸다.
- quote는 본문에서 글자 그대로 옮긴다.
- entities의 role에는 그 인물이 본문에서 겉으로 드러난 자리만 적는다(하는 일, 있는 곳, 다른 인물과의 관계. 예: '포구 선술집 주인'). 숨은 정체나 비밀, 속마음은 적지 않는다.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { messages: [{ role: "system", content: "너는 소설 본문에서 서사 상태를 뽑는 추출기다. JSON만 낸다." }, { role: "user", content: user }], refs, meta: [] };
}

const CATS = new Set(["trait", "state", "relation", "event"]);
const KINDS = new Set(["person", "place", "object", "faction"]);
const SOURCES = new Set(["narration", "speech", "document", "thought"]);
const RELATIONS = new Set(["same", "later", "earlier", "unknown"]);
/** 서술이 확정하지 않는 말투 (near-uncertain) */
const HEDGE = /(?:것 같았|것 같다|듯했|듯하다|모양이었|모양이다|아마|어쩌면|인 듯)/;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
type OpInput = Op extends infer T ? (T extends Op ? Omit<T, "opId"> : never) : never;

/** 추출 결과를 연산으로 (1부 5.4~5.5절의 분류표) */
export function buildOps(
  view: StateView, node: Node, raw: ExtractRaw, refs: Record<string, Id>, introduces: string[],
  opts: { path?: Node[]; /** 주요 신규 인물 게이트. 켜져 있을 때만 새 인물을 검토로 보낸다 (분류표 행 3) */ reviewNewPeople?: boolean } = {},
): { ops: Op[]; dropped: number; time?: TimeRelation; touched: Id[] } {
  const body = node.body!;
  const ops: Op[] = [];
  let dropped = 0;
  const names = buildNameMap([...view.entities.values()]);
  const op = (o: OpInput) => ops.push({ opId: newId("op"), ...o } as Op);
  const review = (reason: ReviewReason) => ({ route: "review" as const, reason });
  const quoteRanges =
    node.speech?.length
      ? node.speech.map((s) => ({ start: s.start, end: s.end, speaker: s.speaker }))
      : [...body.matchAll(/["“][^"“”]*["”]/g)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, speaker: undefined as Id | undefined }));
  const locateQuote = (q: string): number => {
    const trimmed = q.trim();
    if (!trimmed) return -1;
    const exact = body.indexOf(trimmed);
    if (exact >= 0) return exact;
    return body.indexOf(trimmed.slice(0, 12));
  };
  const inDialogue = (q: string) => {
    const at = locateQuote(q);
    if (at < 0) return false;
    return quoteRanges.some((r) => r.start <= at && at < r.end);
  };
  /** 화자 표식에서 인용이 든 대사의 화자 */
  const speakerAt = (q: string): Id | undefined => {
    const at = locateQuote(q);
    if (at < 0) return undefined;
    return quoteRanges.find((r) => r.start <= at && at < r.end)?.speaker;
  };
  const okQuote = (q: string | undefined | null) => !!q && quoteInText(q, body);

  // 행 9: 새 엔티티. 계약에 없는 새 인물은 검토
  for (const e of arr<NonNullable<ExtractRaw["entities"]>[number]>(raw.entities)) {
    try {
      if (!e?.name || names.has(e.name) || !okQuote(e.quote)) {
        if (e?.name && !names.has(e.name)) dropped++;
        continue;
      }
      const kind = (KINDS.has(e.kind ?? "") ? e.kind : "object") as Entity["kind"];
      // 인물이면 누구인지 한 줄을 함께 적는다 (엑스트라 명부). 한 줄로 줄이고 길면 자른다
      const role = kind === "person" && typeof e.role === "string" ? e.role.replace(/\s+/g, " ").trim().slice(0, 80) : "";
      const entity: Entity = { id: newId("ent"), kind, name: e.name, aliases: [], origin: "extracted", ...(role ? { role } : {}) };
      // 분류표 행 3: 게이트가 켜졌을 때만, 계약이 예고하지 않은 새 인물을 검토로 보낸다
      const auto = !opts.reviewNewPeople || introduces.includes(e.name) || kind !== "person";
      op({ ...(auto ? { route: "auto" } : review("new-entity")), op: "entity.add", entity });
      names.set(e.name, entity.id);
    } catch {
      dropped++;
    }
  }

  for (const f of arr<NonNullable<ExtractRaw["facts"]>[number]>(raw.facts)) {
    try {
      // 행 1: 인용 실패
      if (!f?.subject || !f.attr || !f.value || !okQuote(f.quote)) {
        dropped++;
        continue;
      }
      const subject = names.get(f.subject);
      if (!subject) {
        dropped++;
        continue;
      }
      const object = f.object ? names.get(f.object) : undefined;
      const category = (CATS.has(f.category ?? "") ? f.category : "trait") as Fact["category"];
      // 행 3: 대사 안의 진술은 모델이 무엇이라 하든 진술(claim)이다
      let source = (SOURCES.has(f.source ?? "") ? f.source : "narration") as NonNullable<Fact["source"]>;
      if (inDialogue(f.quote!)) source = "speech";
      const claim = source !== "narration";
      const speaker = claim ? (f.speaker ? names.get(f.speaker) : undefined) ?? speakerAt(f.quote!) : undefined;
      const uncertain = f.certainty === "uncertain";
      const fact: Fact = {
        id: newId("fact"), subject, attr: f.attr, value: f.value, category, object, origin: "extracted", authority: "soft",
        validFrom: node.id, evidence: { node: node.id, quote: f.quote! }, source, speaker,
        certainty: uncertain ? "uncertain" : undefined, standing: claim ? "claim" : undefined,
        occurredAt: undefined,
      };
      const needs = [subject, ...(object ? [object] : [])];

      // 검토 중인 새 인물에 관한 연산은 보류한다: 자동으로 두고, 상태 계산이 그 인물의 결정을 따른다 (1부 4.1절)
      if (claim) {
        // 같은 진술이 이미 있다
        if (view.claims.some((x) => x.subject === subject && x.attr === f.attr && x.value === f.value && x.speaker === speaker)) continue;
        // 분류표 행 5: 진술은 자동으로 claim이 된다 (화자를 모르면 화자 없이)
        op({ route: "auto", op: "fact.assert", fact, needs });
        continue;
      }
      const current = view.facts.filter((x) => x.subject === subject);
      // 같은 사실
      if (current.some((x) => x.attr === f.attr && x.value === f.value)) continue;
      // 정합 (1부 5.4절): 지목한 번호가 같은 주체의 사실이면 그것, 아니면 속성 이름으로 찾는다. 둘 다 못 찾았는데 번호를 지목했으면 검토
      const namedId = f.replaces ? refs[f.replaces] : undefined;
      const named = namedId ? current.find((x) => x.id === namedId) : undefined;
      const target = named ?? current.find((x) => x.attr === f.attr);
      if (f.replaces && !target) {
        op({ ...review("unresolved-replace"), op: "fact.assert", fact, needs, note: `지목한 번호 ${f.replaces}를 이 인물의 사실에서 찾지 못했다` });
        continue;
      }
      // 분류표 행 6~7: 고정 범주(특성·사건) 변경. 작가·승인 사실이면 충돌, 추출 사실이면 특성 변경
      if (target && (target.category === "trait" || target.category === "event")) {
        const reason = target.authority === "hard" ? "conflict" : "trait-change";
        op({ ...review(reason), op: "fact.assert", fact, needs, replaces: target.id, note: `기존: ${target.attr}: ${target.value}` });
        continue;
      }
      // 행 8: 짐작
      if (uncertain) {
        op({ ...review("uncertain"), op: "fact.assert", fact, needs, replaces: target?.id });
        continue;
      }
      // 행 10 (단순화): 인용이 짐작하는 말투
      if (HEDGE.test(f.quote!)) {
        op({ ...review("near-uncertain"), op: "fact.assert", fact, needs, replaces: target?.id, note: "인용이 짐작하는 말투다" });
        continue;
      }
      // 행 11: 상태·관계 변경과 새 사실은 자동
      op({ route: "auto", op: "fact.assert", fact, needs, replaces: target?.id });
    } catch {
      dropped++;
    }
  }

  // 닫기
  for (const c of arr<NonNullable<ExtractRaw["closes"]>[number]>(raw.closes)) {
    const id = c?.fact ? refs[c.fact] : undefined;
    const f = id ? view.facts.find((x) => x.id === id) : undefined;
    if (!f || !okQuote(c.quote)) {
      dropped++;
      continue;
    }
    const fixed = f.category === "trait" || f.category === "event";
    op({ ...(fixed ? review(f.authority === "hard" ? "conflict" : "trait-change") : { route: "auto" }), op: "fact.close", id: f.id, at: node.id, quote: c.quote, needs: [f.subject] });
  }
  // 진술의 승격(확인)과 반박. 추출이 진술을 지목했을 때만 (코드 유사도 대조는 하지 않는다)
  for (const c of arr<NonNullable<ExtractRaw["confirms"]>[number]>(raw.confirms)) {
    const id = c?.claim ? refs[c.claim] : undefined;
    if (!id || !id.startsWith("fact") || !view.claims.some((x) => x.id === id) || !okQuote(c.quote) || inDialogue(c.quote!)) {
      dropped++;
      continue;
    }
    op({ route: "auto", op: "fact.standing", id, standing: "world", quote: c.quote });
  }
  for (const c of arr<NonNullable<ExtractRaw["refutes"]>[number]>(raw.refutes)) {
    const id = c?.claim ? refs[c.claim] : undefined;
    if (!id || !view.claims.some((x) => x.id === id) || !okQuote(c.quote)) {
      dropped++;
      continue;
    }
    op({ ...review("refutation"), op: "fact.standing", id, standing: "refuted", quote: c.quote });
  }

  // 스레드: 번호를 지목하면 갱신, 번호가 없으면 새 줄기
  const touched: Id[] = [];
  const open = new Set(openThreads(view).map((t) => t.id));
  for (const t of arr<NonNullable<ExtractRaw["threads"]>[number]>(raw.threads)) {
    if (!t || !okQuote(t.quote)) {
      dropped++;
      continue;
    }
    const status = t.status === "resolved" ? "resolved" : t.status === "advanced" ? "advanced" : "open";
    if (t.ref) {
      const id = refs[t.ref];
      if (!id || !open.has(id) || touched.includes(id)) {
        dropped++;
        continue;
      }
      touched.push(id);
      op({ route: "auto", op: "thread.update", id, status: status === "open" ? "advanced" : status, quote: t.quote });
    } else if (t.description) {
      op({ route: "auto", op: "thread.open", thread: { id: newId("th"), description: t.description }, quote: t.quote });
    }
  }

  // 이야기 시점 (1부 3.6절). 표지는 정확히 같을 때만 같은 시점이다
  let time: TimeRelation | undefined;
  if (raw.time && typeof raw.time === "object") {
    const relation = (RELATIONS.has(raw.time.relation ?? "") ? raw.time.relation : "unknown") as TimeRelation;
    time = relation;
    const clock = clockOf(view, opts.path ?? []);
    const label = raw.time.label?.trim();
    // 같은 표지의 기존 시점을 다시 쓰는 것은 회상(earlier)일 때만이다. 되풀이되는 표지(다음 날 아침)는 새 시점이다
    const known = label && relation === "earlier" ? view.moments.find((m) => m.label === label) : undefined;
    if (known) op({ route: "auto", op: "clock", node: node.id, moment: known, relation });
    else if (relation === "same" || relation === "unknown" || !label) op({ route: "auto", op: "clock", node: node.id, moment: clock.moment, relation });
    else {
      const moment: StoryMoment = { id: newId("m"), label };
      if (relation === "later") {
        // 회상 중이면 직전 시점 바로 뒤가 아니라 타임라인 끝 뒤에 놓을지 알 수 없다 → 검토
        if (clock.flashback) op({ ...review("time-placement"), op: "clock", node: node.id, moment, relation, insert: { after: clock.moment.id }, note: "회상 중에 시간이 흘렀다" });
        else op({ route: "auto", op: "clock", node: node.id, moment, relation, insert: { after: clock.moment.id } });
      } else op({ ...review("time-placement"), op: "clock", node: node.id, moment, relation, insert: { before: clock.moment.id }, note: "앞선 시점의 새 장면(회상)" });
    }
  }

  // 호칭 변경: bible의 규칙을 바꾸면 검토
  for (const a of arr<NonNullable<ExtractRaw["address"]>[number]>(raw.address)) {
    const speaker = a?.speaker ? names.get(a.speaker) : undefined;
    const listener = a?.listener ? names.get(a.listener) : undefined;
    const terms = arr<string>(a?.terms).filter((x) => typeof x === "string" && x);
    if (!speaker || !listener || !terms.length || !okQuote(a.quote)) {
      dropped++;
      continue;
    }
    const register = (["존댓말", "반말", "혼용"].includes(a.register ?? "") ? a.register : undefined) as AddressRule["register"];
    const prev = view.address.find((x) => x.speaker === speaker && x.listener === listener);
    if (prev && prev.terms.join() === terms.join() && prev.register === register) continue;
    const rule: AddressRule = { id: `addr.${speaker}.${listener}`, speaker, listener, terms, register };
    op({ ...(prev ? review("trait-change") : { route: "auto" }), op: "address.set", rule, quote: a.quote, needs: [speaker, listener], note: prev ? `기존: ${prev.terms.join(", ")}${prev.register ? `, ${prev.register}` : ""}` : undefined });
  }

  // 비밀 공개: audience가 있는 사실이면 검토
  for (const d of arr<NonNullable<ExtractRaw["disclosures"]>[number]>(raw.disclosures)) {
    const id = d?.fact ? refs[d.fact] : undefined;
    const f = id ? view.facts.find((x) => x.id === id) : undefined;
    const to = arr<string>(d?.to).map((n) => names.get(n)).filter((x): x is Id => !!x);
    if (!f || !to.length || !okQuote(d.quote)) {
      dropped++;
      continue;
    }
    // 분류표 행 1: 공개 기록은 항상 검토 (승인해야 효력이 생긴다)
    op({ ...review("disclosure"), op: "disclose", disclosure: { fact: f.id, to, node: node.id }, quote: d.quote, needs: to });
  }

  if (raw.presence && Array.isArray(raw.presence.cast)) {
    const cast = raw.presence.cast.map((n) => names.get(n)).filter((x): x is Id => !!x);
    const location = raw.presence.location ? names.get(raw.presence.location) : undefined;
    op({ route: "auto", op: "presence", presence: { node: node.id, cast, location } });
  }
  // 사건 사실은 이 장면의 이야기 시점에 일어났다
  const clockOp = ops.find((o): o is Op & { op: "clock" } => o.op === "clock");
  if (clockOp) for (const o of ops) if (o.op === "fact.assert" && o.fact.category === "event") o.fact.occurredAt = clockOp.moment.id;
  return { ops, dropped, time, touched };
}

/** 다시 추출할 때 같은 연산은 예전 opId를 물려받는다. 결정이 유지된다 (1부 4.3절) */
export function inheritOpIds(next: Op[], prev: Op[]): number {
  const overlap = (a?: string, b?: string) => {
    if (!a || !b) return false;
    const x = normalizeQuote(a);
    const y = normalizeQuote(b);
    return x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x) || x.slice(0, 12) === y.slice(0, 12));
  };
  const key = (o: Op): string | undefined => {
    switch (o.op) {
      case "fact.assert":
        return `fact|${o.fact.subject}|${o.fact.attr}|${o.fact.value}`;
      case "entity.add":
        return `ent|${o.entity.name}|${o.entity.kind}`;
      case "fact.close":
      case "fact.standing":
        return `${o.op}|${o.id}`;
      case "thread.update":
        return `tu|${o.id}|${o.status}`;
      case "thread.open":
        return "to"; // 설명은 다시 뽑으면 달라진다. 인용이 겹쳐야 같은 줄기다
      case "address.set":
        return `addr|${o.rule.speaker}|${o.rule.listener}|${o.rule.terms.join()}`;
      case "clock":
        return `clock|${o.moment.label}|${o.relation}`;
      case "disclose":
        return `disc|${o.disclosure.fact}|${[...o.disclosure.to].sort().join()}`;
      case "presence":
        return "presence";
    }
  };
  const quoteOf = (o: Op) => (o.op === "fact.assert" ? o.fact.evidence?.quote : "quote" in o ? o.quote : undefined);
  let n = 0;
  const used = new Set<string>();
  // 새로 만든 id(엔티티, 사실, 줄기) → 예전 id. 뒤 장면의 연산과 결정이 예전 id를 가리키므로 물려받는다
  const ids = new Map<string, string>();
  for (const o of next) {
    const k = key(o);
    if (!k) continue;
    const noQuote = o.op === "entity.add" || o.op === "thread.update" || o.op === "clock" || o.op === "presence";
    const old = prev.find((p) => !used.has(p.opId) && key(p) === k && (noQuote || overlap(quoteOf(o), quoteOf(p))));
    if (!old) continue;
    used.add(old.opId);
    o.opId = old.opId;
    if (o.op === "entity.add" && old.op === "entity.add") ids.set(o.entity.id, old.entity.id);
    if (o.op === "fact.assert" && old.op === "fact.assert") ids.set(o.fact.id, old.fact.id);
    if (o.op === "thread.open" && old.op === "thread.open") ids.set(o.thread.id, old.thread.id);
    if (o.op === "clock" && old.op === "clock" && o.moment.id !== old.moment.id) ids.set(o.moment.id, old.moment.id);
    n++;
  }
  // 새로 만든 사실·줄기는 물려받은 연산이 아니어도 같은 것을 가리킬 수 있다 (바뀐 값의 사실): 같은 주체·속성
  for (const o of next) {
    if (o.op !== "fact.assert" || ids.has(o.fact.id)) continue;
    const old = prev.find((p) => p.op === "fact.assert" && !used.has(p.opId) && p.fact.subject === (ids.get(o.fact.subject) ?? o.fact.subject) && p.fact.attr === o.fact.attr && p.fact.standing === o.fact.standing);
    if (old && old.op === "fact.assert") {
      ids.set(o.fact.id, old.fact.id);
      used.add(old.opId);
    }
  }
  if (ids.size) {
    const swap = (v: unknown): unknown => {
      if (typeof v === "string") return ids.get(v) ?? v;
      if (Array.isArray(v)) return v.map(swap);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
      return v;
    };
    for (let i = 0; i < next.length; i++) next[i] = swap(next[i]) as Op;
  }
  return n;
}

type Step = (s: Omit<StepRecord, "seq" | "ended">) => void;

/**
 * 한 노드를 추출한다. JSON을 읽지 못하면 한 번 다시 묻는다 (1부 5.6절). 그래도 못 읽으면 미추출 표시.
 * prev가 있으면(다시 추출) 같은 연산의 opId를 물려받는다
 */
export async function extractNode(
  work: Work, bible: Bible, caller: Caller, run: RunRecord, node: Node, introduces: string[],
  opts: { log: (l: string) => void }, step: Step, extra: { contract?: SceneContract; prev?: Op[] } = {},
): Promise<void> {
  const started = nowIso();
  // 부모가 없으면 빈 경로 (기본값으로 현재 위치를 쓰지 않게)
  const path = node.parent ? work.path(node.parent) : [];
  const view = computeState(work, bible, path);
  const ctx: Ctx = { work, bible, view, path, summaries: [] };
  const asm = extractMessages(ctx, node.body!);
  const calls: string[] = [];
  let raw: ExtractRaw | undefined;
  for (let attempt = 0; attempt < 2 && !raw; attempt++) {
    const r = await caller.call("extract", attempt ? "extract-retry" : "extract", attempt ? {
      ...asm,
      messages: [...asm.messages, { role: "user", content: "과업: extract\n앞 응답을 JSON으로 읽지 못했다. 같은 형식의 JSON 하나만 다시 낸다." }],
    } : asm);
    calls.push(r.callId);
    raw = parseJsonObject<ExtractRaw>(r.text);
  }
  if (!raw) {
    work.addMark({ node: node.id, kind: "unextracted", by: run.id, at: nowIso() });
    step({ stage: "extract", unit: node.id, status: "failed", calls, started, note: "JSON을 읽지 못함" });
    opts.log("  추출 실패: JSON을 두 번 읽지 못해 미추출로 표시했습니다");
    return;
  }
  const { ops, dropped, time, touched } = buildOps(view, node, raw, asm.refs, introduces, { path: [...path, node], reviewNewPeople: work.config.gates.newEntity });
  const inherited = extra.prev ? inheritOpIds(ops, extra.prev) : 0;
  work.addDelta({ node: node.id, run: run.id, ops, kind: "extract" });
  const reviewN = ops.filter((o) => o.route === "review").length;
  const reasons = new Map<string, number>();
  for (const o of ops.filter((x) => x.route === "review")) reasons.set(o.reason ?? "?", (reasons.get(o.reason ?? "?") ?? 0) + 1);
  const why = [...reasons].map(([k, v]) => `${k} ${v}`).join(", ");
  step({ stage: "extract", unit: node.id, status: "done", calls, started, note: `연산 ${ops.length}, 검토 ${reviewN}${why ? ` (${why})` : ""}, 버림 ${dropped}${inherited ? `, 물려받음 ${inherited}` : ""}` });
  opts.log(`  추출: 연산 ${ops.length}건 (검토 ${reviewN}${why ? `: ${why}` : ""}), 버림 ${dropped}건${inherited ? `, 결정 물려받음 ${inherited}건` : ""}`);

  // 계약과 대조 (soft): 계약이 움직이겠다던 스레드, 시간 관계
  const c = extra.contract;
  if (c) {
    const items: string[] = [];
    const after = computeState(work, bible, path);
    for (const id of c.threads?.move ?? []) {
      if (!touched.includes(id)) items.push(`계약이 움직이겠다던 줄기가 추출에서 움직이지 않았다: ${after.threads.get(id)?.description ?? id}`);
    }
    if (c.time && time && c.time.relation !== "unknown" && time !== "unknown" && c.time.relation !== time) {
      items.push(`계약의 시간 관계(${c.time.relation}${c.time.label ? `, ${c.time.label}` : ""})와 추출(${time})이 다르다`);
    }
    if (items.length) {
      work.addCountNote({ kind: "plan-check", node: node.id, run: run.id, items });
      for (const i of items) opts.log(`  계약 대조: ${i}`);
    }
  }
}

/** 이름 표시 (UI·로그) */
export function describeOp(view: StateView, op: Op): string {
  const name = (id?: string) => nameOf(view, id);
  switch (op.op) {
    case "entity.add":
      return `새 엔티티 ${op.entity.name} (${op.entity.kind})`;
    case "fact.assert": {
      const f = op.fact;
      const who = f.standing === "claim" ? `${f.speaker ? name(f.speaker) : "누군가"}의 말: ` : "";
      return `${who}${name(f.subject)} · ${f.attr}: ${f.value}${op.note ? ` [${op.note}]` : ""} — "${f.evidence?.quote ?? ""}"`;
    }
    case "fact.close":
      return `사실 닫기 ${op.id}${op.quote ? ` — "${op.quote}"` : ""}`;
    case "fact.standing":
      return `진술 ${op.standing === "refuted" ? "반박" : "확인"} ${op.id}${op.quote ? ` — "${op.quote}"` : ""}`;
    case "presence":
      return `출연 ${op.presence.cast.map(name).join(", ")}`;
    case "thread.open":
      return `새 줄기: ${op.thread.description}`;
    case "thread.update":
      return `줄기 ${view.threads.get(op.id)?.description ?? op.id} → ${op.status}`;
    case "clock":
      return `시점: ${op.moment.label} (${op.relation})${op.note ? ` [${op.note}]` : ""}`;
    case "address.set":
      return `호칭 ${name(op.rule.speaker)} → ${name(op.rule.listener)}: ${op.rule.terms.join(", ")}${op.rule.register ? `, ${op.rule.register}` : ""}${op.note ? ` [${op.note}]` : ""}`;
    case "disclose":
      return `비밀 공개 ${op.disclosure.fact} → ${op.disclosure.to.map(name).join(", ")}`;
  }
}

export type { NodeId };
