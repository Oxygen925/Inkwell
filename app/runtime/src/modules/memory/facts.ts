// 상태에서 사실 고르기 (2부 5절). 장면에 필요한 사실, 언급될 인물, 이야기 시점.

import { type Ctx, isFixedAuthorFact } from "../../core/assemble/assemble.ts";
import type { Fact, Id, NodeId, SceneContract } from "../../core/types.ts";
import { clockOf, knownTo } from "./state.ts";

/**
 * 장면 사실: 출연진·장소·항상 포함. 시점 인물이 모르는 것은 뺀다 (2부 5절).
 * 원문 창(직전 장면)에서 나온 사실은 본문에 보이므로 뺀다. 엔티티마다 factsPerEntity개까지
 */
export function sceneFacts(ctx: Ctx, contract: SceneContract, windowNode?: NodeId): { facts: Fact[]; dropped: number } {
  const focus = new Set<Id>([...contract.cast, ...(contract.location ? [contract.location] : [])]);
  const inScene = new Set<Id>([...focus, ...(contract.mentions ?? [])]);
  const per = ctx.work.config.budget.factsPerEntity;
  let facts = [...ctx.view.facts, ...ctx.view.claims].filter((f) => {
    if (f.always) return true;
    // 관계 사실은 당사자 둘 다 이 장면에 나오거나 언급될 때만 싣는다 (불출연 인물 관계 오염 방지)
    if (f.category === "relation" && f.object) return inScene.has(f.subject) && inScene.has(f.object);
    return focus.has(f.subject) || (f.object && focus.has(f.object));
  });
  facts = knownTo(ctx.view, facts, contract.pov);
  facts = facts.filter((f) => !windowNode || f.evidence?.node !== windowNode);
  // cast-profiles에 이미 실린 출연진의 고정 작가 설정은 다시 넣지 않는다
  facts = facts.filter((f) => !(contract.cast.includes(f.subject) && isFixedAuthorFact(f)));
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
 * 언급될 인물 (자리에 없음). 인물마다 1줄 소개와 핵심 사실 3줄까지. 시점 인물이 모르는 것은 뺀다.
 * 대사를 하지 않으므로 예시 대사는 넣지 않는다.
 */
export function mentionBlock(ctx: Ctx, contract: SceneContract): { text: string; facts: Fact[] } {
  const ids = (contract.mentions ?? []).filter((id) => !contract.cast.includes(id));
  if (!ids.length) return { text: "", facts: [] };
  const per = Math.min(3, ctx.work.config.budget.factsPerEntity);
  const all: Fact[] = [];
  const parts = ids.map((id) => {
    const e = ctx.view.entities.get(id);
    if (!e) return "";
    let facts = knownTo(ctx.view, ctx.view.facts.filter((f) => f.subject === id), contract.pov);
    // 고정 범주(특성·사건)를 먼저, 작가 설정을 먼저
    const rank = (f: Fact) => (f.category === "trait" || f.category === "event" ? 0 : 1) + (f.origin === "author" ? 0 : 2);
    facts = facts.sort((a, b) => rank(a) - rank(b)).slice(0, per);
    all.push(...facts);
    const note = ctx.bible.notes.find((n) => n.entity === id && (!n.audience || (contract.pov && n.audience.includes(contract.pov))));
    const summaryLine = note ? note.text.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    return [`- ${e.name}${e.aliases.length ? ` (${e.aliases.join(", ")})` : ""}${summaryLine ? `: ${summaryLine}` : ""}`, ...facts.map((f) => `  - ${f.attr}: ${f.value}`)]
      .filter(Boolean)
      .join("\n");
  });
  return { text: `# 언급될 인물 (이 장면에 나오지 않는다. 회상이나 대화 속에서만)\n${parts.filter(Boolean).join("\n")}`, facts: all };
}

/** 이야기 시점 블록 */
export function clockBlock(ctx: Ctx): string {
  const c = clockOf(ctx.view, ctx.path);
  if (ctx.view.moments.length <= 1 && !c.last) return "";
  return `# 이야기 시점\n직전 장면: ${c.moment.label}${c.flashback ? " (회상 중. 이야기의 현재는 그보다 뒤다)" : ""}\n지금까지 (이야기 순서): ${ctx.view.moments.map((m) => m.label).join(" → ")}`;
}
