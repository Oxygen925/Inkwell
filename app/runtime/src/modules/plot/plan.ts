// 기획 (3부 4절). 다음 장면의 자리를 정하고, 계약을 받아 검증한다. 아웃라인은 지금 장까지만 싣는다.

import { type Assembled, assemble, type Block, compose, contractBlock, type Ctx, history, staticBlock } from "../../core/assemble/assemble.ts";
import { buildNameMap } from "../../core/bible.ts";
import { type Planner, type PlanRevision, type RunOptions, type Step, Waiting } from "../../core/kernel/module.ts";
import { type Caller, StopError } from "../../core/llm.ts";
import type { Work } from "../../core/store.ts";
import type { Id, Node, SceneContract, TimeRelation } from "../../core/types.ts";
import { newId, nowIso, parseJsonObject } from "../../core/util.ts";
import { clockOf, isExtra, threadRefs } from "../../core/kernel/state.ts";
import { outlineOf } from "./outline.ts";
import { threadBlock } from "./threads.ts";

export { outlineFor } from "./outline.ts";

/**
 * 기획의 블록 순서. 정적(static) → 저변동(summaries) → 원문 창(history) → 변동(volatile) 순으로 두어 캐시 적중을 높인다.
 * 다른 모듈이 끼우는 자리: summaries, extras, state, clock(장기 기억)
 */
export const PLAN_ORDER = ["static", "summaries", "history", "entities", "extras", "state", "threads", "clock", "outline", "original", "direction", "revise", "errors", "task"];

/** 기획 (3부 4절). id 대신 이름으로 받아 코드가 되돌린다. 스레드는 번호(t3)로 지목한다 */
export function planMessages(ctx: Ctx, opts: { direction?: string; chapter: string; index: number; errors?: string[]; mustClose?: boolean; factor?: number; revise?: PlanRevision }): Assembled {
  const { view } = ctx;
  // 엑스트라는 명부 블록(extras)에 따로 싣는다
  const ents = [...view.entities.values()].filter((e) => !isExtra(e));
  const hist = history(ctx);
  const rewrite = !!ctx.original;
  // 아웃라인: 끝나지 않은 항목에 번호(o1)를 붙여 싣는다. 다시 쓰기에는 싣지 않는다
  const ov = outlineOf(ctx, opts.chapter);
  const outline = rewrite ? "" : ov.text;
  const hasItems = !rewrite && Object.keys(ov.items).length > 0;
  // 고쳐 쓰는 계약은 맡은 항목을 앞 계약에서 물려받는다. 다시 묻지 않는다
  const askCovers = hasItems && !opts.revise;
  const refs: Record<string, Id> = {};
  for (const t of threadRefs(view)) refs[t.ref] = t.thread.id;
  const own: Block[] = [
    { id: "static", zone: "static", role: "system", priority: 10, required: true, text: staticBlock(ctx) },
    { id: "entities", zone: "volatile", role: "user", priority: 10, required: true, text: `# 등장할 수 있는 엔티티\n${ents.map((e) => `- ${e.name} (${e.kind}${e.aliases.length ? `, 별칭 ${e.aliases.join("/")}` : ""})`).join("\n")}` },
    { id: "threads", zone: "volatile", role: "user", priority: 6, text: rewrite ? "" : threadBlock(ctx) },
    { id: "history", zone: "history", role: "user", priority: 8, text: hist.text ? `# 직전 장면\n${hist.text}` : "" },
    { id: "outline", zone: "volatile", role: "user", priority: 7, text: outline ? `# 아웃라인\n${outline}` : "" },
    { id: "original", zone: "volatile", role: "user", priority: 10, required: true, text: rewrite ? `# 원래 장면 (이 장면을 같은 자리에서 다시 쓴다)\n${ctx.original}` : "" },
    { id: "direction", zone: "volatile", role: "user", priority: 10, required: true, text: opts.direction ? `# 작가의 방향 메모\n${opts.direction}` : "" },
    // 검수가 시나리오의 오류를 지목해 다시 기획할 때: 앞선 계약과 지목된 문제를 보여 준다
    {
      id: "revise", zone: "volatile", role: "user", priority: 10, required: true,
      text: opts.revise
        ? `# 고칠 계약 (이 계약으로 쓴 초안에서 시나리오의 문제가 드러났다)\n${contractBlock(ctx, opts.revise.contract).split("\n").slice(1).join("\n")}\n문제:\n${opts.revise.problems.map((p) => `- ${p}`).join("\n")}`
        : "",
    },
    { id: "errors", zone: "volatile", role: "user", priority: 10, required: true, text: opts.errors?.length ? `# 앞선 계약의 문제 (고쳐서 다시 낸다)\n${opts.errors.map((e) => `- ${e}`).join("\n")}` : "" },
    {
      id: "task", zone: "volatile", role: "user", priority: 10, required: true, text: `# 과업
과업: plan
${rewrite
  ? `위 '원래 장면'을 같은 자리에서 다시 쓰기 위한 계약을 JSON 하나로만 낸다. gist와 must는 원래 장면에서 실제로 일어난 핵심 사건으로, scenario는 원래 장면이 실제로 흘러간 순서로 채운다. 원래 장면 뒤에 일어날 일은 넣지 않는다.`
  : `다음 장면의 계약을 JSON 하나로만 낸다. 지금은 ${opts.chapter}의 ${opts.index}번째 장면이다.`}
{
  "gist": "장면의 요지 한두 문장",
  "cast": ["출연 인물 이름. 위 목록의 이름을 그대로"],
  "pov": "시점 인물 이름 (cast 안에서)",
  "location": "장소 이름 (위 목록에 있으면) 또는 null",
  "mentions": ["이 장면에 나오지 않지만 회상이나 대화에서 언급될 인물 이름. 위 목록의 이름을 그대로. 없으면 빈 배열"],
  "introduces": ["처음 나오는 인물의 이름. 없으면 빈 배열"],
  "threads": ["이 장면에서 움직일 열린 줄기 번호(t1). 없으면 빈 배열"],
  "time": {"relation": "same|later|earlier (직전 장면 대비)", "label": "later·earlier면 시점 표지(예: 다음 날 아침), 아니면 null"},
  "must": ["반드시 일어날 일. 1~3개"],
  "scenario": ["이 장면에서 처음부터 끝까지 순서대로 일어날 일. 3~5개. 사건·대화·선택의 전환만 적고, 같은 행동의 반복이나 사소한 잔동작을 단계로 쪼개지 않는다"],
  "mustNot": ["일어나면 안 되는 일을 긍정문으로. 예: '두 사람이 서로의 정체를 알게 된다'. 아직 밝혀지면 안 되는 것, 시점 인물이 모르는 것"],${askCovers ? `
  "covers": ["이 장면이 담는 아웃라인 항목의 번호(o1)"],` : ""}
  "closesChapter": false
}
- mustNot에는 '~하지 않는다' 같은 부정문을 쓰지 않는다. 일어나면 안 되는 사건 자체를 적는다.
- scenario는 이 장면의 시나리오다. 집필은 이 단계를 순서대로 본문으로 옮기고, 여기에 없는 큰 사건을 더하지 않는다. 그러니 장면이 시작하는 지점에서 맺는 지점까지 빠진 고리 없이 적는다. 직전 장면과 같은 자리·시간(same)으로 이어질 때는 첫 단계에 장소나 분위기를 새로 깔지 않고 직전 장면 끝에서 바로 이어지는 행동·변화로 시작한다. 시간·장소가 바뀔 때만 바뀐 상황을 짧게 짚는다. 마지막 단계는 장면이 끝나는 지점이다.
- must의 일은 모두 scenario의 어느 단계에 들어 있어야 한다. mustNot의 일은 어느 단계에도 넣지 않는다.
- scenario의 단계에는 사건과 행동, 드러나는 정보, 인물의 태도 변화를 적는다. 대사는 요지만 적고(예: '상대의 부탁을 돌려서 거절한다') 대사 문장을 지어 쓰지 않는다. 묘사나 문체도 적지 않는다.
- closesChapter는 이 장면으로 챕터가 끝나면 true다.${opts.revise ? `
- 위 '고칠 계약'을 고쳐서 다시 낸다. 그 계약으로 쓴 초안을 검수했더니 시나리오에 문제가 있었다. '문제'에 적힌 단계를 고치고, 그 때문에 앞뒤 단계가 달라져야 하면 함께 고친다. 문제가 없는 단계와 gist, cast, pov, must, mustNot은 바꿔야 할 까닭이 없으면 그대로 둔다. closesChapter는 고칠 계약과 같게 낸다.` : ""}${opts.mustClose ? `\n- 이 챕터는 장면 수 상한에 닿았다. 이 장면으로 챕터를 마무리한다 (closesChapter: true).${hasItems ? " 이 장면에 담지 못한 항목은 다음 챕터로 넘어간다. 한 장면에 몰아 담지 않는다." : ""}` : ""}${rewrite ? "" : hasItems ? `
- 한 챕터는 장면 여러 개(많아야 ${ctx.work.config.chapterMaxScenes}개)로 나눠 쓴다. 아웃라인에서 번호([o1])가 붙은 항목이 아직 일어나지 않은 일이다. 이 장면에는 그 가운데 다음 차례 하나만 담고(짧은 항목이면 둘까지), 그 뒤 항목은 다음 장면에 남긴다.${askCovers ? " 담는 항목의 번호를 covers에 적는다." : ""} '(끝남)'이 붙은 항목은 이미 일어났으니 다시 담지 않는다. 남긴 항목이 이 장면에서 일어나지 않게 mustNot에 적는다. 번호가 붙은 항목이 이 장면으로 모두 담길 때에만 closesChapter를 true로 한다.` : ov.allDone ? `
- 아웃라인의 지금 챕터 항목은 모두 일어났다('(끝남)'). 이 장면은 챕터를 마무리하는 장면으로 쓰고 closesChapter를 true로 한다. 아웃라인에 없는 큰 사건을 새로 벌이지 않는다.` : `
- 한 챕터는 장면 여러 개(많아야 ${ctx.work.config.chapterMaxScenes}개)로 나눠 쓴다. 이 장면에는 아웃라인의 지금 챕터에서 아직 일어나지 않은 다음 항목 하나만 담고(짧은 항목이면 둘까지), 그 뒤 항목은 다음 장면에 남긴다. 남긴 항목이 이 장면에서 일어나지 않게 mustNot에 적는다. 챕터의 마지막 항목을 담은 장면에서만 closesChapter를 true로 한다.`}${outline ? `
- 이미 쓰인 본문에서 정해진 것(위의 상태와 요약, 직전 장면)이 아웃라인보다 앞선다. 아웃라인의 항목이 지금까지의 사실과 어긋나면(이미 다르게 일어난 일을 전제하거나, 그 자리에 있을 수 없는 인물이 나오는 경우) 글자 그대로 따르지 않는다. 그 항목이 이야기에서 하려던 일을 지금의 사실에 맞게 바꿔서 담는다.` : ""}${!rewrite && !hist.text ? `
- 이 장면은 이야기의 첫 장면이다. 아무 사건도 없는 일상·처지 소개만으로 장면을 채우지 않는다. 첫 장면부터 핵심 인물과의 만남이나 첫 갈등·이변이 바로 일어나게 두고, 시점 인물의 처지와 핵심 규칙은 그 사건 안에서 자연스럽게 드러나게 한다.` : ""}`,
    },
  ];
  // 다시 쓰기에서는 현재 상태·시점·줄기·아웃라인을 넣지 않는다. 원래 장면 뒤의 일로 끌려가기 때문이다
  const { blocks, warnings } = compose("plan", own, { ctx, window: hist.node }, rewrite ? ["state", "clock"] : []);
  const { messages, assembly } = assemble(ctx, blocks, ctx.work.config.budget.outputOther, opts.factor ?? 1, { warnings, window: hist.node?.id });
  return { messages, refs, meta: [], assembly, reassemble: (factor) => planMessages(ctx, { ...opts, factor: (opts.factor ?? 1) * factor }) };
}

export function nextSlot(work: Work, path: Node[]): { chapter: string; index: number } {
  const last = [...path].reverse().find((n) => n.body);
  const contracts = new Map(work.contracts().map((c) => [c.id, c]));
  let chapter = last?.chapter ?? "ch1";
  const lastContract = last?.contract ? contracts.get(last.contract) : undefined;
  if (lastContract?.closesChapter) chapter = `ch${Number(chapter.replace(/\D/g, "") || "1") + 1}`;
  const index = path.filter((n) => n.body && n.chapter === chapter).length + 1;
  return { chapter, index };
}

// ────────────────────────────────────────── 기획

export async function plan(
  ctx: Ctx, caller: Caller,
  slot: { chapter: string; index: number; direction?: string; length: SceneContract["length"]; mustClose?: boolean; revise?: PlanRevision },
  opts: RunOptions, step: Step,
): Promise<SceneContract> {
  let errors: string[] | undefined;
  const started = nowIso();
  const calls: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await caller.call("plan", "plan", planMessages(ctx, { ...slot, errors }));
    calls.push(r.callId);
    const raw = parseJsonObject<{
      gist?: string; cast?: string[]; pov?: string; location?: string | null; introduces?: string[]; mentions?: string[];
      must?: string[]; mustNot?: string[]; scenario?: unknown; covers?: unknown; closesChapter?: boolean; threads?: unknown; time?: { relation?: string; label?: string | null };
    }>(r.text);
    errors = [];
    if (!raw) {
      errors.push("JSON을 읽지 못했다");
      continue;
    }
    const names = buildNameMap([...ctx.view.entities.values()]);
    const introduces = (raw.introduces ?? []).filter((n) => !names.has(n));
    const cast: Id[] = [];
    for (const n of raw.cast ?? []) {
      const id = names.get(n);
      if (id) cast.push(id);
      else if (!introduces.includes(n)) errors.push(`cast의 '${n}'이 엔티티 목록에 없다. 새 인물이면 introduces에 적는다`);
    }
    const pov = raw.pov ? names.get(raw.pov) : undefined;
    if (raw.pov && !pov) errors.push(`pov '${raw.pov}'를 찾지 못했다`);
    if (pov && !cast.includes(pov)) errors.push("pov가 cast 안에 없다");
    // 장소는 엔티티가 아닐 수 있다. 못 찾으면 비우고 계속한다
    const location = raw.location ? names.get(raw.location) : undefined;
    if (raw.location && !location) opts.log(`  장소 '${raw.location}'는 엔티티가 아니라 계약에서 뺐습니다`);
    // 언급 인물: 못 찾거나 출연진에 있으면 뺀다 (오류로 보지 않는다)
    const mentions: Id[] = [];
    for (const n of raw.mentions ?? []) {
      const id = names.get(n);
      if (!id) opts.log(`  언급 인물 '${n}'는 엔티티가 아니라 뺐습니다`);
      else if (!cast.includes(id) && !mentions.includes(id)) mentions.push(id);
    }
    // 줄기: 번호를 풀고, 없거나 닫힌 줄기는 뺀다 (오류로 보지 않는다)
    const refs = new Map(threadRefs(ctx.view).map((t) => [t.ref, t.thread]));
    const move: Id[] = [];
    for (const ref of Array.isArray(raw.threads) ? raw.threads : []) {
      const t = typeof ref === "string" ? refs.get(ref.trim().replace(/^\[|\]$/g, "")) : undefined;
      if (!t || t.status === "resolved" || t.status === "dropped") opts.log(`  줄기 '${String(ref)}'는 열린 줄기가 아니라 뺐습니다`);
      else if (!move.includes(t.id)) move.push(t.id);
    }
    // 시간: 모르는 값이면 뺀다
    let time: SceneContract["time"];
    const rel = raw.time && typeof raw.time === "object" ? raw.time.relation : undefined;
    if (rel === "same" || rel === "later" || rel === "earlier") {
      time = { relation: rel as TimeRelation, label: raw.time?.label?.trim() || undefined, asOf: clockOf(ctx.view, ctx.path).moment.id };
    } else if (raw.time) opts.log(`  시간 관계 '${String(rel)}'를 읽지 못해 계약에서 뺐습니다`);
    if (!raw.must?.length) errors.push("must가 비었다");
    // 시나리오: 글이 아닌 것과 빈 줄은 버린다. 하나도 없으면 다시 받는다 (집필이 이 순서로 쓴다)
    const scenario = (Array.isArray(raw.scenario) ? raw.scenario : []).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim());
    if (!scenario.length) errors.push("scenario가 비었다. 장면에서 순서대로 일어날 일을 단계로 적는다");
    if (!raw.gist) errors.push("gist가 비었다");
    if (errors.length) {
      opts.log(`  계약 검증 실패: ${errors.join("; ")}`);
      continue;
    }
    const closes = slot.revise ? slot.revise.contract.closesChapter : raw.closesChapter || slot.mustClose || undefined;
    // 맡은 아웃라인 항목: 번호를 글로 되돌린다. 모르는 번호는 뺀다 (오류로 보지 않는다).
    // 번호가 붙은 항목이 있는데 하나도 적지 않았으면 기록 없는 장면으로 둔다(covers 없음). 그 장의 남은 항목은 지금까지처럼 기획이 요약을 보고 판단한다
    let covers: string[] | undefined;
    if (slot.revise) covers = slot.revise.contract.covers;
    else if (!ctx.original) {
      const ov = outlineOf(ctx, slot.chapter);
      const numbered = Object.keys(ov.items).length;
      if (numbered) {
        const got: string[] = [];
        for (const ref of Array.isArray(raw.covers) ? raw.covers : []) {
          const text = typeof ref === "string" ? ov.items[ref.trim().replace(/^\[|\]$/g, "")] : undefined;
          if (!text) opts.log(`  아웃라인 항목 '${String(ref)}'는 번호가 붙은 항목이 아니라 뺐습니다`);
          else if (!got.includes(text)) got.push(text);
        }
        if (got.length) covers = got;
        else opts.log("  맡은 아웃라인 항목을 적지 않았습니다. 이 장의 남은 항목은 진도 기록 없이 갑니다");
        if (closes && got.length && got.length < numbered) opts.log(`  남은 아웃라인 항목 ${numbered - got.length}개는 다음 챕터로 넘어갑니다`);
      } else if (ov.structured) covers = [];
    }
    const contract: SceneContract = {
      id: newId("sc"),
      chapter: slot.chapter,
      index: slot.index,
      // 고쳐 쓰는 계약은 챕터를 닫는지를 앞선 계약에서 물려받는다
      closesChapter: closes,
      covers,
      gist: raw.gist!,
      cast,
      pov,
      location,
      mentions: mentions.length ? mentions : undefined,
      threads: move.length ? { move } : undefined,
      time,
      introduces,
      must: raw.must!.map((text, i) => ({ id: `m${i + 1}`, text })),
      mustNot: (raw.mustNot ?? []).map((text, i) => ({ id: `n${i + 1}`, text })),
      scenario: scenario.map((text, i) => ({ id: `s${i + 1}`, text })),
      length: { target: slot.length.target, max: slot.length.max },
    };
    step({ stage: "plan", unit: contract.id, status: "done", output: contract.id, calls, started });
    return contract;
  }
  step({ stage: "plan", unit: "-", status: "failed", calls, started, note: errors?.join("; ") });
  throw new StopError("plan-invalid", `계약을 두 번 받았지만 검증에 실패했습니다: ${errors?.join("; ")}`);
}

/** 루프에 끼우는 기획자. 아웃라인 승인을 확인하고, 다음 장면의 자리를 정해 계약을 받는다 */
export const planner: Planner = {
  async plan({ work, caller, opts, step }, { ctx, path, rewriteOf, direction, revise }) {
    // 시나리오를 고쳐 쓰기: 같은 자리의 계약을 다시 받는다. 아웃라인 승인은 앞선 계약 때 이미 확인했다
    if (revise) {
      const { chapter, index } = revise.contract;
      opts.log(`\n[기획] ${chapter} ${index}번째 장면의 시나리오를 고쳐 씁니다`);
      return plan(ctx, caller, { chapter, index, direction, length: work.config.length, revise }, opts, step);
    }
    // 아웃라인 승인 게이트: 기획이 아웃라인을 읽을 때만. 비었으면 보지 않는다. 내용이 바뀌면 다시 승인을 받는다
    const outline = work.outlineHash();
    if (work.config.gates.outline && !rewriteOf && outline && work.approval("outline", outline) !== "approve") throw new Waiting("outline", outline);
    const slot = rewriteOf
      ? { chapter: rewriteOf.chapter ?? "ch1", index: path.filter((n) => n.body && n.chapter === (rewriteOf.chapter ?? "ch1")).length + 1 }
      : nextSlot(work, path);
    const mustClose = !rewriteOf && slot.index >= work.config.chapterMaxScenes;
    opts.log(`\n[기획] ${slot.chapter} ${slot.index}번째 장면${rewriteOf ? " (리롤: 원래 장면에서 계약을 뽑아 같은 자리를 다시 씁니다)" : ""}${mustClose ? " (챕터 장면 수 상한: 이 장면에서 닫는다)" : ""}`);
    const carried = rewriteOf ? 0 : outlineOf(ctx, slot.chapter).carried;
    if (carried) opts.log(`  앞 챕터에서 끝나지 않은 아웃라인 항목 ${carried}개가 넘어왔습니다`);
    return plan(ctx, caller, { ...slot, direction, length: work.config.length, mustClose }, opts, step);
  },
};
