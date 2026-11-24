// 본문 생성용 교정 규칙 묶음. 집필 지시에 붙는 기본 원칙, 코드 검사의 규칙 표, 검수가 낼 수 있는 규칙, 교정 지침과 문체 판정의 문구.
// 규칙을 돌리는 코드는 engine.ts에 있다. 초안과 플롯 글에 쓰는 묶음은 rules-plot.ts다.

import { resolve } from "node:path";

/** 하네스 기본 금지 표현 목록. 작품의 금지 표현(bible)과 합쳐서 본다 */
export const DEFAULT_BANNED_FILE = resolve(import.meta.dir, "default-banned.txt");

// ────────────────────────────────────────── 집필 지시

/**
 * 하네스 기본 집필 지시 (2026-11-16 실사용 조정, 사용자 결정). 작품과 상관없이 모든 집필 과업에 붙는다.
 * 작품마다 다른 것은 bible/instructions.md에 둔다. 작가 지시가 이것과 다르면 작가 지시가 앞선다
 */
export const WRITING_RULES = `# 기본 집필 원칙 (작가 지시와 다르면 작가 지시를 따른다)
문장과 낱말
- 긴 문장과 짧은 문장을 섞는다. 짧은 문장은 힘을 줄 곳에만 쓰고, 서너 개를 연달아 늘어놓지 않는다.
- 같은 짜임의 문장(예: '달라진 건 ~였다')을 가까이에서 되풀이하지 않는다.
- 그 장르의 독자에게 익숙한 보통 말을 쓴다. 어려운 한자어나 전문 용어는 인물이 그 말을 쓸 사람이 아니면 쉬운 말로 바꾼다. 다만 흔히 쓰는 한자어와 외래어를 고유어로 바꾸거나, 고유어를 이어 붙인 낯선 말을 지어내지 않는다.
- 숫자는 아라비아 숫자로 쓴다. 시각(6시), 날짜(11월 3일), 나이(26살), 기간(2년), 거리와 수량(300미터, 150명)이 해당한다. '한두 번', '두 사람', '하나'처럼 굳어진 말과 '첫 번째' 같은 서수만 한글로 쓴다.
반복과 설정
- 인물의 버릇이나 같은 반응은 한 장면에 한두 번만 쓴다. 같은 질문과 같은 회피를 되풀이해 강조하지 않는다. 강조가 필요하면 반복 대신 한 번의 변화(말투가 바뀌거나, 태도가 무너지거나, 새 정보가 나오는 순간)로 보여 준다.
- 세계 규칙과 사실 목록의 문장을 본문에 설명으로 옮기지 않는다. 설정은 사건과 행동, 대사 속에서 드러낸다.
- 인물의 예시 대사와 행동 예시는 말투와 성격의 기준일 뿐이다. 그 문장을 본문에 그대로 쓰지 않는다.
강조와 설명
- 힘주는 문장은 한 장면에 한두 곳만 쓴다. 한 줄 문단으로 의미를 세우기, 같은 단서나 숫자를 되풀이해 짚기, '~가 아니라 ~였다' 같은 대비가 여기에 든다.
- 인물의 말과 행동, 단서의 뜻을 화자가 풀어 해석하지 않는다. 독자가 알아챌 수 있는 것은 보여 주기만 하고 짐작은 독자에게 맡긴다.
- 한 장면에서 모든 것을 알려 주려 하지 않는다. 장면에 필요한 정보만 드러내고 나머지는 남겨 둔다.
- 앞에서 이미 보여 준 배경(날씨, 장소의 모습 등)을 장면마다 다시 묘사하지 않는다. 달라졌을 때만 쓴다.
문단 구성
- 문단 길이를 섞는다. 한 문장짜리 문단, 대여섯 문장 이상 이어지는 긴 문단, 그 사이를 장면에 맞게 둔다.
- 대사를 늘 따로 한 문단에 두지 않는다. 인물의 행동이나 관찰과 대사를 한 문단에 함께 쓰기도 한다. 이때도 대사 앞에 화자 표식을 붙인다.
- 대사마다 반응 문단을 붙이지 않는다. 대사가 서술 없이 몇 번 바로 오가기도 한다.
- 문단의 끝을 늘 관찰이나 여운 문장으로 맺지 않는다.`;

// ────────────────────────────────────────── 코드 검사의 규칙 표 (7부 3절)

/** 출발 등급 (7부 3절) */
export const DEFAULT_SEVERITY: Record<string, "hard" | "soft" | "off"> = {
  "style.banned.author": "hard",
  "style.banned.default": "soft",
  "style.passive": "hard",
  "style.passive.loose": "soft",
  "style.translationese": "soft",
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
  "style.translationese", "style.pronoun", "style.repeat", "style.paragraph",
]);

/** 문단 구성 기준값 (2026-11-16 사용자 승인) */
export const PARAGRAPH_DIALOGUE_MIN = 6; // 대사가 든 문단이 이만큼은 있어야 본다
export const PARAGRAPH_DIALOGUE_LONE = 0.85; // 그중 대사만 있는 문단의 비율
export const PARAGRAPH_NARRATION_MIN = 8; // 서술 문단이 이만큼은 있어야 본다
export const PARAGRAPH_NARRATION_MID = 0.8; // 그중 2~4문장 문단의 비율

// 이중 피동 (실험 2의 R2를 확정 패턴과 느슨한 패턴으로 나눔)
export const PASSIVE_RE = /(?:되어|잊혀|보여|쓰여|놓여|불려|열려|닫혀|짜여|나뉘어|갈려|읽혀|믿겨|씌어)(?:지|져|졌|진|질)|돼(?:져|졌|진|질)/g;
export const PASSIVE_FIX: Record<string, string> = {
  되어진: "된", 되어졌: "되었", 잊혀진: "잊힌", 잊혀졌: "잊혔", 보여진: "보인", 보여졌: "보였",
  쓰여진: "쓰인", 쓰여졌: "쓰였", 놓여진: "놓인", 놓여졌: "놓였", 불려진: "불린", 불려졌: "불렸",
  열려진: "열린", 열려졌: "열렸", 닫혀진: "닫힌", 닫혀졌: "닫혔", 읽혀진: "읽힌", 읽혀졌: "읽혔",
};

export const TRANSLATIONESE: [string, RegExp][] = [
  ["~에 대해", /[가-힣]+에\s?대(?:해|하여|한)/g],
  ["~을 가지다", /(?:생각|감정|의문|관심|의견|기억|느낌|믿음|확신|두려움|희망|호기심|의심|자신감)[을를]\s?(?:가지|갖)/g],
  ["~로부터", /[가-힣]+(?:으로|로)부터/g],
  ["그녀", /그녀(?:[는가를의에도와]|에게|들)?/g],
  ["~에 의해", /[가-힣]+에\s?의(?:해|하여|한)/g],
  ["~지 않을 수 없었다", /지\s?않을\s?수\s?없었/g],
];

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
  "style.translationese/~에 대해": "'~에 대해'는 목적어나 서술어로 풀어 쓴다.",
  "style.translationese/그녀": "'그녀' 대신 이름을 쓰거나 주어를 생략한다.",
  "style.translationese/~로부터": "'~로부터'는 '~에게서', '~에서'로 쓴다.",
  "style.translationese/~에 의해": "'~에 의해' 피동문을 능동문으로 바꿔 쓴다.",
  "style.translationese/~을 가지다": "'관심을 가지다' 같은 표현 대신 동사로 쓴다.",
  "style.translationese/~지 않을 수 없었다": "'~지 않을 수 없었다' 이중 부정을 쓰지 않는다.",
  "style.pronoun/대명사 밀도": "'그', '그녀' 대신 이름을 쓰거나 주어를 생략한다.",
  "style.passive/이중 피동": "'되어지다', '보여지다' 같은 이중 피동을 쓰지 않는다.",
  "style.passive.loose/-지게 되다": "'-지게 되다'를 줄이고 능동으로 쓴다.",
  "style.repeat/최근 본문 반복": "앞 장면에서 쓴 문장을 되풀이하지 않는다.",
  "style.paragraph/대사 단독 문단": "대사를 늘 따로 한 문단에 두지 않는다. 행동이나 관찰과 대사를 한 문단에 함께 쓰는 곳을 늘린다.",
  "style.tell/강조": "이미 보여 준 단서나 숫자를 다시 세워 힘주지 않는다. 힘주는 문장은 한 장면에 한두 곳만 둔다.",
  "style.tell/정보": "장면에 필요한 정보만 드러낸다. 같은 배경 묘사를 되풀이하지 않는다.",
  "style.tell/설명": "인물의 말과 행동, 단서의 뜻을 화자가 풀어 해석하지 않는다. 짐작은 독자에게 맡긴다.",
  "style.paragraph/서술 문단 길이 고름": "서술 문단을 2~4문장으로 고르게 맞추지 않는다. 한 문장 문단과 긴 문단을 섞는다.",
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
