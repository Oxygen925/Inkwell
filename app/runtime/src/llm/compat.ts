// OpenAI 호환 chat-completions 백엔드 (OpenRouter 등).

import { parseSSE } from "./sse.ts";
import {
  LLMError,
  type BackendCapabilities,
  type GenerateRequest,
  type LLMBackend,
  type ModelInfo,
  type StreamEvent,
} from "./types.ts";

export interface CompatOptions {
  id?: string;
  baseURL: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
}

export class CompatBackend implements LLMBackend {
  readonly id: string;
  readonly capabilities: BackendCapabilities = {
    temperature: true,
    maxOutputTokens: true,
    reasoningEffort: true,
    systemPrompt: "message",
  };

  constructor(private readonly opts: CompatOptions) {
    this.id = opts.id ?? "compat";
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.opts.apiKey}`,
      "Content-Type": "application/json",
      ...this.opts.extraHeaders,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    const res = await fetch(`${this.opts.baseURL}/models`, { headers: this.headers() });
    if (!res.ok) throw await toError(this.id, res);
    const json = (await res.json()) as { data?: { id: string; name?: string }[] };
    return (json.data ?? []).map((m) => ({ id: m.id, displayName: m.name }));
  }

  async *generate(req: GenerateRequest): AsyncGenerator<StreamEvent> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.maxOutputTokens !== undefined) body.max_tokens = req.maxOutputTokens;
    // OpenRouter 통합 형식. 모델이 지원하지 않으면 OpenRouter가 무시한다
    if (req.reasoningEffort) body.reasoning = { effort: req.reasoningEffort };

    const res = await fetch(`${this.opts.baseURL}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: req.signal,
    });
    if (!res.ok || !res.body) throw await toError(this.id, res);

    let finish: string | null = null;
    let usage: { inputTokens?: number; outputTokens?: number; cachedTokens?: number } | undefined;

    for await (const msg of parseSSE(res.body)) {
      if (msg.data === "[DONE]") break;
      let chunk: any;
      try {
        chunk = JSON.parse(msg.data);
      } catch {
        continue;
      }
      if (chunk.error) {
        throw new LLMError(String(chunk.error.message ?? "stream error"), {
          backend: this.id,
          code: chunk.error.code != null ? String(chunk.error.code) : undefined,
          retryable: false,
        });
      }
      const choice = chunk.choices?.[0];
      const delta = choice?.delta?.content;
      if (typeof delta === "string" && delta.length > 0) yield { type: "text", delta };
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (chunk.usage) {
        usage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens, cachedTokens: chunk.usage.prompt_tokens_details?.cached_tokens };
      }
    }

    if (finish === null) {
      throw new LLMError("stream ended without finish_reason", { backend: this.id, retryable: true });
    }
    yield {
      type: "done",
      finishReason: finish === "stop" ? "complete" : "incomplete",
      detail: finish,
      usage,
    };
  }
}

async function toError(backend: string, res: Response): Promise<LLMError> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 500);
  let code: string | undefined;
  try {
    const j = JSON.parse(text);
    message = j.error?.message ?? message;
    code = j.error?.code != null ? String(j.error.code) : undefined;
  } catch {}
  return new LLMError(`${res.status} ${message}`, {
    backend,
    status: res.status,
    code,
    retryable: res.status === 429 || res.status >= 500,
  });
}
