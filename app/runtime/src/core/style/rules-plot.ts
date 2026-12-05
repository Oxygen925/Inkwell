// 플롯과 초안 글용 교정 규칙 묶음. 초안의 모든 단계에 붙는 "글쓰기 기본"과, 본문의 기준이 되는 글(인물별 예시)에 붙는 원칙.
// 본문 집필 원칙(rules-prose.ts)에서 필요한 구역만 꺼내 쓴다.

import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_BANNED_FILE, WRITING_RULES } from "./rules-prose.ts";

// ── 하네스 기본 집필 장치를 초안에도 건다 (사용자 지적 2026-11-18: 기초적인 하네스가 적용 안 된 느낌)

/** 기본 금지 표현(정규식)을 사람이 읽는 꼴로 바꾼다. 예: "피식\s?웃" → "피식 웃", "(?:가|나)" → "가/나" */
export function readableBanned(src: string): string[] {
  return src
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) =>
      l
        .replace(/\\s\??/g, " ")
        .replace(/\(\?:([^()]*)\)/g, (_, alt: string) => alt.split("|").join("/"))
        .replace(/[\\^$]/g, "")
        .trim(),
    );
}
const BANNED_LIST = existsSync(DEFAULT_BANNED_FILE) ? readableBanned(readFileSync(DEFAULT_BANNED_FILE, "utf8")) : [];

/** 집필 원칙의 한 구역(소제목 줄부터 다음 소제목 앞까지)을 꺼낸다 */
function rulesSection(title: string): string {
  const lines = WRITING_RULES.split("\n");
  const i = lines.indexOf(title);
  if (i < 0) return "";
  const out: string[] = [];
  for (const l of lines.slice(i + 1)) {
    if (!l.startsWith("- ")) break;
    out.push(l);
  }
  return out.join("\n");
}

/** 본문 집필 원칙에서 화자 표식처럼 집필 과업에만 쓰는 말을 뺀다 */
const PROSE_RULES = WRITING_RULES.replace(/^# 기본 집필 원칙[^\n]*\n/, "").replace(" 이때도 대사 앞에 화자 표식을 붙인다.", "");

/** 초안의 모든 단계에 붙는 구역 (지시의 끝에 둔다) */
export const DRAFT_WRITING_BASICS = `# 글쓰기 기본 (설정의 모든 글. 하네스의 본문 집필 원칙과 같다)
${rulesSection("문장과 낱말")}
- 번역투를 쓰지 않는다: 그녀, ~에 대해, ~로부터, ~에 의해, ~에 있어서, (생각·감정·의문 따위)를 가지다, ~지 않을 수 없었다. 이중 피동(~되어지다, ~지게 되다)도 쓰지 않는다.
- AI 특유의 대비·요약 구문('~가 아니라 ~였다', '~라기보다는', '문제는/중요한 건 ~였다')과 설명형 종결('~인 셈이었다', '~한 것이었다', '~일 뿐이었다', '~에 불과했다')을 쓰지 않는다.
${BANNED_LIST.length ? `- 다음 상투 표현은 어느 글에도 쓰지 않는다: ${BANNED_LIST.join(", ")}` : ""}`;

/** 예시 장면과 대사에 붙는다. 본문 모델이 이 글들을 기준으로 삼으므로 본문과 같은 원칙으로 쓴다 */
export const PROSE_BLOCK = `# 본문 집필 원칙 (예시는 본문의 기준이 된다. 본문과 같은 원칙으로 쓴다)
${PROSE_RULES}`;
