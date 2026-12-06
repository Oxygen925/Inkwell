// 본문 생성용 교정 규칙 묶음. 집필 지시에 붙는 기본 원칙, 코드 검사의 규칙 표, 검수가 낼 수 있는 규칙, 교정 지침과 문체 판정의 문구.
// 규칙을 돌리는 코드는 engine.ts에 있다. 초안과 플롯 글에 쓰는 묶음은 rules-plot.ts다.

import { resolve } from "node:path";

/** 하네스 기본 금지 표현 목록. 작품의 금지 표현(bible)과 합쳐서 본다 */
export const DEFAULT_BANNED_FILE = resolve(import.meta.dir, "default-banned.txt");

// ────────────────────────────────────────── 집필 지시

/**
 * 하네스 기본 집필 원칙 (긍정형 7원칙, 우선순위: 작가 지시 > 문체 예문 > 기본 원칙).
 * 작품과 상관없이 모든 집필 과업에 붙는다. 낱말·클리셰 금지는 코드 검사·치환·윤문 단계가 맡는다.
 */
export const WRITING_RULES = `# 기본 집필 원칙 (우선순위: 작가 지시 > 문체 예문 > 기본 원칙)
- 문체 기준: 문체 예문의 어조, 문장 호흡, 서술 거리를 따른다.
- 문장과 호흡: 긴 문장과 짧은 문장을 섞고, 이어지는 동작과 인과는 연결어미('~자', '~는데', '~며')로 자연스럽게 잇는다. 숫자는 아라비아 숫자로 적되 굳어진 말('한두 번', '두 사람')과 서수만 한글로 쓴다.
- 행동으로 드러내기: 설정과 감정은 해설 대신 인물의 선택, 행동, 대사의 어긋남, 맥락이 읽히는 속생각으로 보여 준다. 다만 대사마다 동작 지문을 억지로 붙이지 않고 감정·국면이 바뀔 때만 넣으며, 같은 동작·소품은 한 장면에서 되풀이하지 않는다.
- 대화 이어받기: 대화는 상대가 방금 꺼낸 말·전제·어조를 받아쳐서 이어 간다(되묻기, 반박, 말 끊기, 일부러 빗겨가기). 각자 자기 할 말만 한 줄씩 던지고 서술로 끊지 않으며, 갈등·설득 구간에서는 군더더기 동작 없이 대사 3~5마디를 연달아 주고받는다.
- 물리적 연속성: 인물의 위치·동선, 소지품 상태, 시간 순서를 장면 안에서 일관되게 지킨다.
- 완급과 문단 리듬: 탐색·이동은 간결하게 넘기고 갈등이나 변화가 드러나는 핵심 순간에 호흡을 늦춘다. 문단 길이를 다양하게 섞고, 필요할 때 행동·관찰과 대사를 한 문단에 자연스럽게 합친다.
- 새 정보 중심: 배경·인물 정보는 장면에 필요하거나 달라진 것을 중심으로 드러내고, 장면의 정점은 한두 곳에 집중한다.
- 자연스러운 한국어: 장르 독자에게 익숙한 보통 말과 능동적 서술을 쓴다. 대사는 매 문장을 '~요./~다.'로 딱딱하게 끊지 말고 실제 입말처럼 연결어미('~는데', '~거든요', '~잖아요')와 생략으로 자연스럽게 잇는다.`;

// ────────────────────────────────────────── 코드 검사의 규칙 표 (7부 3절)

/** 출발 등급 (7부 3절) */
export const DEFAULT_SEVERITY: Record<string, "hard" | "soft" | "off"> = {
  "style.banned.author": "hard",
  "style.banned.default": "soft",
  "style.passive": "hard",
  "style.passive.loose": "soft",
  "style.translationese": "soft",
  "style.contrast": "soft",
  "style.explanatory": "soft",
  "style.simile": "soft",
  "style.modifier": "soft",
  "style.rhythm": "soft",
  "style.action": "soft",
  "style.pronoun": "soft",
  "style.repeat": "soft",
  "style.ending": "soft",
  "style.paragraph": "soft",
  "voice.register": "soft",
  "cast.outside": "soft",
  "form.script": "hard",
  "form.latin": "soft",
  "form.meta": "hard",
  "form.refusal": "hard",
  "form.tag-leak": "hard",
  "form.truncated": "hard",
  "form.tag-missing": "soft",
  "form.length": "soft",
};

/** 문체 교정의 입력으로 세는 규칙 (7부 3.2절. style.ending은 사용자 결정으로 뺀다) */
export const STYLE_NOTE_RULES = new Set([
  "style.banned.author", "style.banned.default", "style.passive", "style.passive.loose",
  "style.translationese", "style.contrast", "style.explanatory", "style.simile", "style.modifier", "style.rhythm", "style.action",
  "style.pronoun", "style.repeat", "style.paragraph",
]);

/** 문단 구성 기준값 (2026-11-16 사용자 승인) */
export const PARAGRAPH_DIALOGUE_MIN = 6; // 대사가 든 문단이 이만큼은 있어야 본다
export const PARAGRAPH_DIALOGUE_LONE = 0.85; // 그중 대사만 있는 문단의 비율
export const PARAGRAPH_NARRATION_MIN = 8; // 서술 문단이 이만큼은 있어야 본다
export const PARAGRAPH_NARRATION_MID = 0.8; // 그중 2~4문장 문단의 비율

/** 문장 길이 분산(Burstiness) 및 직유 밀도 기준값 */
export const BURSTINESS_MIN_SENTS = 10; // 서술 문장이 이만큼은 있어야 길이 분산을 잰다
export const BURSTINESS_LOW_CV = 0.3; // 표준편차 / 평균이 이보다 낮으면 문장 길이가 지나치게 평탄하다
export const SIMILE_MIN_WORDS = 60; // 직유 밀도를 재기 위한 최소 서술 어절 수
export const SIMILE_MIN_HITS = 3; // 직유 과다로 잡기 위한 최소 출현 횟수
export const SIMILE_PER_100_WORDS = 2.2; // 100어절당 직유 출현 상한
export const LONG_MODIFIER_CHARS = 90; // 과도한 장문·쉼표 판정 최소 문장 길이
export const LONG_MODIFIER_COMMAS = 4; // 과도한 장문·쉼표 판정 최소 쉼표 개수
export const BODY_ACTION_MIN_WORDS = 80; // 신체 동작 과밀 판정 최소 서술 어절 수
export const BODY_ACTION_MIN_HITS = 8; // 신체 동작 과밀 최소 출현 횟수
export const BODY_ACTION_PER_100_WORDS = 7.5; // 100어절당 신체 동작 어휘 상한
export const IN_SCENE_REPEAT_MIN = 3; // 한 장면 서술 안에서 같은 2어절 동작·소품 구가 이 횟수 이상 반복되면 지적

// 이중 피동 (실험 2의 R2를 확정 패턴과 느슨한 패턴으로 나눔)
export const PASSIVE_RE = /(?:되어|잊혀|보여|쓰여|놓여|불려|열려|닫혀|짜여|나뉘어|갈려|읽혀|믿겨|씌어)(?:지|져|졌|진|질)|돼(?:져|졌|진|질)/g;
export const PASSIVE_FIX: Record<string, string> = {
  되어진: "된", 되어졌: "되었", 되어져: "돼", 되어지: "되", 되어질: "될",
  돼진: "된", 돼졌: "됐", 돼져: "돼", 돼질: "될",
  잊혀진: "잊힌", 잊혀졌: "잊혔", 잊혀져: "잊혀", 잊혀지: "잊히", 잊혀질: "잊힐",
  보여진: "보인", 보여졌: "보였", 보여져: "보여", 보여지: "보이", 보여질: "보일",
  쓰여진: "쓰인", 쓰여졌: "쓰였", 쓰여져: "쓰여", 쓰여지: "쓰이", 쓰여질: "쓰일",
  놓여진: "놓인", 놓여졌: "놓였", 놓여져: "놓여", 놓여지: "놓이", 놓여질: "놓일",
  불려진: "불린", 불려졌: "불렸", 불려져: "불려", 불려지: "불리", 불려질: "불릴",
  열려진: "열린", 열려졌: "열렸", 열려져: "열려", 열려지: "열리", 열려질: "열릴",
  닫혀진: "닫힌", 닫혀졌: "닫혔", 닫혀져: "닫혀", 닫혀지: "닫히", 닫혀질: "닫힐",
  읽혀진: "읽힌", 읽혀졌: "읽혔", 읽혀져: "읽혀", 읽혀지: "읽히", 읽혀질: "읽힐",
  믿겨진: "믿긴", 믿겨졌: "믿겼", 믿겨져: "믿겨", 믿겨지: "믿기", 믿겨질: "믿길",
  나뉘어진: "나뉜", 나뉘어졌: "나뉘었", 나뉘어져: "나뉘어",
  갈려진: "갈린", 갈려졌: "갈렸", 갈려져: "갈려",
  짜여진: "짜인", 짜여졌: "짜였", 짜여져: "짜여",
};

export const TRANSLATIONESE: [string, RegExp][] = [
  ["~에 대해", /[가-힣]+에\s?대(?:해|하여)/g],
  ["~을 가지다", /(?:생각|감정|의문|관심|의견|기억|느낌|믿음|확신|두려움|희망|호기심|의심|자신감)[을를]\s?(?:가지|갖)/g],
  ["~로부터", /[가-힣]+(?:으로|로)부터/g],
  ["그녀", /그녀(?:[는가를의에도와]|에게|들)?/g],
  ["~에 의해", /[가-힣]+에\s?의(?:해|하여|한)/g],
  ["~지 않을 수 없었다", /지\s?않을\s?수\s?없었/g],
  ["~에 있어서", /에\s?있어서/g],
];

/** AI 문체 특유의 대비·요약 구문 (서술에서만 본다) */
export const CONTRAST_PATTERNS: [string, RegExp][] = [
  ["~가 아니라 ~였다", /[가-힣]+(?:이|가)\s?아니라\s[^.!?\n]{1,35}(?:였|이었)다/g],
  ["~가 아닌 ~였다", /[가-힣]+(?:이|가)\s?아닌\s[^.!?\n]{1,30}(?:였|이었)다/g],
  ["~라기보다는", /[가-힣]+(?:이)?라기보다는/g],
  ["문제는/중요한 건 ~였다", /(?:문제는|중요한\s?건|달라진\s?건|분명한\s?건)\s[^.!?\n]{1,35}(?:였|이었)다/g],
];

/** 설명형·요약형 종결 어미 (서술에서만 본다) */
export const EXPLANATORY_PATTERNS: [string, RegExp][] = [
  ["~인 셈이었다", /(?:인|한|된|던|는|은|을)\s?셈이었/g],
  ["~한 것이었다", /(?:한|된|던|는|은)\s?것이었/g],
  ["~일 뿐이었다", /(?:일|것일)\s?뿐이었/g],
  ["~에 불과했다", /에\s?불과했/g],
];

/** 장면 끝의 억지 여운·예고형 결말 (마지막 서술 문장에서만 본다) */
export const CLICHE_ENDING_RE = /(?:시작에\s?불과했|시작이었다|서막이었다|전조였다|예감했|알지\s?못했|모르고\s?있었|기다리고\s?있었|바뀌려\s?하고\s?있었|달라질\s?것이었)다[.!?…]*$/;

/** 과도한 직유 표지 (서술에서만 밀도를 잰다) */
export const SIMILE_RE = /(?:마치\s|(?<=[가-힣])처럼(?![가-힣])|(?<=[가-힣])(?:인|한|는|은|을)\s?(?:듯한|듯이|듯했다|듯싶|양(?![가-힣])))/g;

/** 잦은 신체 동작·몸짓 어휘 (서술에서만 밀도를 잰다) */
export const BODY_ACTION_RE = /(?<![가-힣])(?:손(?:을|이|에|으로|가락|끝|바닥|등|목)?|고개(?:를|가)?|시선(?:을|이)?|눈(?:을|빛|길|꺼풀)|입술(?:을|이)?|어깨(?:를|가)?|턱(?:을|이)?|미간(?:을|이)?|숨(?:을|이)?|무릎(?:을|이)?|몸(?:을|이)?)(?![가-힣])/g;

export const META: [string, RegExp][] = [
  ["생각 태그", /<(think|thinking|thought|reasoning)>[\s\S]*?<\/\1>|<\/?(?:think|thinking|thought|reasoning)>/gi],
  ["메타 머리말", /(?:^|\n)\s*(?:Thoughts?|Reasoning|Analysis|Note|Response)\s*:/gi],
  ["OOC", /[(\[]\s*OOC/gi],
  ["역할 접두", /(?:^|\n)\s*(?:assistant|user|system)\s*:/gi],
  ["AI 자기 언급", /(?:AI로서|언어\s?모델|저는\s?AI|As an AI)/gi],
];

export const LATIN_ALLOW = ["OK", "AI", "SNS", "CCTV", "TV", "PC", "CPU", "GPS", "DNA", "ID", "USB"];

export const HONORIFIC_END = /(?:요|니다|니까|세요|십시오|시오|죠)[.!?…~\s]*$/;
export const PLAIN_END = /(?:[다아어야지냐니자라해게걸까군나네래]|구나|거든|잖아|는데|던데)[.!?…~\s]*$/;

/** 시간 도약 표현 (10개 남짓) */
export const TIME_JUMP = /(?:다음 날|이튿날|며칠 뒤|며칠 후|몇 주 뒤|몇 주 후|한 달 뒤|한 달 후|몇 달 뒤|이듬해|일주일 뒤|일주일 후)/;

// ────────────────────────────────────────── LLM 검수가 낼 수 있는 규칙 (7부 7절)

export const REVIEW_RULES = new Set(["fact.contradiction", "world.rule", "contract.mustnot", "voice.register", "voice.address", "voice.drift", "scene.continuity", "style.tell", "scenario.flaw"]);
/** 장면당 시나리오를 다시 쓰는 횟수의 기본값 (작품 설정 limits.replanMax가 없을 때) */
export const REPLAN_MAX_DEFAULT = 2;
/** style.tell의 종류 (2026-11-16 사용자 결정, soft) */
export const TELL_TYPES = new Set(["강조", "정보", "설명"]);

// ────────────────────────────────────────── 교정 지침과 문체 판정의 문구 (7부 9절)

/** 문체 교정 지침 (7부 9.3절). 경로의 검출 집계에서 계산한다 */
export const GUIDE_TEXT: Record<string, string> = {
  "style.translationese/~에 대해": "'~에 대해' 대신 목적어와 구체적 동사로 바로 풀어 쓴다.",
  "style.translationese/그녀": "인칭 대명사 대신 인물 이름을 쓰거나 주어를 생략한다.",
  "style.translationese/~로부터": "'~로부터' 대신 '~에게서', '~에서'로 자연스럽게 쓴다.",
  "style.translationese/~에 의해": "피동 구문 대신 행위자를 주어로 삼는 능동문으로 쓴다.",
  "style.translationese/~을 가지다": "'~을 가지다' 대신 감각·행동을 나타내는 직접 동사로 쓴다.",
  "style.translationese/~지 않을 수 없었다": "이중 부정 대신 인물의 선택이나 반응을 긍정형 동사로 바로 쓴다.",
  "style.translationese/~에 있어서": "'~에 있어서'를 빼고 '~에서', '~에는' 같은 자연스러운 조사로 쓴다.",
  "style.contrast/~가 아니라 ~였다": "대비 구문 대신 실제로 일어난 사실과 상태를 바로 서술한다.",
  "style.contrast/~가 아닌 ~였다": "부정 대비 대신 지금 눈앞에 있는 상태나 감정을 직접 드러낸다.",
  "style.contrast/~라기보다는": "완곡한 대비 대신 인물의 구체적인 행동과 태도로 보여 준다.",
  "style.contrast/문제는/중요한 건 ~였다": "요약형 문장 대신 장면 속 사건과 대사로 핵심을 드러낸다.",
  "style.explanatory/~인 셈이었다": "정리하는 어미 대신 일어난 사실 그 자체로 문장을 맺는다.",
  "style.explanatory/~한 것이었다": "설명형 종결 대신 직접 동사로 깔끔하게 끝맺는다.",
  "style.explanatory/~일 뿐이었다": "단정·요약 어미 대신 구체적인 상태나 행동으로 보여 준다.",
  "style.explanatory/~에 불과했다": "평가형 어미 대신 눈앞의 상황과 감각으로 드러낸다.",
  "style.explanatory/억지 여운 결말": "장면 끝을 예고나 요약으로 닫지 말고, 인물의 마지막 행동·대사·감각에서 담백하게 끊는다.",
  "style.simile/직유 과다": "비유나 '~처럼·~듯한' 직유를 줄이고, 사물과 동작을 있는 그대로 묘사한다.",
  "style.modifier/과도한 장문·쉼표": "쉼표로 길게 이어 붙인 문장을 둘로 나누고, 꾸밈말을 덜어내 주어와 동사가 바로 드러나게 쓴다.",
  "style.rhythm/문장 길이 평탄": "비슷한 길이의 서술 문장이 이어지지 않게, 열 자 안팎의 짧은 문장과 긴 호흡의 문장을 의식적으로 섞는다.",
  "style.pronoun/대명사 밀도": "'그', '그들' 같은 대명사 대신 인물 이름을 쓰거나 주어를 생략한다.",
  "style.passive/이중 피동": "이중 피동 대신 '된', '보인', '잊힌' 같은 간결한 피동·능동형으로 쓴다.",
  "style.passive.loose/-지게 되다": "'-지게 되다' 대신 직접적인 능동 동사로 쓴다.",
  "style.repeat/최근 본문 반복": "앞 장면과 겹치는 문장 대신 지금 장면의 새로운 시선과 표현으로 쓴다.",
  "style.repeat/장면 내 표현 반복": "같은 동작이나 소품 표현을 한 장면에서 되풀이하지 말고, 한 번만 쓰고 나머지는 덜어내거나 다른 행동으로 넘긴다.",
  "style.action/신체 동작 과밀": "손·고개·시선·입술 같은 잔동작 묘사를 줄이고, 말 자체가 핵심인 구간은 동작 지문 없이 대사로 바로 이어 친다.",
  "style.paragraph/대사 단독 문단": "행동이나 관찰과 대사를 한 문단에 자연스럽게 합치는 비중을 늘린다.",
  "style.tell/강조": "이미 보여 준 단서나 숫자는 한 번만 제시하고, 힘주는 문장은 장면의 정점 한두 곳에 집중한다.",
  "style.tell/정보": "지금 장면에 새로 필요하거나 달라진 배경·정보만 골라 드러낸다.",
  "style.tell/설명": "인물의 말과 행동의 뜻을 해설하는 대신, 독자가 맥락 속에서 읽도록 장면만 제시한다.",
  "style.paragraph/서술 문단 길이 고름": "서술 문단을 한 문장짜리 짧은 문단과 대여섯 문장 이상의 긴 문단으로 다양하게 섞는다.",
};

export const JUDGE_TEXT: Record<string, string> = {
  "style.judge.voice": "문체 예문의 어조, 문장 길이, 서술 거리를 따른다.",
  "style.judge.translationese": "번역투 표현을 쓰지 않는다.",
  "style.judge.cliche": "상투적인 표현 대신 구체적인 묘사를 쓴다.",
  "style.judge.rhythm": "문장 길이와 끝맺음을 단조롭게 반복하지 않는다.",
  "style.judge.overwrought": "수식을 줄인다.",
  "style.judge.connective": "접속사를 줄인다.",
  "style.judge.nominal": "명사화와 형식명사를 줄이고 동사로 쓴다.",
};
