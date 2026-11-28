# 설계 문서

2026-11-24에 옛 설계 문서 1~8부를 모듈별로 다시 묶었다. 본문은 옮기기만 했고 고치지 않았다. 옛 파일은 `archive/`에 그대로 있다.

옮긴 뒤의 설계 변경은 옛 본문을 고치지 않고, 해당 문서 끝의 "변경 기록"에 날짜와 함께 적는다. 문서 머리에 그 변경을 가리키는 줄을 둔다.

- 계획서는 `../harness-plan.md`다. 손대지 않았다. 계획서 2.9절의 문서 목록은 옛 파일 이름을 가리키므로, 아래 3절의 대응표로 새 위치를 찾는다.
- 앱의 실행 방법과 구현 현황은 `../app/README.md`에 있다.

## 1. 구조

| 묶음 | 맡는 일 | 코드 |
|---|---|---|
| 공통 | 루프의 뼈대, 조립기, 저장, 교정(검사, 검수, 수리, 문체 교정), 모듈을 끼우는 자리 | `app/runtime/src/core` |
| 장기 기억 모듈 | 서사 상태 계산, 추출, 요약, 상태에서 사실 고르기, 설정 재주입 | `app/runtime/src/modules/memory` |
| 플롯 작성 모듈 | 기획(장면 계약 만들기), 아웃라인, 이야기 줄기, 작품 초안 만들기 | `app/runtime/src/modules/plot` |

문체 교정은 공통에 있다. 규칙의 상세만 본문 생성용(`core/style/rules-prose.ts`)과 플롯·초안 글용(`core/style/rules-plot.ts`) 두 묶음으로 나누어 관리한다.

모듈이 코어에 어떻게 끼워지는지는 `common/modules.md`에 있다.

## 2. 문서 목록

### 공통

| 문서 | 내용 | 코드 |
|---|---|---|
| `common/modules.md` | 모듈을 끼우는 구조. 틀, 블록 표, 루프의 단계 (새로 씀) | `core/kernel`, `harness.ts` |
| `common/loop.md` | 생성 루프. 흐름, 집필, 검사와 수리, 수용, 실행 제어 | `core/kernel/loop.ts` |
| `common/context.md` | 컨텍스트 조립. 블록, 예산, 구역과 캐시, 원문 창 | `core/assemble` |
| `common/store.md` | 파일 저장, 노드, bible 형식, manuscript | `core/store.ts`, `bible.ts`, `tree.ts`, `retention.ts` |
| `common/checks.md` | 찐빠 방어. 규칙과 등급, 화자 표식, 수리 사다리, LLM 검수 | `core/style/engine.ts`, `rules-prose.ts`, `core/speech.ts` |
| `common/style.md` | 문체 교정 지침. 변경 기록에 문체 실험(두 안의 A/B 평가) | `core/style/engine.ts`(지침 계산, 판정), `rules-prose.ts`, `rules-plot.ts`, `lab.ts`, `lab-fixtures.ts`, `lab-source.ts`(원작 발췌) |

### 장기 기억 모듈

| 문서 | 내용 | 코드 |
|---|---|---|
| `memory/state.md` | 서사 상태. 레코드, 변경분, 상태 계산, 조회 | `modules/memory/state.ts`, `core/kernel/state.ts`(인터페이스) |
| `memory/extract.md` | 추출 파이프라인과 검토 대기열 | `modules/memory/extract.ts` |
| `memory/summary.md` | 장면 요약, 챕터 요약, 요약 고르기 | `modules/memory/summary.ts` |
| `memory/facts.md` | 상태에서 사실 고르기 | `modules/memory/facts.ts`, `blocks.ts` |
| `memory/reinforce.md` | 설정 재주입 | `modules/memory/reinforce.ts` |

### 플롯 작성 모듈

| 문서 | 내용 | 코드 |
|---|---|---|
| `plot/plan.md` | 장면 계약과 기획. 변경 기록에 시나리오, 아웃라인 진도, 아웃라인 갱신 | `modules/plot/plan.ts`, `threads.ts`, `outline.ts`, `outline-update.ts` |
| `plot/draft.md` | 작품 초안 만들기. 흐름, 저장, 생성 지시, 화면, 첫 장면 연결 | `modules/plot/draft*.ts`, `engine.ts`(작업 실행) |
| `plot/draft-log.md` | 초안 만들기의 실사용 지적과 변경 기록 (15.1~15.13) | 위와 같음 |

### 그 밖

| 문서 | 내용 |
|---|---|
| `chat.md` | 채팅 루프. 설계만 있고 구현하지 않았다 |
| `archive/` | 옛 설계 문서 1~8부의 원본과 초안 검증 기록 |

## 3. 옛 번호에서 새 위치 찾기

본문과 코드 주석의 "N부 M절"은 옛 번호다. 옮긴 문서의 절 제목마다 `(옛 N부 M절)`을 붙여 두었으므로 그 글로 찾을 수 있다.

| 옛 위치 | 옛 파일 | 새 문서 |
|---|---|---|
| 1부 0~4절, 7~13절 | `harness-design.md` | `memory/state.md` |
| 1부 5~6절 | `harness-design.md` | `memory/extract.md` |
| 2부 0~4절, 6~12절 | `harness-design-context.md` | `common/context.md` |
| 2부 5절 | `harness-design-context.md` | `memory/facts.md` |
| 3부 0~2절, 5~14절 | `harness-design-loop.md` | `common/loop.md` |
| 3부 3~4절 | `harness-design-loop.md` | `plot/plan.md` |
| 4부 전체 | `harness-design-memory.md` | `memory/summary.md` |
| 5부 전체 | `harness-design-chat.md` | `chat.md` |
| 6부 전체 | `harness-design-store.md` | `common/store.md` |
| 7부 0~8절, 11~13절 | `harness-design-checks.md` | `common/checks.md` |
| 7부 9절 | `harness-design-checks.md` | `common/style.md` |
| 7부 10절 | `harness-design-checks.md` | `memory/reinforce.md` |
| 8부 0~14절, 16절 | `harness-design-draft.md` | `plot/draft.md` |
| 8부 15절 | `harness-design-draft.md` | `plot/draft-log.md` |

초안 검증 기록 `draft-verify-2026-11-16.md`와 `draft-verify-scenes-2026-11-18.json`도 `archive/`로 옮겼다. `plot/draft.md`의 본문은 이 파일들을 옛 이름으로 가리킨다.

## 4. 문서와 코드의 자리가 다른 곳

옛 문서를 절 단위로 옮겼기 때문에, 한 절 안에 두 묶음의 일이 섞인 곳은 문서와 코드의 자리가 다르다.

| 문서의 자리 | 코드의 자리 |
|---|---|
| `plot/plan.md`의 장면 계약 (옛 3부 3절) | 계약의 형과 계약 블록은 코어(`core/types.ts`, `core/assemble/assemble.ts`)에 있다. 계약을 만드는 일만 플롯 모듈에 있다 |
| `common/loop.md`의 수용과 상태 갱신 (옛 3부 8절) | 수용은 코어, 추출과 요약은 장기 기억 모듈(`catchup.ts`)에 있다 |
| `common/context.md`의 요약에 요구하는 것 (옛 2부 7절) | 요약을 만들고 고르는 코드는 장기 기억 모듈(`summary.ts`)에 있다 |
| `memory/state.md`의 이야기 줄기 | 줄기의 상태는 장기 기억 모듈에, 줄기 블록과 경고는 플롯 모듈(`threads.ts`)에 있다 |
