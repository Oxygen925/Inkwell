// 문체 윤문 패스. 검수·수리가 끝난 초안의 사건·사실·화자 표식은 보존하면서
// AI 문체(설명조, 대비 구문 남발, 상투적 신체 반응, 번역투, 단조로운 문단 리듬)만 다듬는다.
// 안전 검사(완결성, 길이 비율, 화자 표식 보존, hard 코드 검출 비증가)를 통과할 때만 적용한다.

import { type Assembled, type Ctx, history, historyTail } from "../assemble/assemble.ts";
import type { RunOptions, Step } from "../kernel/module.ts";
import type { Caller } from "../llm.ts";
import type { Fact, Finding, SceneContract } from "../types.ts";
import { nowIso, quoteInText } from "../util.ts";
import { codeCheck, type Evaluated, reviewDraft } from "./engine.ts";
import { voicePreset } from "./voices.ts";

const MIN_LEN_RATIO = 0.8;
const MAX_LEN_RATIO = 1.2;

export function polishMessages(ctx: Ctx, contract: SceneContract, draftWithTags: string, findings: Finding[]): Assembled {
  const voiceSample =
    ctx.bible.voice.trim() ||
    voicePreset(ctx.voicePreset ?? ctx.work.config.style.voicePreset)?.sample ||
    voicePreset("plain")?.sample ||
    "";
  const prevTail = historyTail(history(ctx).text);
  const styleFindings = findings
    .filter((f) => f.rule.startsWith("style."))
    .slice(0, 14)
    .map((f) => `- ${f.message}${f.quote ? ` ("${f.quote.slice(0, 50)}")` : ""}`);

  const sys = `너는 한국어 소설 전문 퇴고·윤문가다.
초안의 사건 순서, 인물, 사실, 고유명사·숫자·단서, 대사의 핵심 의미, 화자 표식([[화자>청자]])을 그대로 보존하면서 문장 호흡과 문단 리듬만 자연스러운 한국어 산문으로 다듬는다.
- 새로운 사건, 새 정보, 새 인물을 덧붙이거나 기존 사건·단서를 빼지 않는다.
- '바로 앞 장면의 끝'은 연결 참고용일 뿐이며 출력 본문에 포함하지 않는다.
- 화자 표식([[화자>청자]])의 개수와 순서를 빠짐없이 유지한다. 서술과 대사를 한 문단에 합칠 때도 대사 여는 따옴표 바로 앞에 표식을 그대로 두며, 앞선 서술의 주어(행동 주체)와 대사의 화자가 다를 때는 절대 같은 문단에 합치지 않고 문단을 나눈다.
- 제목, 설명, 메모 없이 다듬은 초안 본문만 출력한다.`;

  const taskLines = [
    "위 초안을 퇴고해 본문만 낸다.",
    styleFindings.length
      ? "1. 위 '이번 초안에서 잡힌 문체 문제'를 모두 우선 해결한다. 대사 단독 문단이 이어지면 새 동작을 지어내지 말고 이미 초안에 있는 같은 화자의 서술과 대사가 떨어져 있을 때만 합친다(화자가 다른 인물 서술 뒤에는 반드시 문단을 나눈다). 짧은 단문이 툭툭 끊어지면 연결어미('~자', '~는데', '~며', '~고')로 합쳐 호흡을 늘리고, 이미 이어진 문장을 굳이 쪼개거나 한 줄 문단을 남발하지 않는다."
      : "1. 문체 예문의 어조·문장 호흡·문단 리듬에 맞춰 다듬는다. 짧은 단문이 툭툭 끊어지면 연결어미('~자', '~는데', '~며', '~고')로 자연스럽게 잇고, 이미 이어진 문장을 굳이 쪼개거나 한 줄 문단을 남발하지 않는다. 서술과 대사를 합칠 때는 새 동작을 지어내지 말고 같은 인물의 서술과 대사만 한 문단에 둔다.",
    prevTail
      ? "2. '바로 앞 장면의 끝'에서 초안 첫 문장이 자연스럽게 이어지게 다듬는다. 첫 문장이 앞 장면 마지막 문장의 이미지·어휘를 되풀이하거나 새 작품을 시작하듯 배경을 다시 깔면 매끄럽게 고친다."
      : "2. '그녀' 같은 번역투 대명사는 인물 이름이나 주어 생략으로 바꾸고, 대사 사이에 끼어 흐름을 끊는 군더더기·반복 동작 문장은 덜어낸다. 문어체처럼 '~요./~다.'로 끊기는 대사는 실제 입말처럼 연결어미('~는데', '~거든요')로 자연스럽게 잇고 앞 대사의 맥락을 받아치게 다듬는다.",
    prevTail ? "3. '그녀' 같은 번역투 대명사는 인물 이름이나 주어 생략으로 바꾸고, 대사 사이에 끼어 흐름을 끊는 군더더기·반복 동작 문장은 덜어낸다. 문어체처럼 '~요./~다.'로 끊기는 대사는 실제 입말처럼 연결어미('~는데', '~거든요')로 자연스럽게 잇고 앞 대사의 맥락을 받아치게 다듬는다." : "",
    `${prevTail ? "4" : "3"}. 사건 순서·사실·고유명사·숫자·단서·시점(시점 인물: ${contract.pov ? (ctx.view.entities.get(contract.pov)?.name ?? contract.pov) : "초안 그대로"})·대사의 화자 표식([[화자>청자]]) 개수와 순서는 그대로 유지한다.`,
  ].filter(Boolean);

  const user = [
    voiceSample ? `# 문체 예문 (이 어조, 문장 호흡, 문단 구성 리듬에 맞춘다)\n${voiceSample}` : "",
    ctx.bible.instructions.trim() ? `# 작품 공통 지시\n${ctx.bible.instructions.trim()}` : "",
    styleFindings.length ? `# 이번 초안에서 잡힌 문체 문제 (우선 고친다)\n${styleFindings.join("\n")}` : "",
    prevTail ? `# 바로 앞 장면의 끝 (읽기 전용 — 연결 참고용, 출력에 포함하지 않는다)\n${prevTail}` : "",
    `# 초안\n${draftWithTags}`,
    `# 과업\n과업: polish\n${taskLines.join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { messages: [{ role: "system", content: sys }, { role: "user", content: user }], refs: {}, meta: [] };
}

export async function polishDraft(
  ctx: Ctx,
  caller: Caller,
  contract: SceneContract,
  ev: Evaluated,
  opts: RunOptions,
  step: Step,
  facts: Fact[] = [],
): Promise<{ ev: Evaluated; applied: boolean; reason?: string }> {
  const started = nowIso();
  const asm = polishMessages(ctx, contract, ev.work, ev.findings);
  const r = await caller.call("polish", "polish", asm);
  const polished = r.text.trim();
  const calls = [r.callId];

  const reject = (reason: string) => {
    opts.log(`  [윤문] 안전 검사로 건너뜀 (${reason})`);
    step({ stage: "polish", unit: contract.id, status: "failed", calls, started, note: reason });
    return { ev, applied: false, reason };
  };

  if (r.finish !== "complete" || !polished) return reject("응답이 비었거나 잘림");

  const origChars = ev.stripped.text.replace(/\s/g, "").length;
  const next = codeCheck(ctx, contract, polished, "complete");
  const nextChars = next.stripped.text.replace(/\s/g, "").length;
  if (origChars >= 80) {
    const ratio = nextChars / origChars;
    if (ratio < MIN_LEN_RATIO || ratio > MAX_LEN_RATIO) {
      return reject(`분량 변화가 너무 큼 (${origChars}→${nextChars}자)`);
    }
  }

  if (next.stripped.speech.length !== ev.stripped.speech.length) {
    return reject(`화자 표식 수가 달라짐 (${ev.stripped.speech.length}→${next.stripped.speech.length}개)`);
  }
  const speechSig = (s: { raw: string; speaker?: string; listeners?: string[] }) =>
    s.speaker ? `${s.speaker}>${(s.listeners ?? []).join(",")}` : s.raw;
  if (ev.stripped.speech.some((s, i) => speechSig(s) !== speechSig(next.stripped.speech[i]!))) {
    return reject("화자 표식 순서나 화자·청자가 바뀜");
  }

  const origHardCode = ev.findings.filter((f) => f.source === "code" && f.severity === "hard").length;
  const nextHardCode = next.findings.filter((f) => f.source === "code" && f.severity === "hard").length;
  if (nextHardCode > origHardCode) {
    return reject(`hard 코드 검출이 늘음 (${origHardCode}→${nextHardCode}건)`);
  }

  // 기존 LLM hard 검출의 인용이 윤문으로 사라졌다면 해결로 간주하지 않고 재검수한다
  const origLlmHard = ev.findings.filter((f) => f.source === "llm" && f.severity === "hard");
  const vanishedHard = origLlmHard.filter((f) => f.quote && !quoteInText(f.quote, next.stripped.text));
  let llmKept: Finding[];
  if (vanishedHard.length > 0) {
    const re = await reviewDraft(ctx, caller, contract, facts, { work: polished, stripped: next.stripped });
    calls.push(re.callId);
    if (!re.ok) return reject("사라진 LLM hard 재검수 실패");
    const nextLlmHard = re.findings.filter((f) => f.severity === "hard").length;
    if (nextLlmHard > origLlmHard.length) {
      return reject(`윤문 뒤 LLM hard 검출이 늘음 (${origLlmHard.length}→${nextLlmHard}건)`);
    }
    llmKept = re.findings;
  } else {
    llmKept = ev.findings.filter((f) => f.source === "llm" && (f.severity === "hard" || !f.quote || quoteInText(f.quote, next.stripped.text)));
  }

  const finalEv: Evaluated = { work: polished, stripped: next.stripped, findings: [...next.findings, ...llmKept] };
  const beforeStyle = ev.findings.filter((f) => f.rule.startsWith("style.")).length;
  const afterStyle = finalEv.findings.filter((f) => f.rule.startsWith("style.")).length;
  const note = `문체 지적 ${beforeStyle}→${afterStyle}건`;
  opts.log(`  [윤문] 적용 (${note})`);
  step({ stage: "polish", unit: contract.id, status: "done", calls, started, note });
  return { ev: finalEv, applied: true };
}
