// 장기 기억 모듈. 서사 상태 계산, 추출, 요약, 상태에서 사실 고르기, 설정 재주입, 따라잡기를 맡는다.

import type { HarnessModule } from "../../core/kernel/module.ts";
import { memoryBlocks } from "./blocks.ts";
import { stateApi } from "./state.ts";

export const memory: HarnessModule = {
  id: "memory",
  state: stateApi,
  blocks: memoryBlocks,
};
