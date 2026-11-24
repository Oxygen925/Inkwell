// 백엔드 생성 진입점. 실험 코드는 여기서 백엔드를 얻는다.

import { CompatBackend } from "./compat.ts";
import { SiwcBackend } from "./siwc/backend.ts";
import type { LLMBackend } from "./types.ts";

export * from "./types.ts";
export { CompatBackend } from "./compat.ts";
export { SiwcBackend } from "./siwc/backend.ts";

export type BackendName = "siwc" | "openrouter";

export function createBackend(name: BackendName): LLMBackend {
  if (name === "siwc") return new SiwcBackend();
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY 환경 변수가 없습니다");
  return new CompatBackend({
    id: "openrouter",
    baseURL: process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
    apiKey,
    extraHeaders: { "X-Title": "Risu Harness Lab" },
  });
}
