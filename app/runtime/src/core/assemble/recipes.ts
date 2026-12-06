// 코어가 맡는 과업의 조립: 집필 계열(write, continue, regenerate), 검수(review), 문단 재작성(rewrite).
// 기획, 추출, 요약의 조립은 그 일을 맡은 모듈에 있다.

import { styleGuides } from "../style/engine.ts";
import { WRITING_RULES } from "../style/rules-prose.ts";
import type { Fact, Id, SceneContract } from "../types.ts";
import { addressBlock, type Assembled, assemble, type Block, castProfilesBlock, compose, contractBlock, type Ctx, defineRecipe, factLine, history, historyTail, staticBlock } from "./assemble.ts";

/**
 * 집필의 블록 순서. 코어가 만드는 블록과 모듈이 끼우는 블록의 자리를 함께 정한다.
 * 모듈이 끼우는 자리: summaries, scene-facts, mentions, clock, reinforce(장기 기억), threads(플롯)
 */
const WRITE_ORDER = ["static", "summaries", "history", "cast-profiles", "scene-facts", "mentions", "clock", "threads", "address", "reinforce", "guides", "contract", "original", "avoid", "prev-tail", "task"];
defineRecipe("write", WRITE_ORDER);

const TAG_RULE = `대사(큰따옴표)마다 여는 따옴표 바로 앞에 화자 표식을 붙인다. 형식은 [[화자>청자]]이다.
- 이름은 출연진에 적힌 이름을 그대로 쓴다. 청자가 여럿이면 쉼표로 잇고, 모두에게 하는 말이면 '모두', 혼잣말이면 '혼잣말'이라고 쓴다.
- 단독 대사 예: [[화자 이름>청자 이름]] "대사"
- 서술과 함께 쓰는 예: 서진은 찻잔을 내려놓았다. [[화자 이름>청자 이름]] "잠깐만요."
- 표식 말고는 다른 메타 표기를 쓰지 않는다.`;

// ────────────────────────────────────────── 과업별 조립

/** 집필 계열의 공통 메시지 (write, continue, regenerate, rewrite) */
export function writeMessages(ctx: Ctx, contract: SceneContract, opts: { avoid?: string[]; factor?: number } = {}): Assembled {
  const hist = history(ctx);
  const tail = hist.text ? historyTail(hist.text) : "";
  const guides = styleGuides(ctx);
  const rel = contract.time?.relation;
  // 첫 장면은 현장 착지(2~4문장) 뒤 사건으로 들어가고, 이어지는 장면은 재오프닝·마지막 문장 반복 없이 곧장 다음 호흡으로 잇는다
  const where = !hist.text
    ? "이야기의 첫 장면으로 쓴다. 맥락 없는 대사나 전문 용어로 급발진하지 않고, 먼저 2~3문장으로 지금 눈앞의 시간·공간·감각에 바로 착지한 뒤 사건으로 들어간다. 신분·출연진·과거사·세계 규칙을 독자에게 브리핑하거나 해설하지 않고, 인물들의 동작과 대화 속에서 지금 벌어지는 일만 자연스럽게 보여 준다."
    : rel === "later" || rel === "earlier"
      ? "직전 장면에서 시간이나 장소가 바뀐 이어짐으로 쓴다. 달라진 시간·장소만 한두 문장으로 짧게 짚고 곧장 사건으로 들어가며, 직전 장면에 이미 나온 인물·장소·물건을 처음 보듯 다시 소개하지 않는다."
      : "위 '직전 장면의 마지막 대목' 바로 다음 호흡에서 이어 쓴다. 새 장면을 처음 여는 것처럼 장소·분위기·인물·물건을 다시 소개하지 말고, 직전 마지막 문장의 동작·이미지·어휘를 첫 문장에서 되풀이하지 않는다. 바로 다음 행동·대사·변화로 곧장 들어간다.";
  const task = ctx.original
    ? `장면 계약대로, 아래 '원래 장면'과 같은 자리에서 같은 사건을 다른 버전으로 쓴다. 원래 장면의 문장을 옮기지 않는다. 원래 장면 뒤에 일어날 일은 쓰지 않는다. ${where}`
    : hist.text
      ? `장면 계약대로 이야기의 다음 대목을 소설 본문으로 이어 쓴다. ${where}`
      : `장면 계약대로 다음 장면 하나를 소설 본문으로 쓴다. ${where}`;
  // 시나리오가 있는 계약은 그 순서로 쓴다. 분량은 시나리오가 정하고, 짧다고 이어 쓰지 않는다 (2026-11-24 사용자 결정)
  const flow = contract.scenario?.length
    ? " 계약의 시나리오 단계를 순서대로 빠짐없이 본문으로 옮기고, 마지막 단계에서 장면을 맺는다. 준비·이동 단계는 간결하게 묶어 넘기고 갈등이나 변화가 드러나는 핵심 단계에 호흡을 싣는다. 시나리오에 없는 큰 사건을 더하지 않으며, 단계 문장을 그대로 옮기지 않는다."
    : "";
  const castProfiles = castProfilesBlock(ctx, contract);
  const own: Block[] = [
    // 집필은 불출연 주요 인물을 static에서 빼고 cast-profiles에 출연진만 싣는다
    { id: "static", zone: "static", role: "system", priority: 10, required: true, text: staticBlock(ctx, { majors: false }) },
    { id: "history", zone: "history", role: "user", priority: 8, text: hist.text ? `# 직전 장면\n${hist.text}` : "", fit: (max) => ({ text: `# 직전 장면\n…${hist.text.slice(-(max - 12))}`, dropped: 0 }) },
    { id: "cast-profiles", zone: "volatile", role: "user", priority: 8, text: castProfiles.text },
    { id: "address", zone: "volatile", role: "user", priority: 8, text: addressBlock(ctx, contract.cast) },
    { id: "guides", zone: "volatile", role: "user", priority: 8, text: guides.length ? `# 문체 교정 지침\n${guides.map((g) => `- ${g}`).join("\n")}` : "" },
    { id: "contract", zone: "volatile", role: "user", priority: 10, required: true, text: contractBlock(ctx, contract) },
    { id: "original", zone: "volatile", role: "user", priority: 10, required: true, text: ctx.original ? `# 원래 장면 (같은 자리를 다시 쓴다)\n${ctx.original}` : "" },
    { id: "avoid", zone: "volatile", role: "user", priority: 10, required: true, text: opts.avoid?.length ? `# 피해야 할 것 (앞선 시도에서 나온 문제)\n${opts.avoid.map((a) => `- ${a}`).join("\n")}` : "" },
    { id: "prev-tail", zone: "volatile", role: "user", priority: 9, text: tail ? `# 직전 장면의 마지막 대목 (여기까지 이미 쓰였다. 바로 다음 호흡에서 이어 쓴다)\n${tail}` : "" },
    { id: "task", zone: "volatile", role: "user", priority: 10, required: true, text: `# 과업\n과업: write\n${task}${flow} 제목, 설명, 메모 없이 본문만 쓴다.\n${TAG_RULE}\n\n${ctx.writingRules ?? WRITING_RULES}` },
  ];
  // 모듈이 끼운 블록이 WRITE_ORDER의 자리에 들어간다. 블록에 실린 사실은 검수가 그대로 받는다
  const { blocks, facts: modFacts, warnings } = compose("write", own, { ctx, contract, window: hist.node });
  const facts = [...castProfiles.facts, ...modFacts].filter((f, i, arr) => arr.findIndex((x) => x.id === f.id) === i);
  const { messages, assembly } = assemble(ctx, blocks, ctx.work.config.budget.outputWrite, opts.factor ?? 1, {
    warnings, window: hist.node?.id, stateAt: ctx.path[ctx.path.length - 1]?.id,
  });
  const meta = assembly.blocks.map((b) => ({ block: b.id, chars: b.tokens, dropped: b.dropped }));
  return {
    messages, refs: {}, meta, facts, assembly,
    reassemble: (factor) => writeMessages(ctx, contract, { ...opts, factor: (opts.factor ?? 1) * factor }),
  };
}

/** LLM 검수 (3부 6.2절, 7부 7절). 사실 목록, 계약, 출연 인물의 말투 기준, 초안만 본다 */
export function reviewMessages(ctx: Ctx, contract: SceneContract, facts: Fact[], draftWithTags: string): Assembled {
  const refs: Record<string, Id> = {};
  const sys = staticBlock(ctx, { numberRules: refs, voice: false, majors: false });
  const majors = ctx.bible.entities.filter((e) => e.major).map((e) => e.id);
  const all = [
    ...facts,
    ...ctx.view.facts.filter((f) => majors.includes(f.subject) && (contract.cast.includes(f.subject) || contract.mentions?.includes(f.subject))),
  ].filter((f, i, arr) => arr.findIndex((x) => x.id === f.id) === i);
  const lines = all.map((f, i) => {
    refs[`f${i + 1}`] = f.id;
    return `- ${factLine(ctx.view, f, `f${i + 1}`)}`;
  });
  // voice.drift의 기준: 출연 인물의 설명 첫 문단과 예시 대사 (2부 7절)
  const voices = contract.cast
    .map((id) => {
      const e = ctx.view.entities.get(id);
      const note = ctx.bible.notes.find((n) => n.entity === id && !n.audience);
      const ex = (ctx.bible.examples[id] ?? []).slice(0, 3);
      if (!e || (!note && !ex.length)) return "";
      return `- ${e.name}: ${note ? note.text.slice(0, 200) : ""}${ex.length ? ` / 예시 대사: ${ex.join(" / ")}` : ""}`;
    })
    .filter(Boolean);
  const prevTail = historyTail(history(ctx).text);
  const user = [
    `# 사실 목록\n${lines.join("\n")}`,
    addressBlock(ctx, contract.cast, refs),
    voices.length ? `# 인물 말투 기준\n${voices.join("\n")}` : "",
    contractBlock(ctx, contract),
    prevTail ? `# 직전 장면의 마지막 대목 (장면 경계 연속성 대조용)\n${prevTail}` : "",
    `# 초안\n${draftWithTags}`,
    `# 과업
과업: review
초안을 위 사실 목록, 세계 규칙, 호칭·말투, 인물 말투 기준, 장면 계약과 대조한다. 서술 문체는 style.tell 말고는 판정하지 않는다.
JSON 하나로만 낸다.
{
  "must": [{"id": "m1", "status": "done 또는 missing", "quote": "done이면 그 일이 일어난 초안의 문장 그대로"}],${contract.scenario?.length ? `
  "scenario": [{"id": "s1", "status": "done 또는 missing"}],` : ""}
  "findings": [{"rule": "fact.contradiction | world.rule | contract.mustnot | voice.register | voice.address | voice.drift | scene.continuity | style.tell${contract.scenario?.length ? " | scenario.flaw" : ""}", "quote": "문제가 된 초안의 문장 그대로", "basis": ["f3", "w1", "n1", "a1" 중 근거 번호"], "entity": "voice.drift면 그 인물 이름", "against": "scene.continuity면 어긋나는 초안의 다른 문장 그대로", "type": "style.tell이면 강조, 정보, 설명 중 하나", "message": "무엇이 어긋났는지 한 문장"}]
}
- style.tell은 서술이 독자에게 맡길 것을 대신 해 줄 때 낸다. 설명: 인물의 말이나 행동, 단서의 뜻을 화자가 풀어 짚는 문장. 강조: 이미 보여 준 것을 다시 세워 힘주는 문장(같은 단서나 숫자를 되풀이, 한 줄 문단으로 의미를 세움). 정보: 장면에 필요 없는 정보를 늘어놓거나 같은 배경 묘사를 장면 안에서 되풀이하는 문장. 근거 번호 없이 type을 적는다. 뚜렷한 것만, type마다 가장 두드러진 하나씩만 낸다.
- voice.drift는 인물의 대사가 말투 기준(설명, 예시 대사)에서 뚜렷하게 벗어났을 때만 낸다. 근거 번호 대신 entity를 적는다.
- scene.continuity는 초안 안에서 앞뒤가 어긋나거나, '직전 장면의 마지막 대목'과 초안이 물리적으로 어긋나거나(예: 직전 장면 끝에서 닫은 문이 열려 있음, 두고 온 물건을 바로 꺼냄, 떠난 장소에 그대로 있음), 본문에 설명 없이 상황이 바뀔 때 낸다. 동선과 이동 수단(걸어가던 인물이 차에 탔다는 서술 없이 차를 몰고 있음, 문 앞에 있던 인물이 이동 없이 계산대 앞에서 행동), 물건의 상태·순서(아직 손에 들고 있는 물건을 이미 내려놓은 것처럼 말함, 앞에서 들지도 않은 발뒤꿈치를 갑자기 내림), 날씨(안개만 묘사된 장면에 앞에서 내린 적 없는 비나 빗물), 시간, 장소, 소지품, 누가 어디에 있는지가 해당한다.
- scene.continuity는 너그럽게 읽지 않는다. '그럴 수도 있다'고 메워 읽어야 이어지는 비약이라면, 독자가 멈칫할 곳으로 보고 낸다. 바뀐 이유나 과정이 본문에 한 문장이라도 나와 있으면 내지 않는다.
- scene.continuity의 quote에는 어긋남이 처음 드러나는 초안의 문장을 옮긴다. 빠진 과정이 있으면 그 과정이 있어야 했는데 없이 넘어간 첫 문장이다(예: 걷던 인물이 차에 탔다는 말 없이 처음 차 안에 있는 문장). 그 뒤에 이어지는 문장이 아니다. against에는 그와 맞지 않는 앞의 상황을 정한 문장을 초안 앞부분이나 '직전 장면의 마지막 대목'에서 옮긴다. 근거 번호 대신 against를 적는다.
- quote와 against는 초안에서 글자 그대로 옮긴다. 화자 표식은 빼고 옮긴다.
- 근거 번호가 없는 지적은 내지 않는다(voice.drift, scene.continuity, style.tell 제외). 문제가 없으면 findings를 빈 배열로 낸다.${contract.scenario?.length ? `
- scenario에는 장면 계약의 시나리오 단계(s1, s2…)마다 그 일이 초안에 나왔는지 적는다. 순서나 표현이 조금 달라도 그 일이 일어났으면 done이고, 초안 어디에도 없으면 missing이다.
- scenario.flaw는 초안이 시나리오를 그대로 따랐는데도 말이 안 될 때, 곧 문제의 원인이 시나리오 단계 자체에 있을 때 낸다. 물리적으로 일어날 수 없는 일(한 인물이 같은 때 두 곳에 있다, 그 시간 안에 갈 수 없는 거리를 간다, 가지고 있지 않은 물건을 쓴다, 떠났거나 자리에 없는 인물이 행동한다), 단계끼리 앞뒤가 맞지 않는 일, 사실 목록이나 세계 규칙과 어긋나는 일을 단계가 시킨 경우다. basis에 원인인 단계 번호(s3)를 적고, 사실이나 규칙과 어긋나면 그 번호도 함께 적는다. quote에는 그 문제가 드러난 초안의 문장을 옮긴다.
- 초안이 시나리오를 잘못 옮겨서 생긴 문제는 scenario.flaw가 아니라 scene.continuity나 다른 규칙으로 낸다. 같은 문제를 두 규칙으로 내지 않는다.` : ""}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  for (const m of contract.must) refs[m.id] = m.id;
  for (const m of contract.mustNot) refs[m.id] = m.id;
  for (const s of contract.scenario ?? []) refs[s.id] = s.id;
  return { messages: [{ role: "system", content: sys }, { role: "user", content: user }], refs, meta: [] };
}

/**
 * 문단 재작성 (수리 2단). 바로 앞뒤 문단을 따로 보여 준다.
 * 앞에서 이미 일어난 일을 고친 문단에 다시 넣어 겹치던 문제(2026-11-16 실사용)를 막는다
 */
export function rewriteTask(paragraph: string, problems: string[], around: { prev?: string; next?: string } = {}): string {
  return [
    around.prev ? `# 바로 앞 문단 (고치지 않는다)\n${around.prev}` : "",
    `# 고칠 문단\n${paragraph}`,
    around.next ? `# 바로 뒤 문단 (고치지 않는다)\n${around.next}` : "",
    `# 문제\n${problems.map((p) => `- ${p}`).join("\n")}`,
    `# 과업
과업: rewrite
위 '고칠 문단' 하나만 문제를 고쳐 다시 쓴다. 문단 밖의 내용은 쓰지 않는다. 대사의 화자 표식 형식은 그대로 지킨다. 고친 문단만 낸다.
- 앞 문단과 그 앞에서 이미 일어난 일(이동, 탑승, 도착, 물건을 꺼내거나 넣기, 이미 한 말)을 고친 문단에 다시 쓰지 않는다.
- 고친 문단이 바로 앞 문단, 바로 뒤 문단과 겹치거나 어긋나지 않게 잇는다.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
