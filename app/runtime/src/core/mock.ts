// 가짜 백엔드. 과업 줄("과업: write" 등)을 보고 정해진 응답을 돌려준다. 테스트와 구조 확인용.

import type { BackendCapabilities, GenerateRequest, LLMBackend, ModelInfo, StreamEvent } from "../llm/types.ts";
import { WRITING_RULES } from "./style/rules-prose.ts";

export const MOCK_SCENE = `새벽 다섯 시, 갈매기섬 등대의 회전등이 꺼졌다. 한서윤은 아버지의 일지를 품에 안고 계단을 내려왔다. 심장이 쿵쾅거렸다.

포구에는 강도현이 먼저 와 있었다. 도현은 해경 부표 관리 기록부를 복사한 종이를 내밀었다. [[강도현>한서윤]] "7번 부표는 섬 북쪽 암초 근처야. 지금은 쓰지 않는 부표래."

[[한서윤>강도현]] "그럼 아버지는 왜 거기를 적어 두셨을까요?"

도현은 대답하지 않고 바다 쪽을 바라보았다. 안개 너머로 부표의 윤곽이 희미하게 보여졌다.`;

export const MOCK_CONTINUE = `

두 사람은 도현의 작은 배에 올랐다. 서윤은 뱃전을 붙잡고 북쪽 암초를 바라보았다. 물결이 거칠어질수록 부표는 조금씩 가까워졌다. 부표 옆구리에는 누군가 긁어 놓은 숫자가 있었다. 서윤은 그 숫자를 일지 마지막 장의 글씨와 견주어 보았다. [[한서윤>혼잣말]] "같은 글씨야."`;

/** 문체 실험(core/style/lab.ts)이 기본 집필 원칙을 바꿔 끼운 집필 호출에 내는 글. 두 변형의 글이 화면에서 구별되게 한다 */
export const MOCK_VARIANT = `회전등은 새벽 다섯 시에 꺼졌다. 한서윤은 일지를 겨드랑이에 끼고 계단을 내려갔다.

강도현은 포구에 먼저 나와 있었다. 그가 복사한 종이 한 장을 건넸다. [[강도현>한서윤]] "7번 부표, 북쪽 암초 옆이야. 지금은 안 쓴대."

[[한서윤>강도현]] "아버지는 왜 거길 적어 두셨을까요?"

도현은 말없이 배의 밧줄을 풀었다. 부표 옆구리에는 긁어 새긴 숫자가 있었다. 일지 마지막 장의 글씨와 같았다.`;

/** UI 확인용: 조각 사이 지연 (HARNESS_MOCK_DELAY 환경 변수, 밀리초) */
const MOCK_DELAY_MS = Number(process.env.HARNESS_MOCK_DELAY ?? 0);

/** 테스트가 과업별 응답을 바꿔 끼운다 */
export const mockScript: Partial<Record<string, (req: GenerateRequest) => string>> = {};

/** 테스트가 과업별 끝맺음을 바꿔 끼운다 (응답이 잘린 경우를 만들 때) */
export const mockFinish: Partial<Record<string, (req: GenerateRequest) => "complete" | "incomplete">> = {};

/** 모듈이 끼우는 응답. 자기 과업이면 응답을 내고, 아니면 undefined를 낸다 */
export type MockResponder = (task: string, req: GenerateRequest) => string | undefined;
export const mockResponders: MockResponder[] = [];

const lastContent = (req: GenerateRequest) => req.messages[req.messages.length - 1]?.content ?? "";

function reply(task: string, req: GenerateRequest): string {
  const scripted = mockScript[task];
  if (scripted) return scripted(req);
  for (const r of mockResponders) {
    const text = r(task, req);
    if (text !== undefined) return text;
  }
  switch (task) {
    case "plan":
      return JSON.stringify({
        gist: "서윤과 도현이 새벽에 7번 부표를 확인하러 간다.",
        cast: ["한서윤", "강도현"],
        pov: "한서윤",
        location: "갈매기섬 등대",
        mentions: ["한정호", "없는사람"],
        introduces: [],
        threads: lastContent(req).includes("- [t1]") ? ["t1", "t9"] : [],
        time: { relation: "later", label: "다음 날 새벽" },
        must: ["서윤과 도현이 7번 부표의 위치를 확인한다"],
        scenario: [
          "서윤이 새벽에 아버지의 일지를 들고 등대를 내려온다",
          "포구에서 기다리던 도현이 부표 관리 기록부 사본을 건넨다",
          "도현이 7번 부표의 위치와 지금은 쓰지 않는다는 사실을 알려 준다",
          "서윤이 아버지가 왜 그 부표를 적어 두었는지 묻고, 도현은 대답하지 않는다",
          "두 사람이 도현의 배를 타고 부표로 가고, 서윤이 부표에 긁힌 숫자가 일지의 글씨와 같다는 것을 알아본다",
        ],
        mustNot: ["아버지의 행방이 밝혀진다"],
        // 아웃라인에서 번호가 붙은 첫 항목을 맡는다. 계약에 covers를 묻지 않은 호출(고쳐 쓰기, 다시 쓰기)에서는 내지 않는다
        ...(lastContent(req).includes('"covers"') ? { covers: [lastContent(req).match(/^- \[(o\d+)\]/m)?.[1]].filter(Boolean) } : {}),
        closesChapter: false,
      });
    case "write":
      // 장면 전체를 한 번에 낸다 (추출과 검수의 인용이 뒤쪽 문단에도 있다). 이어 쓰기는 잘린 응답에서만 돈다
      return lastContent(req).includes(WRITING_RULES) ? MOCK_SCENE + MOCK_CONTINUE : MOCK_VARIANT;
    case "continue":
      return MOCK_CONTINUE;
    case "review":
      return JSON.stringify({
        must: [{ id: "m1", status: "done", quote: "7번 부표는 섬 북쪽 암초 근처야" }],
        findings: [],
      });
    case "rewrite": {
      const last = req.messages[req.messages.length - 1]?.content ?? "";
      const para = last.match(/# 고칠 문단\n([\s\S]*?)\n\n# 문제/)?.[1] ?? "";
      return para.replace(/심장이 쿵쾅거렸다/g, "가슴이 뛰었다").replace(/보여졌다/g, "보였다");
    }
    case "polish": {
      const last = req.messages[req.messages.length - 1]?.content ?? "";
      const draft = last.match(/# 초안\n([\s\S]*?)\n\n# 과업/)?.[1] ?? "";
      return draft
        .replace(/심장이 쿵쾅거렸다/g, "숨이 가빠졌다")
        .replace(/보여졌다/g, "보였다")
        .replace(/입꼬리가 올라갔다/g, "웃음이 번졌다")
        .replace(/인 셈이었다/g, "이었다");
    }
    case "extract":
      return JSON.stringify({
        entities: [],
        facts: [
          { subject: "한서윤", attr: "현재 위치", value: "섬 북쪽 암초 근처 배 위", category: "state", replaces: null, quote: "두 사람은 도현의 작은 배에 올랐다" },
          { subject: "강도현", attr: "7번 부표 정보", value: "섬 북쪽 암초 근처, 지금은 쓰지 않음", category: "event", replaces: null, quote: "7번 부표는 섬 북쪽 암초 근처야" },
        ],
        presence: { cast: ["한서윤", "강도현"], location: "갈매기섬 등대" },
        threads: lastContent(req).includes("- [t1]")
          ? [{ ref: "t1", status: "advanced", quote: "그럼 아버지는 왜 거기를 적어 두셨을까요?" }]
          : [{ ref: null, description: "아버지가 일지에 7번 부표를 적어 둔 이유", status: "open", quote: "그럼 아버지는 왜 거기를 적어 두셨을까요?" }],
        time: { label: "다음 날 새벽", relation: "later", quote: "새벽 다섯 시, 갈매기섬 등대의 회전등이 꺼졌다" },
      });
    case "chapter":
      return "서윤과 도현은 7번 부표의 위치를 확인하고 배를 타고 부표에 다가갔다.";
    case "judge":
      return JSON.stringify({
        findings: [{ rule: "style.judge.rhythm", quote: "도현은 대답하지 않고 바다 쪽을 바라보았다", message: "문장 끝맺음이 단조롭다" }],
      });
    case "summarize":
      return "서윤과 도현은 새벽에 포구에서 만나 해경 부표 관리 기록부로 7번 부표의 위치를 확인했다. 부표는 섬 북쪽 암초 근처에 있었다.";
    default:
      return "";
  }
}

export class MockBackend implements LLMBackend {
  readonly id = "mock";
  readonly capabilities: BackendCapabilities = { temperature: false, maxOutputTokens: false, reasoningEffort: true, systemPrompt: "message" };

  async listModels(): Promise<ModelInfo[]> {
    return [{ id: "mock" }];
  }

  async *generate(req: GenerateRequest): AsyncIterable<StreamEvent> {
    const last = req.messages[req.messages.length - 1]?.content ?? "";
    const task = last.match(/과업:\s*(\w+)/)?.[1] ?? "";
    const text = reply(task, req);
    for (let i = 0; i < text.length; i += 40) {
      if (req.signal?.aborted) throw new Error("aborted");
      if (MOCK_DELAY_MS) await Bun.sleep(MOCK_DELAY_MS);
      yield { type: "text", delta: text.slice(i, i + 40) };
    }
    yield { type: "done", finishReason: mockFinish[task]?.(req) ?? "complete", usage: { inputTokens: Math.round(req.messages.reduce((s, m) => s + m.content.length, 0) / 2), outputTokens: Math.round(text.length / 2) } };
  }
}
