// SIWC 경유 Responses API 백엔드.
// 제약(preview): store:false + stream:true 필수, system 역할 메시지 거부(instructions 사용),
// temperature / top_p / max_output_tokens / previous_response_id 등 미지원.

import { parseSSE } from "../sse.ts";
import {
  LLMError,
  type BackendCapabilities,
  type ChatMessage,
  type GenerateRequest,
  type LLMBackend,
  type ModelInfo,
  type StreamEvent,
} from "../types.ts";
import { getAccessToken } from "./auth.ts";

const API = "https://api.openai.com/v1";

/** 재시도해도 되는 코드. limit_exceeded는 재시도하지 않고 멈춘다. */
const RETRYABLE_CODES = new Set(["subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable"]);

export function toResponsesInput(messages: ChatMessage[]): {
  instructions?: string;
  input: { role: "user" | "assistant"; content: string }[];
} {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content);
  const input = messages
    .filter((m): m is ChatMessage & { role: "user" | "assistant" } => m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content }));
  return { instructions: system.length > 0 ? system.join("\n\n") : undefined, input };
}

export class SiwcBackend implements LLMBackend {
  readonly id = "siwc";
  readonly capabilities: BackendCapabilities = {
    temperature: false,
    maxOutputTokens: false,
    reasoningEffort: true,
    systemPrompt: "instructions",
  };

  constructor(private readonly clientId?: string) {}

  async listModels(): Promise<ModelInfo[]> {
    const { token } = await getAccessToken(this.clientId);
    const res = await fetch(`${API}/models`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw await toError(res);
    const json = (await res.json()) as { models?: { slug: string; display_name?: string; visibility?: string }[] };
    return (json.models ?? [])
      .filter((m) => m.visibility === "list")
      .map((m) => ({ id: m.slug, displayName: m.display_name }));
  }

  async *generate(req: GenerateRequest): AsyncGenerator<StreamEvent> {
    if (req.temperature !== undefined) yield { type: "warning", message: "siwc: temperature 미지원, 무시함" };
    if (req.maxOutputTokens !== undefined) yield { type: "warning", message: "siwc: maxOutputTokens 미지원, 무시함" };

    const { instructions, input } = toResponsesInput(req.messages);
    const body: Record<string, unknown> = { model: req.model, input, store: false, stream: true };
    if (instructions) body.instructions = instructions;
    if (req.reasoningEffort) body.reasoning = { effort: req.reasoningEffort };

    const { token } = await getAccessToken(this.clientId);
    const res = await fetch(`${API}/responses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: req.signal,
    });
    if (!res.ok || !res.body) throw await toError(res);
    const requestId = res.headers.get("x-request-id") ?? undefined;

    for await (const msg of parseSSE(res.body)) {
      let ev: any;
      try {
        ev = JSON.parse(msg.data);
      } catch {
        continue;
      }
      switch (ev.type) {
        case "response.output_text.delta":
          if (typeof ev.delta === "string" && ev.delta) yield { type: "text", delta: ev.delta };
          break;
        case "response.completed":
          yield { type: "done", finishReason: "complete", usage: usageOf(ev.response) };
          return;
        case "response.incomplete":
          yield {
            type: "done",
            finishReason: "incomplete",
            detail: ev.response?.incomplete_details?.reason,
            usage: usageOf(ev.response),
          };
          return;
        case "response.failed": {
          const err = ev.response?.error ?? {};
          throw failure(err.code, err.message, err.param, requestId);
        }
        case "error":
          throw failure(ev.code ?? ev.error?.code, ev.message ?? ev.error?.message, ev.param, requestId);
      }
    }
    // 종료 이벤트 없이 끊긴 스트림은 성공으로 보지 않는다
    throw new LLMError("stream ended without response.completed", { backend: this.id, requestId, retryable: true });
  }
}

function usageOf(response: any) {
  const u = response?.usage;
  return u ? { inputTokens: u.input_tokens, outputTokens: u.output_tokens, cachedTokens: u.input_tokens_details?.cached_tokens } : undefined;
}

function failure(code?: string, message?: string, param?: string, requestId?: string): LLMError {
  return new LLMError(`${code ?? "response_failed"}: ${message ?? ""}`.trim(), {
    backend: "siwc",
    code,
    param,
    requestId,
    retryable: code ? RETRYABLE_CODES.has(code) : true,
  });
}

async function toError(res: Response): Promise<LLMError> {
  const requestId = res.headers.get("x-request-id") ?? undefined;
  const text = await res.text().catch(() => "");
  let code: string | undefined;
  let param: string | undefined;
  let message = text.slice(0, 500);
  try {
    const j = JSON.parse(text);
    if (j.error) {
      code = j.error.code ?? undefined;
      param = j.error.param ?? undefined;
      message = j.error.message ?? message;
    } else if (j.detail) {
      // 스트림 시작 전 admission 오류는 {detail} 형태일 수 있다 (진단용 텍스트)
      message = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    }
  } catch {}
  const retryable = code ? RETRYABLE_CODES.has(code) : res.status === 503 || res.status >= 500;
  return new LLMError(`HTTP ${res.status}${code ? ` ${code}` : ""}: ${message}`, {
    backend: "siwc",
    status: res.status,
    code,
    param,
    requestId,
    retryable,
  });
}
