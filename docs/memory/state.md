# 장기 기억 모듈: 서사 상태

> 출처: 옛 설계 문서 1부 「하네스 내부 설계 — 1부: 서사 상태」 (`docs/archive/harness-design.md`)의 서문과 0~4절, 7~13절 (5·6절은 `extract.md`로 갔다). 2026-11-24에 모듈별로 옮겼다. 본문은 옮기기만 했고 고치지 않았다.
> 본문의 "N부 M절" 같은 가리킴은 옛 번호다. 새 위치는 `docs/README.md`의 대응표에서 찾는다.

- 상태: **초안** (2026-11-15). 구현을 시작하는 문서가 아니다. 초안에서 남겼던 결정 7개는 같은 날 사용자 답변으로 정했다(0.2절). 미검증 가정은 그대로 남아 있다(11절).
- 범위: 계획서(`harness-plan.md`) 2.2-① 서사 상태만 다룬다. 레코드, 변경분, 추출·검증·검토 대기열, 조회 인터페이스까지다.
- 다루지 않는 것: 컨텍스트 조립, 생성 루프, 검사·수리, 메모리 요약, UI. 이 문서가 그쪽에 요구하는 것만 12절에 적었다.
- 근거: 계획서, 실험 1 보고서(`lab/experiments/01-extraction/REPORT.md`), 자료조사(`lab/experiments/RESEARCH.md`).
- 2부: `harness-design-context.md` (컨텍스트 조립의 공통 구조). 3부: `harness-design-loop.md` (생성 루프, 소설). 4부: `harness-design-memory.md` (메모리, 소설). 5부: `harness-design-chat.md` (채팅 루프). 6부: `harness-design-store.md` (파일 저장과 bible 형식). 7부: `harness-design-checks.md` (찐빠 방어).
- 2026-11-15에 2~5부가 이 문서에 요구한 것 7개와 6부의 결정을 반영했다. 반영한 곳은 11절에 있다. 새로 더한 필드와 조회의 모양은 [제안]이다.

## 0. 전제 (옛 1부 0절)

### 0.1 잠정 결정

계획서 2.7절의 열린 결정 가운데 네 가지를 권고안으로 잠정 채택했다(2026-11-15 사용자 지시). 실험으로 나중에 검증하고, 뒤집히면 해당 부분을 다시 설계한다. 계획서 2.7절은 고치지 않았다.

| 결정 | 잠정 채택 | 이 문서를 제약하는가 |
|---|---|---|
| 본문의 원본 | 노드 트리가 원본. 외부 편집은 감지해 revision 노드로 반영 | **예.** 상태를 노드 경로로 계산한다 (4절) |
| 검색 방식 | 구조 조회 + 키워드 | **예.** 조회는 엔티티 id 기준이다 (8절) |
| 루프 제어 | 코드가 제어하는 단계 그래프 | 약하게. 추출을 수용 뒤의 고정 단계로 둔다 (5절) |
| 소설 계획 방식 | 작품별 선택 | 아니오 |

프로세스 구조와 피드백 규칙화는 잠정 결정에 들어 있지 않다. 그대로 열려 있다.

### 0.2 이 설계에서 사용자가 정한 것 (2026-11-15)

| 항목 | 결정 |
|---|---|
| 서술자가 아닌 출처의 진술(대사, 편지, 소문, 거짓말) | `Fact` 하나로 유지하고 출처 필드를 붙인다. 확정되기 전에는 세계 사실 조회에서 뺀다 |
| 누가 무엇을 아는가 | 장면 출연진으로 유도한다. 예외는 작가 지정과 승인된 공개 기록으로 다룬다. LLM이 뽑은 `knownBy`는 대기열의 힌트로만 쓴다 |
| `claim`의 자동 승격 | 두지 않는다. 서술이 확인하거나 사용자가 승인할 때만 `world`가 된다 |
| 중간 노드 편집 | 뒤 노드의 변경분을 가져와 표시만 한다. 전제가 깨진 연산만 대기열에 넣고, 재추출은 사용자가 요청할 때 한다 |
| 지식의 기본값 | 작가 설정은 모두 안다. 비밀만 작가가 아는 사람을 지정한다 |
| 이전 사실 찾기 | 추출이 대체할 사실의 id를 지목한다. 실패하면 속성 이름으로 찾고, 그래도 없으면 검토로 보낸다 |
| 조사 후보 | 사건이 일어난 순서와 드러난 순서의 분리만 넣는다. 나머지는 후보 표에 남긴다(10절) |
| 스토리 시각의 표현 | 순서와 라벨. 경과 시간과 절대 일시는 기록하지 않는다 |
| 수치 | 값은 정하지 않는다. 설정 항목으로만 적는다(11절) |
| bible의 구조화 형식 | 이 문서에서 정하지 않는다. 6부에서 정했다(본문의 `- 속성: 값` 줄이 사실이다) |
| 이야기가 바꿀 수 있는 작가 설정 | 범주로 가른다. trait는 고정이고 state와 relation은 이야기가 바꿀 수 있다(6부 5.2절). event를 고정 쪽에 둔 것은 사용자 결정이 아니라 내가 더한 것이다 [제안] |

### 0.3 표기

- **[실험 1]**: 실험 1에서 확인한 것.
- **[조사]**: 자료조사에서 가져온 후보. 초록까지는 직접 확인했다.
- **[조사·요약]**: 논문 본문을 질의 요약으로만 읽었다. 필드 이름이나 수치를 원문 그대로 옮긴 것이 아니다.
- **[조사·초록]**: 서브에이전트가 초록만 읽었다. 직접 확인하지 않았다.
- **[제안]**: 사용자 결정이나 실험 근거 없이 내가 넣은 것. 대안을 함께 적었다.
- **[미검증]**: 동작한다는 근거가 아직 없는 가정.

## 1. 전체 구조 (옛 1부 1절)

상태는 세 층에서 계산한다. 어디에도 "현재 상태" 파일을 따로 저장하지 않는다.

```
bible/        작가가 쓴 설정                  ── 기준 층 (항상 적용)
tree/         본문 노드 트리 (불변)
state/        노드마다 붙은 변경분(StateDelta) ── 추출 결과 (불변)
state/        대기열 결정 기록                 ── 사용자 판단 (append)

어떤 노드의 상태 = bible + root부터 그 노드까지 경로 위의 변경분을 순서대로 적용한 결과
```

- 리롤은 형제 노드다. 형제의 변경분은 경로에 없으므로 상태에 들어오지 않는다.
- 추출 결과는 고치지 않는다. 사용자가 승인·기각·수정한 내용은 결정 기록에 따로 쌓는다.
- 스냅샷은 `cache/`에 두고, 지워도 다시 만들 수 있다.

### 권위 3단계

| 단계 | 뜻 | 본문 수리 권한 |
|---|---|---|
| `author` | 작가가 bible이나 상태 편집기에서 직접 쓴 것 | hard |
| `approved` | 추출된 것을 검토 대기열에서 승인한 것 | hard |
| `extracted` | 자동 반영된 추출 결과 | soft (경고만) |

계획서 2.2-④의 "hard 수리 권한은 작가가 쓴 설정과 승인된 사실로 한정"을 그대로 옮긴 것이다.

## 2. 레코드 (옛 1부 2절)

스키마는 실험 1의 추출 형식을 넓힌 것이다. 달라진 점은 9절에 표로 정리했다.

**아래 타입은 조회 결과의 모양이다.** 저장되는 것은 3절의 연산뿐이고, 연산에 든 레코드는 처음 값만 가진다. 뒤의 연산이나 결정으로 바뀌는 필드는 경로를 따라 계산한 값이며, 타입에 `// 계산`으로 표시했다. 저장된 레코드를 직접 고치면 형제 분기에까지 값이 새므로 고치지 않는다.

```ts
type Id = string;        // "ent_...", "fact_..." 형식
type NodeId = string;

interface Evidence { node: NodeId; quote: string; start: number; end: number }

type Origin = "author" | "approved" | "extracted";
type Source = "narration" | "speech" | "document" | "thought";
type Certainty = "stated" | "implied" | "uncertain";
```

### 2.1 Entity

```ts
interface Entity {
  id: Id;
  kind: "person" | "place" | "object" | "faction";
  name: string;
  aliases: string[];            // 계산: entity.alias 연산이 더한다
  major?: boolean;              // bible 머리말. 주요 인물 (6부 5.1절) [제안]
  always?: boolean;             // bible 머리말. 초점에 늘 포함 [제안]
  origin: Origin;               // 계산: 승인되면 approved
}
```

### 2.2 Fact

```ts
interface Fact {
  id: Id;
  subject: Id;
  category: "trait" | "state" | "relation" | "event";
  attr: string;                 // "직업", "현재 위치", "강도현과의 관계"
  value: string;
  object?: Id;                  // relation의 상대, event의 대상
  source: Source;
  speaker?: Id;                 // source가 narration이 아닐 때: 말하거나 쓰거나 생각한 인물
  certainty: Certainty;
  standing: "world" | "claim" | "refuted";   // 계산: fact.standing 연산이 바꾼다
  origin: Origin;               // 계산: 승인되면 approved
  validFrom: NodeId;
  validTo?: NodeId;             // 계산: fact.close가 닫은 노드. 없으면 현재도 유효
  occurredAt: Id;               // 일어난 스토리 시점 (StoryMoment). 2.6절
  endedAt?: Id;                 // 계산: fact.close가 일어난 노드의 스토리 시점
  evidence: Evidence[];
  replaces?: Id;                // 이 사실이 대체한 이전 사실
  audience?: Id[];              // 작가 설정만: 아는 사람. 없으면 모두 (2.5절의 규칙 1) [제안]
  always?: boolean;             // 작가 설정만: 예산이 모자라도 먼저 넣는다 (2부 5.3절) [제안]
  basis?: { file: string; line: number };   // 작가 설정만: bible의 어디에서 왔는가. evidence 대신 [제안]
}
```

**작가 설정에서 온 사실.** bible의 `- 속성: 값` 줄이 사실 하나가 된다(6부 5절). 본문에서 추출된 것이 아니므로 몇 필드를 정해진 값으로 채운다. `validFrom`은 root 노드, `occurredAt`은 타임라인 맨 앞의 기준 시점(2.6절), `evidence`는 비어 있고 `basis`가 대신한다. id는 엔티티의 id와 속성 이름으로 만들어서, 작가가 값을 고쳐도 같은 id다(6부 5.4절). 범주는 6부 5.2절의 규칙으로 정한다.

**`standing`: 세계 사실인가, 누군가의 말인가**

| standing | 뜻 | 처음 정해지는 조건 |
|---|---|---|
| `world` | 이야기 안에서 참으로 취급한다 | `source`가 narration이거나 `origin`이 author. 서술이라도 uncertain이면 승인되어야 적용된다(5.5절) |
| `claim` | 누군가 말했거나 썼거나 생각한 내용이다. 참인지는 모른다 | `source`가 speech, document, thought |
| `refuted` | 뒤에 거짓으로 드러났다 | 처음부터 이 값인 경우는 없다. 반박 연산이 승인되거나 사용자가 직접 바꿀 때만 된다(5.4절) |

- `claim`은 세계 사실 조회에 나오지 않는다. 따로 조회하면 발화자와 함께 나온다("하린의 말: 내일 시험이 있다").
- `claim`이 `world`로 올라가는 경우는 두 가지다. 뒤의 서술이 같은 내용을 확인했거나, 사용자가 대기열이나 상태 편집기에서 승인했다.
- 채팅은 본문 대부분이 대사다. 그래서 채팅의 상태는 대부분 `claim`으로 쌓이고, 프롬프트에는 발화자를 붙여서 들어간다. 이 방식이 채팅에서 충분한지는 써 봐야 안다. [미검증]

**범주에서 `knowledge`를 뺐다.** 실험 1의 다섯 범주 가운데 knowledge는 사실이 아니라 2.5절의 출연 기록과 공개 기록으로 다룬다.

**유효 구간은 두 축으로 잡는다.**

| 축 | 필드 | 뜻 |
|---|---|---|
| 드러난 순서 | `validFrom`, `validTo` | 본문의 어느 노드에서 나왔고 어느 노드에서 닫혔는가 |
| 일어난 순서 | `occurredAt`, `endedAt` | 스토리 안의 어느 시점에 일어났고 어느 시점에 끝났는가 |

보통은 두 축이 나란히 간다. 회상이나 전해 들은 과거에서 갈린다. 10장의 회상에서 드러난 10년 전 사건은 `validFrom`이 10장의 노드이고 `occurredAt`은 "10년 전" 시점이다.

### 2.3 AddressRule

```ts
interface AddressRule {
  id: Id;
  speaker: Id;
  listener: Id;
  terms: string[];              // "오빠", "도현 씨"
  register: "존댓말" | "반말" | "혼용";
  origin: Origin;
  validFrom: NodeId;
  validTo?: NodeId;
  evidence: Evidence[];
}
```

같은 화자·청자 쌍에 새 규칙이 들어오면 이전 규칙은 닫힌다. 실험 1의 N3 사례(서윤이 도현을 "도현 씨"에서 "오빠"로 바꿈)가 이 경우다.

### 2.4 PlotThread

```ts
interface PlotThread {
  id: Id;
  description: string;
  status: "open" | "advanced" | "resolved" | "dropped";   // 계산: 마지막 thread.update의 값
  origin: Origin;
  openedAt: NodeId;
  lastTouched: NodeId;                                     // 계산
  history: { node: NodeId; status: string; evidence: Evidence }[];   // 계산: thread.update를 모은 것
}
```

- `open`, `advanced`, `resolved`는 실험 1의 세 상태다.
- `dropped`는 작가가 버린 스레드다. 추출이 아니라 사용자 조작으로만 바뀐다. [제안]
- `lastTouched`는 방치된 스레드를 세는 데 쓴다(계획서 2.2-④의 코드 검사).

### 2.5 출연 기록과 공개 기록

```ts
interface Presence {            // 노드마다 하나
  node: NodeId;
  cast: Id[];                   // 그 자리에 있던 인물
  location?: Id;
  pov?: Id;                     // 시점 인물 (소설)
}

interface Disclosure {
  id: Id;
  holder: Id;                   // 알게 된 인물
  fact: Id;
  mode: "told" | "overheard" | "read" | "inferred" | "author";
  at: NodeId;
  origin: Origin;               // author 또는 approved만 효력이 있다
  evidence?: Evidence;
}
```

인물 H가 사실 F를 아는지는 다음 순서로 정한다.

1. F가 작가 설정이면 작가가 지정한 범위(`audience`)를 따른다. 지정이 없으면 모두 안다. bible에서는 구역 제목 뒤에 `(아는 사람: …)`으로 적는다(6부 5.1절).
2. F의 근거 노드에서 H가 출연진이었으면 안다. 단 `source`가 thought인 사실은 생각한 인물만 안다.
3. H에게 효력 있는 공개 기록이 있으면 안다.
4. 그 밖에는 모른다.

- 실험 1에서 부정 지식("순자는 아직 모른다")은 12회 중 11회 추출되지 않았다. 이 규칙에서는 순자가 그 장면에 없었으면 따로 추출하지 않아도 모르는 것으로 나온다. [실험 1]
- 추출이 낸 `knownBy`에 출연진 밖의 인물이 있으면 공개 기록 후보로 대기열에 넣는다. 승인해야 효력이 생긴다.
- 출연진 자체도 LLM이 뽑는다. 출연진 추출의 정확도는 재지 않았다. [미검증]
- **이 규칙은 아는 쪽으로 넉넉하게 준다.** 두 군데서 그렇다. 기본값은 사용자가 정했다(0.2절). 넉넉함이 실제로 문제가 되는지는 확인하지 않았다. [미검증]
  - 규칙 2는 출연진이 지각할 수 없는 서술도 모두 아는 것으로 본다. 시점 인물의 속마음을 서술로 풀어 쓴 문장이나 배경 설명이 그렇다. 추출이 `source`를 thought로 내면 걸러지지만, 서술로 분류하면 그대로 샌다.
  - 규칙 1은 작가 설정의 기본값이 "모두 안다"다. 비밀은 작가가 범위를 지정해야 지켜진다.
  - 두 경우 모두 틀리면 인물이 모르는 것을 아는 쪽으로 틀린다. 기본값을 "주체 본인만 안다"로 뒤집는 대안은 채택하지 않았다. 작가가 지정할 것이 많아지기 때문이다.
- Talemate가 같은 구조(출연 기록, 접근 지정, 공개 기록)를 쓴다. 그쪽 문서는 이 기능을 실험적이라고 밝히고, 긴 이야기에서 경계가 유지되는지는 두고 봐야 한다고 적는다. [조사·요약] Talemate는 AGPL-3.0이므로 개념만 참고한다.

### 2.6 스토리 시점 (StoryMoment)

계획서의 `StoryClock`에 해당한다. 스토리 안의 시점을 순서와 라벨로 기록한다(0.2절). 경과 시간과 달력 날짜는 기록하지 않는다.

```ts
interface StoryMoment {
  id: Id;
  label: string;                // "사흘째 밤", "10년 전 겨울"
  seq?: number;                 // 계산: 타임라인에서의 순서. 배치되지 않은 시점은 없다
}
```

- 작품마다 타임라인이 하나 있다. 시점을 순서대로 늘어놓은 목록이다.
- 타임라인의 맨 앞에는 **기준 시점**이 늘 있다. 작가 설정에서 온 사실은 이 시점에 일어난 것으로 둔다. 그러지 않으면 시점 기준 조회(8절의 `asOf`)에서 작가 설정이 통째로 빠진다(6부 5.4절). [제안]
- 노드마다 "지금 이 노드가 어느 시점인가"가 있다. `clock` 연산이 정한다.
- 사실의 `occurredAt`은 기본으로 그 노드의 시점이다. 추출이 다른 시점을 밝힌 경우(회상, 전해 들은 과거)에만 달라진다.

**시점을 타임라인에 놓는 규칙** [제안, 미검증]

추출은 노드마다 시각 라벨과, 앞 노드에 대한 관계(같음, 이후, 이전, 모름)를 낸다.

| 추출 결과 | 처리 |
|---|---|
| 같음 또는 모름 | 앞 노드의 시점을 그대로 쓴다 |
| 이후, 그리고 앞 노드의 시점이 타임라인의 끝 | 새 시점을 끝에 붙인다. 자동 반영 |
| 이후, 그리고 앞 노드가 회상 중이었음 | 새 시점을 만들고 위치는 검토 (사유 `time-placement`) |
| 이전(회상 시작), 라벨이 기존 시점과 같음 | 그 시점을 다시 쓴다 |
| 이전(회상 시작), 라벨이 처음 나옴 | 새 시점을 만들고 위치는 검토 |
| 사실이 다른 시점을 밝힘 | 위의 "이전"과 같이 처리 |

위치가 정해지지 않은 시점은 `seq`가 없다. 그 시점의 사실은 시점 기준 조회(8절)에서 빠진다.

**지나간 상태는 event로 기록한다.** [제안] "그는 10년 전 군인이었다"를 state로 넣으면 지금도 군인인 것으로 읽힌다. 지금은 유효하지 않은 과거의 상태는 event 범주로 내도록 추출에 지시한다. event는 한 시점의 일이라서 현재 상태 조회에 섞이지 않는다.

**쓰임**

- 회상 장면을 쓸 때 그 시점 기준의 상태를 조회한다. 그 뒤에 일어난 사실은 빠진다.
- 시간 표현과 스토리 시점의 비교(계획서 2.2-④의 코드 검사)에 순서 정보를 준다. "사흘 걸리는 길을 하루 만에 갔다" 같은 경과 시간 모순은 잡지 못한다.

실험 1에는 시간 항목이 없었다. 모델이 시각 라벨과 앞뒤 관계를 얼마나 정확히 내는지는 재지 않았다. [미검증]

### 2.7 그 밖의 레코드

| 레코드 | 이 문서에서의 처리 |
|---|---|
| `Scene` / `Chapter` | 노드 범위에 붙는 묶음이다. 출연 기록은 노드 단위로 두고, 장면은 그 묶음으로 본다 |
| `VoiceProfile`, `CanonRule` | 작가가 bible에 쓰는 것이다. 추출 대상이 아니므로 여기서 다루지 않는다 |

## 3. 변경분 (StateDelta) (옛 1부 3절)

변경분은 한 번 쓰면 고치지 않는다. 노드 하나에 유효한 추출 변경분은 하나다. 사용자가 직접 고친 내용은 수동 변경분으로 따로 쌓인다.

```ts
interface StateDelta {
  node: NodeId;
  run: string;                          // 추출 실행 id. 사용자가 직접 고친 것은 "manual"
  extractor?: { model: string; prompt: string };
  supersedes?: string;                  // 재추출일 때: 대체하는 이전 run
  carried?: { from: NodeId };           // 편집으로 이어 붙인 노드가 원래 노드에서 가져온 것 (4.3절)
  ops: Op[];
}

interface OpBase {
  opId: Id;
  route: "auto" | "review";             // review는 승인되어야 적용된다
  reason?: ReviewReason;                // route가 review일 때
  needs: Id[];                          // 이 연산이 전제하는 기존 레코드
}

type Op = OpBase & (
  | { op: "entity.add"; entity: Entity }
  | { op: "entity.alias"; id: Id; alias: string }
  | { op: "fact.assert"; fact: Fact }
  | { op: "fact.close"; id: Id; evidence: Evidence }
  | { op: "fact.standing"; id: Id; to: "world" | "refuted"; evidence?: Evidence }
  | { op: "address.set"; rule: AddressRule }
  | { op: "thread.open"; thread: PlotThread }
  | { op: "thread.update"; id: Id; status: string; evidence: Evidence }
  | { op: "presence"; presence: Presence }
  | { op: "disclose"; disclosure: Disclosure }
  | { op: "moment.add"; moment: StoryMoment; after?: Id; before?: Id }   // 위치를 못 정하면 둘 다 없음
  | { op: "moment.place"; id: Id; after?: Id; before?: Id }               // 검토에서 위치를 정함
  | { op: "clock"; moment: Id }                                            // 이 노드의 시점
);
```

- 값이 바뀌면 덮어쓰지 않는다. 이전 사실을 `fact.close`로 닫고 새 사실을 `fact.assert`로 넣는다. NarraWorld와 Narrative World Model도 이전 상태의 유효 구간을 닫고 새 기록을 추가한다. [조사·요약]
- `needs`는 4.3절의 편집 처리에 쓴다. `fact.close`는 닫을 사실의 id를, `disclose`는 대상 사실의 id를 넣는다.

### 결정 기록

```ts
interface Decision {
  opId: Id;
  decision: "approve" | "reject" | "edit";
  patch?: object;                       // edit일 때 바꾼 필드
  at: string;                           // 시각
}
```

`review` 연산은 `approve`나 `edit` 결정이 있어야 적용된다. 적용될 때 `origin`은 `approved`가 된다.

### 재추출 [제안, 미검증]

같은 노드를 다시 추출하면 새 변경분이 `supersedes`로 이전 것을 가리킨다. 누적할 때는 노드마다 가장 최근의 추출 변경분만 적용한다. 수동 변경분은 재추출로 대체되지 않는다.

재추출하면 연산 id가 새로 생겨 이전 결정이 떨어져 나간다. 그래서 새 연산이 이전 연산과 종류·주체·속성·값·인용 위치가 같으면 이전 `opId`를 물려받게 한다. 같지 않은 연산은 다시 결정을 받는다.

## 4. 상태 계산 (옛 1부 4절)

### 4.1 누적

1. bible에서 작가 설정을 읽어 기준 상태를 만든다.
2. root부터 대상 노드까지 경로의 변경분을 순서대로 적용한다. 노드마다 최신 추출 변경분과 수동 변경분을 쓴다.
3. `review` 연산은 결정 기록에 승인이 있을 때만 적용한다.
4. `needs`의 레코드가 상태에 없으면 그 연산을 건너뛴다. 이유에 따라 둘로 나눈다.
   - **보류**: 그 레코드를 만드는 연산이 결정을 기다리는 중이다. 승인되면 함께 적용되고, 기각되면 함께 버려진다. 검토 중인 신규 인물에 대한 사실이 이 경우다.
   - **고아**: 그 레코드를 만드는 연산이 경로에 없다. 대기열에 넣는다(사유 `orphan`).

스냅샷은 일정 노드 간격으로 `cache/`에 저장한다. 키는 노드 id와, 그 경로의 변경분·결정 기록의 해시와, bible의 해시다. bible은 모든 노드에 적용되므로 고치면 스냅샷을 모두 못 쓰게 된다(6부 5.3절). 수백 장면 규모에서의 속도는 실험 4의 측정 대상이다. [미검증]

### 4.2 리롤

리롤은 같은 부모 아래의 새 노드다. 새 노드가 수용되면 그 노드의 변경분을 새로 추출한다. 버려진 형제의 변경분은 경로에 없으므로 적용되지 않는다.

### 4.3 편집 [미검증]

마지막 노드를 편집하는 경우는 단순하다. revision 노드를 만들고 그 노드를 다시 추출한다.

중간 노드 X를 편집하는 경우가 문제다. X 뒤에 Y, Z가 이미 있다.

1. X의 revision 노드 X′를 만들고 X′를 다시 추출한다.
2. Y, Z는 같은 본문을 가리키는 새 노드 Y′, Z′로 X′ 아래에 이어 붙인다.
3. Y′, Z′는 Y, Z의 변경분을 그대로 가져온다. 가져온 변경분에는 `carried` 표시를 한다. 가져온 변경분 안의 노드 id는 모두 옛 노드를 가리키므로(출연 기록의 `node`, `validFrom`, `openedAt`, 공개 기록의 `at`, 근거 인용의 `node`), 누적할 때 새 경로의 같은 장면 노드로 바꿔 읽는다. 본문이 같으므로 인용 위치는 그대로 맞는다(6부 3.1절의 "첫 노드"). [제안]
4. 가져온 연산의 `needs`가 새 상태에 없으면 고아가 된다. 고아는 대기열에 넣는다(사유 `orphan`).
5. `carried` 변경분은 "편집 뒤 재확인 안 됨"으로 표시만 한다. 자동으로 재추출하지 않는다. 사용자가 구간을 골라 재추출을 요청할 수 있다(0.2절).

**채팅의 예외.** [제안] 채팅은 교환 한 쌍을 함께 추출하고 변경분을 응답 노드에 붙인다(5절). 그래서 사용자 입력 노드를 고친 경우, 그 아래 응답 노드의 변경분은 가져오지 않고 교환을 다시 추출한다. 그 뒤 교환들의 변경분은 위의 규칙대로 가져온다(5부 5.2절).

이 방식은 `needs`로 잡히지 않는 어긋남을 남긴다. 예를 들어 X′에서 인물의 직업을 바꿨는데 Z의 사실이 옛 직업을 전제로 쓰인 경우다. 표시가 붙은 구간의 사실은 어긋나 있을 수 있다는 것을 UI와 검사 쪽이 알아야 한다.

채택하지 않은 대안은 두 가지다. 가져온 뒤 자동으로 재추출하는 것과, 가져오지 않고 편집 지점 뒤를 전부 재추출하는 것이다. Narrative World Model은 편집된 챕터를 다시 추출하고, 대체된 상태에 의존하던 뒤쪽 간선을 무효화한다고 한다. [조사·요약]

이 절은 실험 4(파일 저장, 외부 편집 왕복)에서 확인하려던 부분이다. 계획서의 "리롤·편집·분기에서 상태가 어긋나지 않는다"는 리롤과 분기에 대해서는 구조상 성립하지만, 중간 편집에 대해서는 위 규칙이 실제로 통하는지 확인된 바 없다.

## 7. 파일 배치 (옛 1부 7절)

```
works/<작품>/
  bible/                    작가 설정 (Markdown + frontmatter)
  tree/nodes.jsonl          노드 한 줄씩
  state/deltas.jsonl        StateDelta 한 줄씩 (append)
  state/decisions.jsonl     Decision 한 줄씩 (append)
  cache/snapshots/          재생성 가능
```

변경분 한 줄의 예:

```json
{"node":"n_0042","run":"x_8f1c","extractor":{"model":"deepseek-v4.1-flash","prompt":"delta-v1"},"ops":[
 {"opId":"op_a1","route":"auto","needs":[],"op":"presence","presence":{"node":"n_0042","cast":["ent_seoyun","ent_dohyun"],"location":"ent_lighthouse"}},
 {"opId":"op_a2","route":"auto","needs":["fact_0311"],"op":"fact.close","id":"fact_0311","evidence":{"node":"n_0042","quote":"서윤은 등대 열쇠를 도현에게 건넸다","start":812,"end":830}},
 {"opId":"op_a3","route":"auto","needs":["ent_dohyun"],"op":"fact.assert","fact":{"id":"fact_0388","subject":"ent_dohyun","category":"state","attr":"소지품","value":"등대 열쇠","source":"narration","certainty":"stated","standing":"world","origin":"extracted","validFrom":"n_0042","evidence":[{"node":"n_0042","quote":"서윤은 등대 열쇠를 도현에게 건넸다","start":812,"end":830}],"replaces":"fact_0311"}},
 {"opId":"op_a4","route":"auto","needs":["ent_seoyun"],"op":"fact.assert","fact":{"id":"fact_0389","subject":"ent_seoyun","category":"state","attr":"의심","value":"도현이 장부를 숨겼을지도 모른다","source":"thought","speaker":"ent_seoyun","certainty":"uncertain","standing":"claim","origin":"extracted","validFrom":"n_0042","evidence":[{"node":"n_0042","quote":"장부를 숨긴 게 그일지도 모른다는 생각이 스쳤다","start":1104,"end":1129}]}},
 {"opId":"op_a5","route":"review","reason":"uncertain","needs":["ent_warehouse"],"op":"fact.assert","fact":{"id":"fact_0390","subject":"ent_warehouse","category":"state","attr":"자물쇠","value":"누군가 딴 것으로 보인다","source":"narration","certainty":"uncertain","standing":"world","origin":"extracted","validFrom":"n_0042","evidence":[{"node":"n_0042","quote":"창고 자물쇠는 누군가 딴 것처럼 긁혀 있었다","start":1340,"end":1363}]}}
]}
```

- 줄이려고 시점 연산(`clock`)과 사실의 `occurredAt`을 뺐다. 실제로는 모든 사실에 `occurredAt`이 들어간다.
- `op_a4`는 서윤의 생각이다. 분류표 5번에 따라 `claim`으로 자동 저장된다.
- `op_a5`는 서술이지만 불확실하다. 분류표 8번에 따라 승인되기 전에는 상태에 들어가지 않는다.

전체 폴더 구조와 쓰기 규칙, bible의 형식은 6부에 있다. 위의 파일 이름은 6부의 것과 같다.

## 8. 조회 인터페이스 (옛 1부 8절)

다른 구성 요소는 이 인터페이스로만 상태를 읽는다.

```ts
interface NarrativeState {
  at(node: NodeId, opts?: { asOf?: Id }): StateView;   // asOf: 스토리 시점. 그 시점 기준의 상태
  queue(): ReviewItem[];                       // 결정 대기 중인 연산
  orphans(node: NodeId): Op[];
  extractedUpTo(node: NodeId): NodeId | undefined;   // 경로에서 추출이 끝난 마지막 노드 [제안]
  between(from: NodeId, to: NodeId): { events: Fact[]; threads: PlotThread[] };   // 그 구간에서 일어난 사건과 바뀐 스레드 [제안]
}

interface StateView {
  entity(ref: Id | string): Entity | undefined;     // id 또는 이름·별칭
  entities(kind?: Entity["kind"]): Entity[];
  mentioned(text: string): Entity[];                // 본문에서 이름·별칭 키워드로 찾기

  facts(q: { subject?: Id; category?: Fact["category"]; standing?: "world" | "claim"; knownTo?: Id }): Fact[];
  history(subject: Id, attr: string): Fact[];       // 닫힌 사실 포함
  authority(fact: Id): "hard" | "soft";
  notes(q: { entity?: Id; knownTo?: Id }): { id: Id; entity: Id; text: string; always?: boolean }[];   // bible의 설명 문단 (6부 5.4절) [제안]

  address(speaker: Id, listener: Id): AddressRule | undefined;
  threads(q?: { status?: PlotThread["status"]; idleFor?: number }): PlotThread[];

  presence(): Presence | undefined;                 // 이 노드의 출연진·장소
  knows(holder: Id, fact: Id): boolean;

  moment(): StoryMoment | undefined;                // 이 노드의 스토리 시점
  timeline(): StoryMoment[];                        // 배치된 시점을 순서대로
}
```

- `extractedUpTo`는 조립이 상태가 몇 노드 뒤처졌는지를 아는 데 쓴다(2부 5.2절). 추출이 끝났다는 알림은 3부의 `state.updated` 이벤트다.
- `between`은 챕터 요약과 묶음 요약의 입력을 만든다(4부 4.2절). 사건은 세계 사실인 event만 준다.
- `notes`는 사실이 아니다. 프롬프트에 글자 그대로 들어가는 글이고, 검수의 근거로 쓰지 않는다.
- `asOf`를 주면 일어난 순서로 거른다. 그 시점까지 일어났고 아직 끝나지 않은 사실만 나온다. 회상 장면을 쓸 때 쓴다. `asOf`가 없으면 드러난 순서(노드 위치)만 본다.

- `facts`의 `standing` 기본값은 `world`다. `claim`은 명시해야 나온다.
- `knownTo`를 주면 그 인물이 아는 사실만 돌려준다. 시점 인물이 모르는 사실을 프롬프트에서 빼는 데 쓴다.
- 검색은 구조 조회와 키워드다(잠정). 엔티티를 고르는 것은 `mentioned`의 키워드 매칭과 출연 기록이고, 고른 엔티티의 상태를 가져오는 것은 id 조회다. 임베딩 검색은 없다.

## 9. 실험 1 형식과 달라진 점 (옛 1부 9절)

| 실험 1 | 이 초안 | 이유 |
|---|---|---|
| 주체가 이름 문자열 | 엔티티 id | 별칭과 동명이인 처리 |
| 범주 5개 (knowledge 포함) | 4개. knowledge는 출연 기록과 공개 기록으로 | 재현율 25~67%, 부정 지식 미추출 [실험 1] |
| `knownBy`가 사실의 필드 | 추출 힌트로만 받고 저장하지 않음. 대기열의 공개 기록 후보가 됨 | 사용자 결정 (0.2절) |
| `source` 없음 | `source`, `speaker`, `standing` | 실험 1의 스키마 보완 후보, 사용자 결정 (0.2절) |
| 인용 문자열만 | 노드와 본문 내 위치 포함 | 근접 판정(5.5절), 근거 표시 |
| `prev`(이전 값 문자열)로 변경 표시 | 대체할 사실을 번호로 지목. 저장은 `fact.close` + `fact.assert` + `replaces` | 속성 이름 흔들림 대비, 이력 보존. 사용자 결정 (0.2절) |
| 시간 항목 없음 | 노드의 시각 라벨·앞뒤 관계, 사실의 `occurredAt` | 사건 순서와 드러난 순서 분리. 사용자 결정 (0.2절) |
| 스레드 상태 3개 | 4개 (`dropped` 추가) | 작가가 버린 스레드 [제안] |
| 출연진 없음 | 노드마다 `Presence` | 지식 유도 (2.5절) |

## 10. 조사 후보가 붙는 자리 (옛 1부 10절)

사용자 결정(2026-11-15)으로 "사건이 일어난 순서와 드러난 순서의 분리"만 채택해 2.6절에 넣었다. 아래는 넣지 않고 남겨 둔 후보다. 실제 사용에서 문제가 보이면 다시 검토한다.

| 후보 | 출처 | 붙는 자리 | 비용·주의 |
|---|---|---|---|
| 인용 2차 채점. 별도 호출에서 인용과 항목만 보여 주고 뒷받침 정도를 채점한다. 낮으면 검토로 보낸다 | 8-K 근거 기반 추출 [조사·요약] | 5.2절 뒤에 단계 추가, `ReviewReason`에 사유 하나 추가 | 호출이 늘어난다. 그 논문은 추출과 같은 호출에서 매긴 자기 점수가 과신 쪽으로 쏠려 쓸모가 없었다고 한다 |
| 지식 습득 방식 라벨(목격, 전달, 추론) | NarraWorld, OmniToM [조사·요약] | `Disclosure.mode`에 이미 반영 | – |
| 누적 상태 감사. 일정 간격으로 구간을 전체 재추출해 누적 상태와 대조한다 | STAGE의 재귀 갱신 망각 보고 [조사] | 5.1절의 대비책 | 호출이 늘어난다. 간격은 미정 |
| 추출 출력에서 추론 필드를 답 앞에 둔다 | Structure Tax [조사·초록] | 5.1절의 출력 형식 | 실험 1은 추론 필드 유무를 통제하지 않았다 |
| 스레드에 약속된 회수 내용을 기록한다 | Narrative World Model [조사·요약] | `PlotThread`에 필드 하나 | 추출 난도가 오른다 |
| 스레드 상태에 "막힘" 추가 | NarraWorld [조사·요약] | `PlotThread.status` | – |

Narrative World Model은 자체 통제 실험에서 타입 라벨을 지워도 정확도가 떨어지지 않았다고 보고한다. [조사·요약] 스키마를 세분하는 것 자체가 품질을 올린다는 근거는 약하다. 이 초안이 레코드 종류를 작게 유지한 이유다.

## 11. 미검증 가정과 남은 결정 (옛 1부 11절)

### 미검증 가정

| 가정 | 확인 방법 |
|---|---|
| 추출이 쌓은 상태를 입력으로 준 변경분 추출이 여러 단계 뒤에도 유지된다 | 실험 1을 누적 조건으로 다시 돌리기 |
| 출연진 추출이 지식 유도에 쓸 만큼 정확하다 | 실험 1 코퍼스에 출연진 정답 추가 |
| 가까운 uncertain 항목 규칙(5.5절 조건 5)이 전제형 수용을 잡는다 | 실험 1의 C4·N2 출력에 규칙 적용 |
| 중간 편집의 이어 붙이기 규칙(4.3절)이 통한다 | 실험 4 |
| 수백 장면에서 누적 계산이 충분히 빠르다 | 실험 4 |
| 채팅 상태가 대부분 `claim`이어도 프롬프트 구성에 문제가 없다 | 컨텍스트 조립 설계 뒤 확인 |
| 정합 단계의 "같은 값" 판정을 문자 유사도로 할 수 있다 | 실험 1 출력으로 임계값 탐색 |
| 모델이 같은 속성을 같은 `attr` 문자열로 쓴다 | 실험 1의 변경분 출력에서 속성 이름 일치율 확인 |
| 출연진이면 안다는 규칙이 속마음 서술·배경 설명에서 지식을 과하게 주지 않는다 | 실험 1 코퍼스의 knowledge 정답과 대조 |
| 운영용 출처 표지어 목록이 대기열을 불리지 않는다 | 실험 1 출력에 적용해 검토 비율 확인 |
| 재추출 때 같은 연산을 알아보고 이전 결정을 물려줄 수 있다 | 실험 1의 반복 2회 출력으로 일치율 확인 |
| 모델이 시각 라벨과 앞뒤 관계를 정확히 낸다 | 실험 1 코퍼스에 시점 정답 추가 |
| 모델이 값이 바뀐 사실에서 대체할 번호를 빠뜨리지 않는다 | 실험 1의 변경분 조건을 번호 지목 형식으로 다시 돌리기 |
| 프롬프트에 항목이 늘어도 실험 1 수준의 재현율·정밀도가 유지된다 | 위와 같은 재실행에서 함께 확인 |
| 편집 뒤 표시만 한 구간의 어긋남이 감당할 만한 수준이다 | 실험 4 |

### 설정 항목

값은 정하지 않았다(0.2절). 구현하면서 실험 1 출력으로 재어 보고 정한다.

| 항목 | 조절하는 것 | 쓰이는 곳 |
|---|---|---|
| 대기열 상한 | 결정 대기 연산이 몇 개를 넘으면 자동 실행을 멈출지 | 6절 |
| 신규 인물 게이트 | 새 인물을 검토로 보낼지 자동 반영할지 | 5.3절 |
| 스냅샷 간격 | 몇 노드마다 상태 스냅샷을 저장할지 | 4.1절 |
| 인용 최소 길이 | 인용으로 인정하는 최소 글자 수. 실험 1은 4자 | 5.2절 |
| 값 유사도 임계값 | 두 값을 같은 것으로 볼 기준 | 5.4절 |
| 근접 거리 | uncertain 항목과 얼마나 가까우면 함께 의심할지. 실험 1 매처는 20자 | 5.5절 |
| 출처 표지어 목록 | 서술 항목을 검토로 보내는 표지어 | 5.5절 |
| 추출 모델 | 추출에 쓰는 모델. 실험 1의 결론은 저가 모델 | 5.1절 |

### 남은 결정

초안의 결정 7개는 0.2절에 반영했다. bible의 구조화 형식은 6부에서 정했다. 이 문서 범위에서 남은 결정은 없다. 남은 것은 미검증 가정의 확인이다.

### 다른 부에서 넘어온 요구 (2026-11-15 반영)

모두 [제안]인 모양으로 반영했다.

| 출처 | 요구 | 반영한 곳 |
|---|---|---|
| 2부 | 작가가 인물이나 사실에 "항상 포함"을 표시하는 수단 | 2.1절의 `Entity.always`, 2.2절의 `Fact.always`. bible에서 적는 법은 6부 5.1절 |
| 2부 | 작가 설정 사실에 아는 사람의 범위 | 2.2절의 `Fact.audience`, 2.5절의 규칙 1 |
| 2부, 3부 | 추출이 어디까지 끝났는지와 끝났다는 알림 | 8절의 `extractedUpTo`. 알림은 3부 10.5절의 `state.updated` |
| 3부 | 계약의 `introduces`를 엔티티 해석이 참고 | 5.3절 |
| 4부 | 두 노드 사이의 사건과 스레드 변화 조회 | 8절의 `between` |
| 5부 | 채팅은 교환 한 쌍을 호출 하나로 추출 | 5절 |
| 5부 | 입력 노드를 고치면 그 응답의 변경분은 다시 추출 | 4.3절 |
| 6부 | 고정 사실과 바뀔 수 있는 사실을 범주로 가름 | 0.2절, 5.4절, 5.5절의 6번 |
| 6부 | 작가 설정 사실의 필드, 기준 시점, 스냅샷 키의 bible 해시, 설명 문단 조회, bible을 고친 뒤의 대조 | 2.2절, 2.6절, 4.1절, 8절의 `notes`, 6절 |
| 7부 | 스레드가 건드려지지 않은 장면 수 | 새 필드가 없다. `PlotThread.lastTouched`와 경로에서 센다. 기획의 열린 스레드 블록이 쓴다(7부 3.1절) |
| 7부 | 사실 모순 검출의 등급을 정할 때 사실의 권위와 범주를 읽는다 | 새 필드가 없다. `authority`와 범주를 그대로 쓴다. 고정 범주의 작가·승인 사실만 hard 수리의 근거가 된다(7부 7.2절) |

## 12. 다른 구성 요소에 요구하는 것 (옛 1부 12절)

| 구성 요소 | 요구 |
|---|---|
| 노드 트리 (`store`) | 노드는 불변이고 부모를 가진다. revision은 원본 노드를 가리킨다. 본문 내 위치(문자 오프셋)가 안정적이어야 인용 위치를 저장할 수 있다 |
| 생성 루프 (`engine`) | 수용 이벤트를 낸다. 추출은 그 이벤트를 받아 백그라운드에서 돈다. 다음 생성이 추출 완료를 기다릴지는 루프 쪽에서 정한다 |
| 컨텍스트 조립 (`context`) | 8절의 인터페이스로만 읽는다. `claim`은 발화자를 붙여 렌더링한다 |
| 검사·수리 (`checks`) | `authority`가 hard인 사실과의 모순만 수리 대상으로 삼는다. 7부는 여기에 범주 조건을 더했다. 고정 범주(trait, event)의 사실이어야 한다(7부 7.2절) |
| 자동 실행 | 대기열 크기를 정지 조건으로 읽는다 |
| UI | 검토 대기열, 상태 편집기(직접 수정은 `run: "manual"` 변경분으로 기록), 사실의 근거 인용 보기 |

## 13. 다음에 구체화할 것 (옛 1부 13절)

일곱 부를 모두 한 번씩 썼다. 컨텍스트 조립은 2부, 생성 루프는 3부, 메모리는 4부, 채팅 루프는 5부, 파일 저장과 bible 형식은 6부, 찐빠 방어는 7부에 있다.
