// 설정 재주입 (2부 7절, 7부 10절). 검수가 말투가 벗어났다고 본 인물의 설정을 다음 몇 장면 동안 다시 싣는다.

import { type Ctx, nameOf } from "../../core/assemble/assemble.ts";
import type { LoopHooks } from "../../core/kernel/module.ts";
import type { Id } from "../../core/types.ts";

/** 수용한 장면의 검수가 말투가 벗어났다고 본 인물을 적어 둔다. 다음 몇 장면의 조립이 이 기록을 읽는다 */
export const noteDrift: NonNullable<LoopHooks["accepted"]> = ({ work, run, opts }, { node, view, findings }) => {
  for (const f of findings.filter((x) => x.rule === "voice.drift" && x.entity)) {
    work.addCountNote({ kind: "reinforce", node: node.id, run: run.id, entity: f.entity!, facts: f.basis?.facts, finding: { quote: f.quote, message: f.message } });
    opts.log(`  재주입: ${nameOf(view, f.entity)}의 설정을 다음 ${work.config.reinforce.scenes}장면 동안 다시 넣습니다`);
  }
};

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
