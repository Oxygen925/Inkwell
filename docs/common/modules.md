# 공통: 모듈을 끼우는 구조

> 2026-11-24에 새로 썼다. 주요 기능을 모듈로 나누면서 정한 구조를 적는다.
> 사용자가 정한 것: 끼워 넣는 구조로 나눈다. 문체 교정은 공통에 두고 규칙의 상세만 본문 생성용과 플롯용 두 묶음으로 관리한다. 상태 계산은 장기 기억 모듈에 둔다.
> 그 밖의 세부(아래 7절)는 구현하면서 정했다.

## 1. 원칙

- 코어(`src/core`)는 모듈(`src/modules`)을 import하지 않는다. 코어는 끼울 자리만 정하고, 모듈이 그 자리에 자기 일을 등록한다.
- 무엇을 끼울지는 `src/harness.ts` 한 곳에서 정한다. 엔진, CLI, 테스트는 이 파일을 먼저 불러야 한다.
- 모듈은 코어를 import할 수 있다. 모듈끼리는 import하지 않는다. 다른 모듈의 것이 필요하면 코어의 자리(상태 인터페이스, 블록 표)를 거친다.
- 저장 형식(`works/<id>/` 아래의 파일), HTTP 경로, 실행 방법은 이 구조와 상관없이 그대로다.

## 2. 폴더

```
app/runtime/src/
  harness.ts            조립 뿌리. 끼울 모듈과 순서
  engine.ts server.ts cli.ts dev.ts   앱 층 (작품 관리, HTTP, 초안 작업 실행)
  core/
    kernel/
      module.ts         모듈이 채우는 틀(HarnessModule), 등록(install), 루프와 모듈이 함께 쓰는 형
      state.ts          서사 상태의 모양(StateView)과 조회 인터페이스(StateApi)
      loop.ts           소설 루프의 뼈대. 게이트, 계약 고르기, 집필, 수용
    assemble/
      assemble.ts       블록, 예산 배분, 코어가 만드는 블록, 블록 표와 끼우기(compose)
      recipes.ts        코어가 맡는 과업의 조립: 집필, 검수, 문단 재작성
    style/
      engine.ts         교정 엔진: 코드 검사, LLM 검수, 수리 사다리, 교정 지침, 챕터 문체 판정
      rules-prose.ts    본문 생성용 규칙 묶음 (집필 원칙, 검사 규칙 표, 지침과 판정의 문구)
      rules-plot.ts     플롯과 초안 글용 규칙 묶음 (초안의 "글쓰기 기본", 예시와 문체 예문의 원칙)
      default-banned.txt
    store.ts bible.ts tree.ts speech.ts retention.ts llm.ts mock.ts sample.ts types.ts util.ts
  modules/
    memory/             장기 기억
      index.ts          모듈 정의 (끼우는 것의 목록)
      state.ts          상태 계산 (StateApi의 구현)
      extract.ts        추출과 검토 대기열
      summary.ts        장면 요약, 챕터 요약, 요약 고르기
      facts.ts          상태에서 사실 고르기, 이야기 시점
      reinforce.ts      설정 재주입
      catchup.ts        따라잡기와 수용 뒤 갱신
      blocks.ts         조립에 끼우는 블록
    plot/               플롯 작성
      index.ts          모듈 정의
      plan.ts           기획 (계약 받기와 검증, 기획의 조립)
      outline.ts        아웃라인을 기획에 싣는 모양과 진도 (항목 번호, 끝남, 넘어온 항목), 갱신을 줄에 끼워 넣기
      outline-update.ts 아웃라인 갱신 (챕터를 닫을 때 뒤 장의 항목을 고치고 기록)
      threads.ts        이야기 줄기의 블록과 경고
      draft.ts draft-flow.ts draft-prompts.ts mock-draft.ts   작품 초안 만들기
```

## 3. 모듈이 채우는 틀

`core/kernel/module.ts`의 `HarnessModule`이다. 맡는 일만 채운다.

| 칸 | 뜻 | 지금 채운 모듈 |
|---|---|---|
| `state` | 서사 상태 계산. 한 모듈만 | 장기 기억 |
| `recipes` | 이 모듈이 주인인 과업의 블록 순서 | 플롯 (`plan`) |
| `blocks` | 조립에 끼우는 블록 (과업, 자리, 내주는 함수) | 장기 기억, 플롯 |
| `hooks` | 루프의 단계에 거는 일 | 장기 기억, 플롯 |
| `planner` | 장면 계약을 만드는 기획자. 한 모듈만 | 플롯 |
| `checks` | 코어의 코드 검사 뒤에 더 도는 검사 | 없음 (자리만 있다) |
| `mock` | mock 백엔드의 응답 (자기 과업만) | 플롯 (초안 과업) |

`install(module)`이 등록한다. 같은 모듈을 두 번 끼우면 무시하고, 이름이 같은 다른 모듈이나 두 번째 상태 계산, 두 번째 기획자는 오류다.

## 4. 조립에 블록 끼우기

과업마다 블록 id의 순서를 적은 표가 있다. 표의 주인이 과업의 주인이다.

- 집필(`write`)의 표는 코어에 있다 (`recipes.ts`의 `WRITE_ORDER`).
  `static, summaries, history, scene-facts, mentions, clock, threads, address, reinforce, guides, contract, original, avoid, task`
  - 코어가 만드는 것: static, history, address, guides, contract, original, avoid, task
  - 장기 기억이 끼우는 것: summaries, scene-facts, mentions, clock, reinforce
  - 플롯이 끼우는 것: threads
- 기획(`plan`)의 표는 플롯 모듈에 있다 (`plan.ts`의 `PLAN_ORDER`).
  `static, entities, extras, state, threads, clock, summaries, history, outline, original, direction, revise, errors, task`
  - 플롯이 만드는 것: static, entities, threads, history, outline, original, direction, revise, errors, task (static과 history는 코어의 함수를 쓴다)
  - 장기 기억이 끼우는 것: extras(엑스트라 명부), state, clock, summaries
- 아웃라인 갱신(`outline-update`)의 표도 플롯 모듈에 있다 (`outline-update.ts`의 `OUTLINE_UPDATE_ORDER`).
  `static, state, threads, summaries, outline, task`
  - 플롯이 만드는 것: static, threads, outline, task
  - 장기 기억이 끼우는 것: state, summaries (지난 이야기는 방금 닫힌 장의 장면까지 싣고 우선순위를 높게 둔다)

규칙은 다음과 같다.

- 블록의 구역, 역할, 우선순위, 줄이는 방법은 끼우는 쪽이 정한다. 같은 내용이라도 과업마다 다르다. 예를 들어 이야기 시점은 집필에서 우선순위 4, 기획에서 6이고, 지난 이야기는 집필에서만 체크포인트를 남긴다.
- 표의 순서가 메시지의 순서다. 예산을 넘겨 줄일 때 우선순위가 같으면 표의 앞쪽부터 줄인다. 그래서 순서를 모듈마다 흩어 두지 않고 표 하나에 둔다.
- 표에 없는 자리에 끼우거나, 과업의 주인이 직접 만드는 자리에 끼우면 조립할 때 오류가 난다. 끼울 자리가 없는 블록이 말없이 빠지지 않게 하려는 것이다.
- 끼운 모듈이 없는 자리는 비운 채 조립한다.
- 블록이 사실을 실었으면 `facts`로 함께 낸다. 집필에 실린 사실은 표의 순서대로 모여 검수로 간다.
- 과업의 주인은 `compose`의 `omit`으로 이번에 비울 자리를 정할 수 있다. 기획은 같은 자리 다시 쓰기에서 state와 clock을 비운다.

## 5. 루프의 단계

`runScenes`가 부르는 순서다. 굵은 것이 모듈이 거는 단계다.

1. 오래된 실행 정리, 외부 편집 들이기 (코어)
2. **catchUp**: 경로에서 빠진 것을 채운다. 장기 기억이 추출과 장면 요약을 채우고, 마무리가 빠진 챕터를 찾으면 `closeChapter`를 부른다. 옛 챕터 요약은 요약만 다시 만든다. 그 뒤에 플롯이 끊겼던 아웃라인 갱신을 돌린다.
3. 상태 계산(`StateApi`), 게이트 (코어)
4. 쓸 계약 고르기: 리롤의 계약이나 승인된 계약이 있으면 그것을 쓴다 (코어). 없으면 **planner**가 만든다. 플롯의 기획자는 아웃라인 승인을 확인하고, 자리를 정하고, 계약을 받아 검증한다.
5. 집필과 이어 쓰기 (코어)
6. 코드 검사, LLM 검수, 수리 (코어의 교정 엔진. 모듈의 `checks`가 있으면 코드 검사 뒤에 돈다). 첫 검수가 시나리오의 오류(`scenario.flaw`)를 지목하면 수리하지 않고 **planner**에 '고칠 계약'을 넘겨 계약을 다시 받고 5로 돌아간다. 장면당 `limits.replanMax`번(기본 2)까지다.
7. 수용: 노드와 표시, 검출 집계를 적는다 (코어). **accepted**: 장기 기억이 말투가 벗어난 인물을 적는다.
8. **afterAccept**: 장기 기억이 추출과 장면 요약을 함께 돌린다.
9. 챕터를 닫는 장면이면 `closeChapter`: **chapterClosed**(장기 기억의 챕터 요약, 그다음 플롯의 아웃라인 갱신)를 부르고, 코어가 문체 판정을 한다. 이미 판정한 챕터는 건너뛴다.
10. **sceneDone**: 플롯이 오래 그대로인 줄기를 알린다.
11. manuscript 맞추기, 연속 hard 확인 (코어)

같은 단계에 여러 모듈이 걸면 `harness.ts`에 적은 순서로 돈다.

## 6. 상태 인터페이스

- `core/kernel/state.ts`가 `StateView`(상태의 모양)와 `StateApi`(계산과 조회 함수의 틀)를 정한다.
- 장기 기억 모듈의 `state.ts`가 구현을 끼운다. 코어, 플롯 모듈, 엔진은 `core/kernel/state.ts`의 함수(`computeState`, `knownTo`, `threadRefs`, `clockOf` 등)로만 상태를 읽는다.
- 끼운 모듈이 없는데 부르면 "src/harness.ts를 먼저 불러야 합니다"라는 오류가 난다.

## 7. 구현하면서 정한 것

사용자가 정하지 않은 세부다. 바꾸려면 여기를 고친다.

| 정한 것 | 이유 |
|---|---|
| 장면 계약의 형과 계약 블록은 코어에 두고, 계약을 만드는 일(기획)만 플롯에 둔다 | 집필, 검수, 수용이 모두 계약을 읽는다 |
| 줄기의 상태는 장기 기억(서사 상태)에 있고, 줄기 블록과 경고는 플롯에 있다 | 상태는 추출이 만들고, 줄기를 어떻게 싣고 알릴지는 기획의 일이다 |
| 교정 엔진(`style/engine.ts`)에 문체 말고도 형식·사실·계약 검사와 수리가 함께 있다 | 검사와 수리가 한 사다리로 돈다. 규칙의 내용만 묶음 파일로 뺐다 |
| 보존 기간(`retention.ts`)은 코어에 둔다 | 실행 기록 정리는 저장의 일이다 |
| 초안 작업을 돌리는 코드(동시 작업, 이벤트)는 `engine.ts`에 그대로 둔다 | 앱 층의 작업 관리와 묶여 있다. 플롯 모듈로 옮길지는 정하지 않았다 |
| 등록은 프로세스에 하나인 목록에 한다 | 루프와 조립 함수의 인자를 늘리지 않으려는 것이다. 한 프로세스에서 모듈 구성을 바꿔 가며 돌릴 수는 없다 |
| 집필에 새 블록을 더하려면 코어의 `WRITE_ORDER`에 자리를 한 줄 더해야 한다 | 순서를 한 곳에서 정하려는 것이다 (4절) |

## 8. 구조만 바꿀 때의 확인

- `bun test/baseline.ts <출력 파일>`: mock으로 집필 루프, 초안 만들기, 수리와 재주입과 다시 쓰기를 돌려 모든 호출의 메시지를 적는다. 구조만 바꾼 작업은 앞뒤 출력이 글자 그대로 같아야 한다. 2026-11-24의 모듈 분리는 74개 호출이 같았다.
- `src/core` 아래에 `modules/`를 가리키는 import가 없어야 한다.
- 테스트 파일은 하나씩 따로 돌려도 통과해야 한다. 다른 파일이 먼저 모듈을 끼워 주어서 통과하는 일이 없게 한다.
