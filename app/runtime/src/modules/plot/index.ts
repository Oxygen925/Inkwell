// 플롯 작성 모듈. 기획(장면 계약 만들기), 아웃라인, 이야기 줄기, 작품 초안 만들기를 맡는다.

import type { HarnessModule } from "../../core/kernel/module.ts";
import { mockDraft } from "./mock-draft.ts";
import { PLAN_ORDER, planner } from "./plan.ts";
import { threadBlock, warnIdleThreads } from "./threads.ts";

export const plot: HarnessModule = {
  id: "plot",
  recipes: { plan: PLAN_ORDER },
  planner,
  mock: mockDraft,
  hooks: {
    // 오래 그대로인 줄기를 알린다
    sceneDone: (lc) => warnIdleThreads(lc.work, lc.bible, lc.opts.log),
  },
  blocks: [
    // 집필에는 계약이 움직이기로 한 줄기만 싣는다
    { recipe: "write", id: "threads", provide: ({ ctx, contract }) => ({ zone: "volatile", role: "user", priority: 4, text: threadBlock(ctx, contract?.threads?.move ?? []) }) },
  ],
};
