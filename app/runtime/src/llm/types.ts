// 백엔드 공통 인터페이스. 하네스의 다른 계층은 이 타입만 본다.

export type Role = "system" | "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

export interface GenerateRequest {
  model: string;
  messages: ChatMessage[];
  /** 백엔드가 지원하지 않으면 무시되고 warnings에 기록된다. */
  temperature?: number;
  /** 백엔드가 지원하지 않으면 무시되고 warnings에 기록된다. */
  maxOutputTokens?: number;
  /** 추론 강도. 생략하면 모델 기본값 */
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
}

export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  /** 입력 가운데 프롬프트 캐시에서 읽은 토큰. 백엔드가 알려 줄 때만 */
  cachedTokens?: number;
}

/** 정상 종료(complete), 길이 등으로 잘림(incomplete) 두 가지만 성공 종료로 본다. */
export type FinishReason = "complete" | "incomplete";

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "warning"; message: string }
  | { type: "done"; finishReason: FinishReason; detail?: string; usage?: Usage };

/** 모델/백엔드가 무엇을 받아 주는지. 계획서 ⑦ ModelProfile의 최소형. */
export interface BackendCapabilities {
  temperature: boolean;
  maxOutputTokens: boolean;
  reasoningEffort: boolean;
  /** system 지시를 어디로 보내는가 */
  systemPrompt: "message" | "instructions";
}

export interface ModelInfo {
  id: string;
  displayName?: string;
}

export interface LLMBackend {
  readonly id: string;
  readonly capabilities: BackendCapabilities;
  listModels(): Promise<ModelInfo[]>;
  /** 스트림은 반드시 done 이벤트로 끝난다. 실패는 LLMError로 throw. */
  generate(req: GenerateRequest): AsyncIterable<StreamEvent>;
}

export class LLMError extends Error {
  constructor(
    message: string,
    readonly info: {
      backend: string;
      status?: number;
      code?: string;
      param?: string;
      requestId?: string;
      /** 같은 요청을 재시도해도 되는가 */
      retryable: boolean;
    },
  ) {
    super(message);
    this.name = "LLMError";
  }
}

/** 스트림을 끝까지 소비해 텍스트와 종료 정보를 모은다. */
export async function collect(stream: AsyncIterable<StreamEvent>) {
  let text = "";
  const warnings: string[] = [];
  let done: Extract<StreamEvent, { type: "done" }> | undefined;
  for await (const ev of stream) {
    if (ev.type === "text") text += ev.delta;
    else if (ev.type === "warning") warnings.push(ev.message);
    else done = ev;
  }
  if (!done) throw new Error("stream ended without done event");
  return { text, warnings, finishReason: done.finishReason, detail: done.detail, usage: done.usage };
}
