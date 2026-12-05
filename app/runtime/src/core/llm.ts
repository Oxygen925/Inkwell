// LLM 호출 래퍼. 역할별 모델을 고르고, 모든 호출을 runs/<실행>/calls.jsonl에 남기고, 예산과 백엔드 한도를 지킨다.
// 컨텍스트 한도 초과로 거절되면 예산을 20% 줄여 다시 조립하고 한 번만 다시 부른다 (2부 6.5절). 플랜 한도(429)와는 따로 다룬다.

import { createBackend, LLMError, type LLMBackend } from "../llm/index.ts";
import type { Usage } from "../llm/types.ts";
import type { Assembled } from "./assemble/assemble.ts";
import { MockBackend } from "./mock.ts";
import type { CallRecord, DraftRole, PolishRole, Role, RoleModel, RunRecord, StopReason } from "./types.ts";
import { appendJsonl, newId, nowIso } from "./util.ts";

export class StopError extends Error {
  constructor(readonly reason: StopReason, message: string) {
    super(message);
  }
}

export interface LLMResult {
  text: string;
  finish: "complete" | "incomplete";
  callId: string;
}

/** 컨텍스트 한도 초과 (OpenAI: context_length_exceeded) */
export function isOverflow(e: unknown): boolean {
  if (!(e instanceof LLMError)) return false;
  if (e.info.code === "context_length_exceeded") return true;
  return /context[_ ]length|maximum context|context window|too many tokens|prompt is too long/i.test(e.message);
}

export const OVERFLOW_SHRINK = 0.8;

export class Caller {
  private backends = new Map<string, LLMBackend>();

  constructor(
    private readonly runDir: string,
    private readonly run: RunRecord,
    private readonly models: Partial<Record<Role | DraftRole | PolishRole, RoleModel>>,
    private readonly maxCalls: number,
    private readonly bibleHash: () => string,
    private readonly signal?: AbortSignal,
    /** 사용량 보고 (글자당 토큰 보정용). chars는 보낸 메시지의 글자 수 */
    private readonly onUsage?: (usage: Usage | undefined, chars: number, backend: string) => void,
  ) {}

  private backend(name: RoleModel["backend"]): LLMBackend {
    let b = this.backends.get(name);
    if (!b) {
      b = name === "mock" ? new MockBackend() : createBackend(name);
      this.backends.set(name, b);
    }
    return b;
  }

  async call(role: Role | DraftRole | PolishRole, recipe: string, asm: Assembled, onDelta?: (d: string) => void): Promise<LLMResult> {
    try {
      return await this.once(role, recipe, asm, onDelta);
    } catch (e) {
      if (!isOverflow(e)) throw e;
      if (!asm.reassemble) throw new StopError("overflow", `컨텍스트 한도를 넘었고 다시 조립할 수 없습니다: ${e instanceof Error ? e.message : e}`);
      const smaller = asm.reassemble(OVERFLOW_SHRINK);
      try {
        return await this.once(role, `${recipe}-shrunk`, smaller, onDelta);
      } catch (e2) {
        if (isOverflow(e2)) throw new StopError("overflow", `예산을 줄여 다시 조립했지만 컨텍스트 한도를 넘었습니다: ${e2 instanceof Error ? e2.message : e2}`);
        throw e2;
      }
    }
  }

  private async once(role: Role | DraftRole | PolishRole, recipe: string, asm: Assembled, onDelta?: (d: string) => void): Promise<LLMResult> {
    if (this.signal?.aborted) throw new StopError("user", "사용자가 멈췄습니다");
    if (this.run.spent.calls >= this.maxCalls) throw new StopError("budget", `LLM 호출 상한 ${this.maxCalls}에 닿았습니다`);
    const m = this.models[role];
    if (!m) throw new Error(`역할 ${role}의 모델 설정이 없습니다`);
    const rec: CallRecord = {
      id: newId("call"),
      run: this.run.id,
      recipe,
      backend: m.backend,
      model: m.model,
      effort: m.effort,
      messages: asm.messages,
      output: "",
      finish: "error",
      assembly: asm.assembly,
      bible: this.bibleHash(),
      started: nowIso(),
      ended: "",
    };
    const t0 = Date.now();
    this.run.spent.calls++;
    try {
      let finish: "complete" | "incomplete" = "complete";
      for await (const ev of this.backend(m.backend).generate({ model: m.model, reasoningEffort: m.effort, messages: asm.messages, signal: this.signal })) {
        if (ev.type === "text") {
          rec.output += ev.delta;
          onDelta?.(ev.delta);
        } else if (ev.type === "done") {
          finish = ev.finishReason;
          rec.usage = ev.usage;
        }
      }
      rec.finish = finish;
      this.run.spent.inputTokens += rec.usage?.inputTokens ?? 0;
      this.run.spent.outputTokens += rec.usage?.outputTokens ?? 0;
      if (rec.usage?.cachedTokens !== undefined) this.run.spent.cachedTokens = (this.run.spent.cachedTokens ?? 0) + rec.usage.cachedTokens;
      this.onUsage?.(rec.usage, asm.messages.reduce((s, x) => s + x.content.length, 0), m.backend);
      return { text: rec.output, finish, callId: rec.id };
    } catch (e) {
      rec.error = e instanceof Error ? e.message : String(e);
      // SIWC 플랜 한도는 재시도하지 않고 멈춘다 (3부 10.2절)
      if (e instanceof LLMError && (e.info.code === "subscription_sharing_usage_limit_exceeded" || e.info.status === 429))
        throw new StopError("backend-limit", rec.error);
      if (this.signal?.aborted) {
        rec.finish = "aborted";
        throw new StopError("user", "사용자가 멈췄습니다");
      }
      throw e;
    } finally {
      rec.ended = nowIso();
      this.run.spent.ms += Date.now() - t0;
      appendJsonl(`${this.runDir}/calls.jsonl`, rec);
    }
  }
}
