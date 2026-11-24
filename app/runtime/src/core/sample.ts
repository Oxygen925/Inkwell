// 예제 작품 만들기. 등대 이야기 (실험 1 코퍼스 N1을 첫 장면으로 쓴다).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONFIG_DEFAULTS } from "./store.ts";
import type { Node, WorkConfig } from "./types.ts";
import { appendJsonl, nowIso, writeJsonAtomic, writeTextAtomic } from "./util.ts";

export function defaultConfig(title: string): WorkConfig {
  const m = { backend: "siwc" as const, model: "gpt-6-luna", effort: "high" as const };
  return {
    mode: "novel",
    title,
    models: { plan: m, write: m, review: m, extract: m, summarize: m },
    length: { target: 1500, max: 2500 },
    limits: { continueMax: 2, repairCalls: 4, replanMax: 2, maxCalls: 30, hardStreak: 2 },
    statusAttrs: ["현재 위치", "위치", "소지품", "복장", "부상", "건강", "기분", "현재 목표"],
    style: { enabled: true, window: 3, offAfter: 3, threshold: 3, maxGuides: 5 },
    rules: {},
    ...CONFIG_DEFAULTS,
  };
}

const ENTITIES: Record<string, string> = {
  "seoyun.md": `---
id: ent_seoyun
name: 한서윤
kind: person
aliases: [서윤]
major: true
---
스물여섯 살. 서울에서 일하다 아버지가 실종된 뒤 갈매기섬으로 돌아왔다. 겁이 많지만 한번 정하면 물러서지 않는다.

## 특성
- 나이: 26세
- 성격: 조용하지만 고집이 세다
- 가족: 아버지 한정호, 오빠 한서준

## 상태
- 현재 위치: 갈매기섬 등대 기록실
- 부상: 오른손 손바닥이 못에 긁혔다
- 소지품: 아버지의 근무 일지

## 호칭
- 강도현에게: 도현 씨, 존댓말
- 백순자에게: 이모, 존댓말

## 예시 대사
- "괜찮아요. 제가 알아서 할게요."
- "아버지는 술을 입에 대지 않는 사람이었어요."
`,
  "dohyun.md": `---
id: ent_dohyun
name: 강도현
kind: person
aliases: [도현]
major: true
---
해양경찰 경사. 서윤의 오빠 서준의 고등학교 동창이다. 말수가 적고 일을 혼자 떠안는 편이다.

## 특성
- 직업: 해양경찰 경사
- 성격: 말수가 적고 신중하다

## 호칭
- 한서윤에게: 서윤아, 반말
- 백순자에게: 순자 이모, 존댓말
`,
  "jeongho.md": `---
id: ent_jeongho
name: 한정호
kind: person
aliases: [정호]
---
갈매기섬의 마지막 등대지기. 이 년 전 십일월에 실종되었다.

## 사건
- 실종: 이 년 전 11월 저녁 순찰을 나간 뒤 돌아오지 않았다

## 비밀 (아는 사람: 한정호)
- 목격: 11월 3일 밤 7번 부표 근처에서 밀수선의 불빛 신호를 보았다
`,
  "lighthouse.md": `---
id: ent_lighthouse
name: 갈매기섬 등대
kind: place
aliases: [등대]
---
섬 남쪽 언덕 위의 무인화 직전 등대. 이층에 기록실이 있다.

## 특성
- 구조: 이층 기록실과 꼭대기의 회전등
`,
  "sunja.md": `---
id: ent_sunja
name: 백순자
kind: person
aliases: [순자 이모]
---
포구 선술집 물새집의 주인. 섬 소문을 가장 먼저 듣는다.

## 특성
- 직업: 선술집 물새집 주인

## 호칭
- 한서윤에게: 서윤아, 반말
`,
};

const RULES = `# 세계 규칙
- 갈매기섬과 육지를 오가는 배는 하루 두 번, 오전 일곱 시와 오후 세 시에만 뜬다.
- 섬에는 휴대전화가 잘 터지지 않는다. 등대와 포구에서만 겨우 신호가 잡힌다.
- 초자연적인 일은 일어나지 않는다.
`;

const VOICE = `밤 열한 시가 넘자 등대의 회전등이 세 번째 바퀴를 돌았다. 서윤은 기록실 바닥에 앉아, 아버지가 마지막까지 앉아 있었을 의자를 한참 바라보았다. 등받이에는 아버지가 즐겨 입던 낡은 점퍼가 그대로 걸려 있었다.

손을 뻗었다가 거두었다. 그 옷을 만지면 아버지가 정말로 돌아오지 않는다는 걸 인정하는 것만 같았다. 서윤은 대신 창문을 열었다. 찬 바닷바람이 밀려들어 책상 위 종이들을 흔들었고, 그제야 막혀 있던 숨이 조금 풀렸다.

포구 쪽에서 배 엔진 소리가 들렸다가 멀어졌다. 이 시간에 섬을 나가는 배는 없을 텐데. 서윤은 창틀을 붙든 채 소리가 사라진 어둠 쪽을 오래 내다보았다.

## 문체 지침
- 감정에 이름을 붙이기보다 행동과 생각으로 드러낸다. 다만 인물이 왜 그렇게 하는지는 독자가 따라올 수 있게 한두 문장으로 풀어 준다.
- 세부는 장면에 뜻이 있는 것만 고른다. 손동작이나 사물의 생김새를 한 단계씩 늘어놓지 않는다.
- 위 예문은 문체를 보이려는 것이다. 예문의 사건이나 문장을 본문에 가져다 쓰지 않는다.
`;

const INSTRUCTIONS = `- 3인칭 제한 시점으로 쓴다. 시점 인물이 모르는 것은 서술하지 않는다.
- 과거형 평서문으로 쓴다.
`;

const BANNED = `# 금지 표현
- 심장이 쿵쾅거렸다 => 가슴이 뛰었다
- 알 수 없는 감정
- /눈동자가 (흔들|떨)렸다/
`;

const OUTLINE = `# 1장 7번 부표
- 서윤이 아버지의 일지에서 "7번 부표"를 발견한다. (완료)
- 도현이 해경 부표 관리 기록부에서 7번 부표의 위치를 찾는다.
- 서윤과 도현이 부표를 확인하러 간다. 부표에서 아버지의 흔적을 찾는다.
- 백순자가 무언가를 숨기고 있다는 낌새가 보인다.
`;

export function initWork(dir: string, opts: { sample: boolean; title?: string }): string {
  const root = resolve(dir);
  if (existsSync(root) && readdirSync(root).length) throw new Error(`${root}가 비어 있지 않습니다`);
  writeJsonAtomic(join(root, "work.json"), defaultConfig(opts.title ?? (opts.sample ? "갈매기섬 등대" : "새 작품")));
  if (!opts.sample) {
    writeTextAtomic(join(root, "bible", "rules.md"), "# 세계 규칙\n");
    writeTextAtomic(join(root, "bible", "voice.md"), "");
    writeTextAtomic(join(root, "bible", "instructions.md"), "");
    writeTextAtomic(join(root, "bible", "banned.md"), "# 금지 표현\n");
    writeTextAtomic(join(root, "plan", "outline.md"), "");
    return root;
  }
  for (const [f, text] of Object.entries(ENTITIES)) writeTextAtomic(join(root, "bible", "entities", f), text);
  writeTextAtomic(join(root, "bible", "rules.md"), RULES);
  writeTextAtomic(join(root, "bible", "voice.md"), VOICE);
  writeTextAtomic(join(root, "bible", "instructions.md"), INSTRUCTIONS);
  writeTextAtomic(join(root, "bible", "banned.md"), BANNED);
  writeTextAtomic(join(root, "plan", "outline.md"), OUTLINE);
  // 첫 장면: 작가가 쓴 글 (실험 1 코퍼스 N1)
  const corpus = resolve(import.meta.dir, "sample-first.md");
  const body = readFileSync(corpus, "utf8").replace(/\r\n/g, "\n").trim();
  const node: Node = { id: "n_first", by: "author", body, via: "app", chapter: "ch1", created: nowIso() };
  appendJsonl(join(root, "tree", "nodes.jsonl"), node);
  appendJsonl(join(root, "tree", "head.jsonl"), { node: node.id, at: nowIso(), why: "append" });
  return root;
}
