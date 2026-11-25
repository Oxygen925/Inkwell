// 상태 계산 (1부 4절). bible을 기준 상태로 두고 경로의 변경분을 차례로 적용한다.
// 다시 붙은 노드의 변경분은 원래 노드에서 읽을 때 가져오고, 노드 id를 지금 경로의 노드로 바꿔 읽는다 (1부 4.3절).

import { existsSync, readFileSync } from "node:fs";
import type { Bible } from "../../core/bible.ts";
import { type ExtraEntry, isExtra, type StateApi, type StateView } from "../../core/kernel/state.ts";
import type { Work as Store } from "../../core/store.ts";
import { hash, writeJsonAtomic } from "../../core/util.ts";
import type {
  AddressRule, Decision, Disclosure, Entity, Fact, Id, Node, NodeId, Op, PlotThread, Presence, StateDelta, StoryMoment,
} from "../../core/types.ts";

export const BASE_MOMENT: StoryMoment = { id: "m_base", label: "이야기의 시작" };

interface Snapshot {
  entities: [Id, Entity][];
  all: Fact[];
  presences: [NodeId, Presence][];
  queue: StateView["queue"];
  extracted: NodeId[];
  threads: [Id, PlotThread][];
  moments: StoryMoment[];
  placement: [NodeId, Id][];
  disclosures: Disclosure[];
  address: AddressRule[];
  patched: [Id, Decision["patch"]][];
  pending: boolean;
  held?: Id[];
  rejected?: Id[];
}

/** 경로 노드의 id: 첫 노드 id → 지금 경로의 노드 id (바꿔 읽기용) */
function canonOf(store: Store, path: Node[], raw: Map<NodeId, Node>) {
  const toPath = new Map<NodeId, NodeId>();
  for (const n of path) toPath.set(store.firstNode(n.id, raw), n.id);
  return (id: string): string => {
    if (!raw.has(id)) return id;
    return toPath.get(store.firstNode(id, raw)) ?? id;
  };
}

function remap<T>(v: T, f: (s: string) => string): T {
  if (typeof v === "string") return f(v) as T;
  if (Array.isArray(v)) return v.map((x) => remap(x, f)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = remap(x, f);
    return out as T;
  }
  return v;
}

/** 노드의 추출 변경분. {from} 표식이면 원래 노드를 따라간다. remapped는 바꿔 읽어야 하는지 */
export function resolveDelta(latest: Map<NodeId, StateDelta>, node: NodeId): { delta?: StateDelta; carried: boolean } {
  let d = latest.get(node);
  let carried = false;
  const seen = new Set<NodeId>();
  while (d && typeof d.carried === "object" && !seen.has(d.node)) {
    seen.add(d.node);
    carried = true;
    d = latest.get(d.carried.from);
  }
  if (d && typeof d.carried === "object") return { carried };
  return { delta: d, carried };
}

export function computeState(store: Store, bible: Bible, path: Node[]): StateView {
  const entities = new Map(bible.entities.map((e) => [e.id, e]));
  const all: Fact[] = bible.facts.map((f) => ({ ...f }));
  const presences = new Map<NodeId, Presence>();
  const queue: StateView["queue"] = [];
  const extracted = new Set<NodeId>();
  const threads = new Map<Id, PlotThread>();
  const moments: StoryMoment[] = [BASE_MOMENT];
  const placement = new Map<NodeId, Id>();
  const disclosures: Disclosure[] = [];
  let address = [...bible.address];
  const decisions = new Map(store.decisions().map((d) => [d.opId, d]));
  const patched = new Map<Id, Decision["patch"]>();

  // 노드마다 가장 최근의 추출 변경분, 그리고 작가 연산 전부
  const latest = new Map<NodeId, StateDelta>();
  const manual = new Map<NodeId, StateDelta[]>();
  for (const d of store.deltas()) {
    if (d.kind === "manual") {
      if (!manual.has(d.node)) manual.set(d.node, []);
      manual.get(d.node)!.push(d);
    } else latest.set(d.node, d);
  }
  const raw = new Map(store.rawNodes().map((n) => [n.id, n]));
  const canon = canonOf(store, path, raw);
  const current = (id: Id) => all.find((f) => f.id === id && !f.validTo);

  let pending = false; // 앞쪽에 아직 추출하지 않은 장면이 있다
  const heldEntities = new Set<Id>();
  const rejectedEntities = new Set<Id>();

  // 스냅숏 (6부 4절): snapshotEvery번째 노드마다 그때까지의 상태를 저장해 두고, 같은 입력이면 거기서 이어 계산한다.
  // 키: 노드 + 그 노드까지 적용할 변경분과 결정의 해시 + bible 해시
  const every = store.config.retention.snapshotEvery;
  const at = every > 0 ? Math.floor(path.length / every) * every : 0;
  let snapKey: string | undefined;
  let from = 0;
  if (at >= every && every > 0) {
    const prefix = path.slice(0, at).map((n) => [n.id, resolveDelta(latest, n.id), manual.get(n.id) ?? []]);
    const opIds = new Set(prefix.flatMap(([, r, m]) => [...((r as ReturnType<typeof resolveDelta>).delta?.ops ?? []), ...(m as StateDelta[]).flatMap((x) => x.ops)].map((o) => o.opId)));
    const dec = [...decisions.values()].filter((d) => opIds.has(d.opId));
    snapKey = `${path[at - 1]!.id}-${hash(JSON.stringify([prefix, dec, path.slice(0, at).map((n) => store.firstNode(n.id, raw))]))}-${bible.hash}`;
    const file = store.p("cache", "snapshots", `${snapKey}.json`);
    if (existsSync(file)) {
      try {
        const s = JSON.parse(readFileSync(file, "utf8")) as Snapshot;
        entities.clear();
        for (const [k, v] of s.entities) entities.set(k, v);
        all.length = 0;
        all.push(...s.all);
        for (const [k, v] of s.presences) presences.set(k, v);
        queue.push(...s.queue);
        for (const x of s.extracted) extracted.add(x);
        for (const [k, v] of s.threads) threads.set(k, v);
        moments.length = 0;
        moments.push(...s.moments);
        for (const [k, v] of s.placement) placement.set(k, v);
        disclosures.push(...s.disclosures);
        address = s.address;
        for (const [k, v] of s.patched) patched.set(k, v);
        pending = s.pending;
        for (const x of s.held ?? []) heldEntities.add(x);
        for (const x of s.rejected ?? []) rejectedEntities.add(x);
        from = at;
        snapKey = undefined;
      } catch {
        from = 0;
      }
    }
  }

  for (let idx = from; idx < path.length; idx++) {
    if (snapKey && idx === at) {
      writeJsonAtomic(store.p("cache", "snapshots", `${snapKey}.json`), {
        entities: [...entities], all, presences: [...presences], queue, extracted: [...extracted], threads: [...threads], moments,
        placement: [...placement], disclosures, address, patched: [...patched], pending, held: [...heldEntities], rejected: [...rejectedEntities],
      } satisfies Snapshot);
    }
    const node = path[idx]!;
    const { delta, carried } = resolveDelta(latest, node.id);
    const groups: { ops: Op[]; author: boolean }[] = [];
    if (delta) {
      extracted.add(node.id);
      groups.push({ ops: carried ? remap(delta.ops, canon) : delta.ops, author: false });
    } else if (node.body) pending = true;
    for (const m of manual.get(node.id) ?? []) groups.push({ ops: m.ops, author: true });

    for (const { ops, author } of groups) {
      for (const op of ops) {
        const dec = decisions.get(op.opId);
        // 고아: 기대는 엔티티가 없다. 앞쪽이 아직 추출되지 않았으면 판단을 미룬다 (검토에 올리지 않는다)
        const missing = (op.needs ?? []).filter((id) => !entities.has(id));
        // 보류 (1부 4.1절): 검토 중인 새 엔티티에 기대는 연산은 그 결정을 따른다. 기다리는 동안은 조용히 미루고, 기각되면 버린다
        if (missing.length && missing.every((id) => heldEntities.has(id) || rejectedEntities.has(id))) continue;
        if (missing.length && op.route === "auto" && !dec) {
          if (!pending) queue.push({ ...op, route: "review", reason: "orphan", note: `없는 엔티티: ${missing.join(", ")}`, node: node.id });
          continue;
        }
        if (op.route === "review" || (missing.length && dec)) {
          if (dec?.decision === "reject") {
            if (op.op === "entity.add") rejectedEntities.add(op.entity.id);
            continue;
          }
          if (!dec) {
            if (op.op === "entity.add") heldEntities.add(op.entity.id);
            queue.push({ ...op, node: node.id });
            continue;
          }
        }
        const approved = op.route === "review";
        if (dec?.patch) patched.set(op.opId, dec.patch);
        switch (op.op) {
          case "entity.add":
            entities.set(op.entity.id, op.entity);
            break;
          case "fact.assert": {
            let fact: Fact = approved ? { ...op.fact, origin: "approved", authority: "hard" } : { ...op.fact };
            if (dec?.patch) fact = { ...fact, ...(dec.patch.value ? { value: dec.patch.value } : {}), ...(dec.patch.attr ? { attr: dec.patch.attr } : {}) };
            const claim = fact.standing === "claim";
            // 대체 대상. 없어졌으면(고친 장면이 새 id를 만든 경우) 같은 주체·속성의 현행 사실로 대신한다
            let target = op.replaces ? current(op.replaces) : undefined;
            if (!target && !claim) target = all.find((f) => !f.validTo && f.standing !== "claim" && f.subject === fact.subject && f.attr === fact.attr);
            if (target && (!claim || target.standing === "claim")) target.validTo = node.id;
            all.push(fact);
            break;
          }
          case "fact.close": {
            const f = current(op.id);
            if (f) f.validTo = op.at ?? node.id;
            break;
          }
          case "fact.standing": {
            const f = all.find((x) => x.id === op.id);
            if (f) f.standing = op.standing;
            break;
          }
          case "presence":
            presences.set(op.presence.node, op.presence);
            break;
          case "thread.open":
            if (!threads.has(op.thread.id))
              threads.set(op.thread.id, {
                id: op.thread.id, description: op.thread.description, status: "open", origin: author ? "author" : "extracted",
                openedAt: node.id, lastTouched: node.id, history: [{ node: node.id, status: "open", quote: op.quote }],
              });
            break;
          case "thread.update": {
            const t = threads.get(op.id);
            if (!t) break;
            t.status = op.status;
            t.lastTouched = node.id;
            t.history.push({ node: node.id, status: op.status, quote: op.quote });
            break;
          }
          case "clock": {
            // 표지가 같은 시점이 이미 있으면 그 시점이다 (다시 추출·편집으로 id가 새로 생긴 경우)
            // 회상(earlier)이면 표지가 같은 기존 시점이다. 되풀이되는 표지(다음 날 아침)는 새 시점이다
            const same = moments.find((m) => m.id === op.moment.id) ?? (op.relation === "earlier" ? moments.find((m) => m.label === op.moment.label) : undefined);
            if (!same) {
              const i = op.insert?.before ? moments.findIndex((m) => m.id === op.insert!.before) : -1;
              const j = op.insert?.after ? moments.findIndex((m) => m.id === op.insert!.after) : -1;
              if (i >= 0) moments.splice(i, 0, op.moment);
              else if (j >= 0) moments.splice(j + 1, 0, op.moment);
              else moments.push(op.moment);
            }
            placement.set(op.node, same?.id ?? op.moment.id);
            break;
          }
          case "address.set":
            address = [...address.filter((a) => !(a.speaker === op.rule.speaker && a.listener === op.rule.listener)), op.rule];
            break;
          case "disclose":
            disclosures.push(op.disclosure);
            break;
        }
      }
    }
  }
  if (snapKey && at === path.length) {
    writeJsonAtomic(store.p("cache", "snapshots", `${snapKey}.json`), {
      entities: [...entities], all, presences: [...presences], queue, extracted: [...extracted], threads: [...threads], moments,
      placement: [...placement], disclosures, address, patched: [...patched], pending, held: [...heldEntities], rejected: [...rejectedEntities],
    } satisfies Snapshot);
  }
  const facts = all.filter((f) => !f.validTo && (f.standing ?? "world") === "world");
  const claims = all.filter((f) => !f.validTo && f.standing === "claim");
  const closed = all.filter((f) => f.validTo || f.standing === "refuted");
  return { entities, facts, claims, closed, presences, address, queue, extracted, threads, moments, placement, disclosures, patched };
}

/**
 * 시점 인물이 아는가 (1부 3.4절의 규칙 1~4).
 * 1. audience가 있으면 그 사람들과 알려진(disclose) 사람만 안다
 * 2. 추출 사실은 첫 근거 노드(validFrom)에 그 인물이 있었으면 안다. 출연 기록이 없는 노드의 사실은 모두 안다
 * 3. 진술은 말한 사람과 그 자리에 있던 사람이 안다
 * 4. 작가 사실(audience 없음)은 모두 안다. 자기 자신에 관한 사실은 안다
 */
export function knows(view: StateView, f: Fact, pov: Id | undefined): boolean {
  if (!pov) return true;
  const told = view.disclosures.some((d) => d.fact === f.id && d.to.includes(pov));
  if (f.audience) return f.audience.includes(pov) || told;
  if (told || f.subject === pov || f.speaker === pov) return true;
  // 속생각은 생각한 인물만 안다 (1부 2.5절 규칙 2의 예외)
  if (f.source === "thought") return false;
  if (f.origin === "author") return true;
  const at = f.evidence?.node ?? f.validFrom;
  const p = view.presences.get(at);
  if (!p) return true;
  return p.cast.includes(pov);
}

/** pov가 아는 사실만 (2부 5.2절) */
export function knownTo(view: StateView, facts: Fact[], pov: Id | undefined): Fact[] {
  if (!pov) return facts;
  return facts.filter((f) => knows(view, f, pov));
}

/** 스레드 번호(t1, t2…)는 경로에서 열린 순서다 */
export function threadRefs(view: StateView): { ref: string; thread: PlotThread }[] {
  return [...view.threads.values()].map((thread, i) => ({ ref: `t${i + 1}`, thread }));
}

/** 마지막으로 움직인 뒤 수용된 장면 수 */
export function threadIdle(path: Node[], t: PlotThread): number {
  const scenes = path.filter((n) => n.body);
  const i = scenes.findIndex((n) => n.id === t.lastTouched);
  return i < 0 ? 0 : scenes.length - 1 - i;
}

export function openThreads(view: StateView): PlotThread[] {
  return [...view.threads.values()].filter((t) => t.status === "open" || t.status === "advanced");
}

/** 노드의 이야기 시점과 회상 여부 (직전 노드의 시점이 타임라인 끝이 아니면 회상 중) */
export function clockOf(view: StateView, path: Node[]): { moment: StoryMoment; flashback: boolean; last?: NodeId } {
  const last = [...path].reverse().find((n) => view.placement.has(n.id));
  const id = last ? view.placement.get(last.id)! : BASE_MOMENT.id;
  const moment = view.moments.find((m) => m.id === id) ?? BASE_MOMENT;
  const flashback = view.moments[view.moments.length - 1]?.id !== moment.id;
  return { moment, flashback, last: last?.id };
}

/** 코어의 상태 인터페이스에 끼우는 구현 */
/** 엑스트라 명부 (2026-11-25). 엔티티에서 만들고, 나온 횟수와 장면은 경로의 출연 기록에서 센다 */
export function extras(view: StateView, path: Node[]): ExtraEntry[] {
  const scenes = path.filter((n) => n.body);
  const list = [...view.entities.values()].filter(isExtra).map((entity, order) => {
    const seen = scenes.map((n, i) => ({ node: n.id, scene: i + 1 })).filter((s) => view.presences.get(s.node)?.cast.includes(entity.id));
    return { entry: { entity, count: seen.length, first: seen[0], last: seen[seen.length - 1] } as ExtraEntry, order };
  });
  return list.sort((a, z) => (z.entry.last?.scene ?? 0) - (a.entry.last?.scene ?? 0) || a.order - z.order).map((x) => x.entry);
}

export const stateApi: StateApi = { compute: computeState, resolveDelta, knows, knownTo, threadRefs, threadIdle, openThreads, clockOf, extras };
