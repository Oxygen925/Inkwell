// 플롯 작성 모듈. 기획(장면 계약 만들기), 아웃라인(진도와 갱신), 이야기 줄기, 작품 초안 만들기를 맡는다.

import type { HarnessModule } from "../../core/kernel/module.ts";
import type { MockResponder } from "../../core/mock.ts";
import { mockDraft } from "./mock-draft.ts";
import { catchUpOutline, OUTLINE_UPDATE_ORDER, updateOutline } from "./outline-update.ts";
import { PLAN_ORDER, planner } from "./plan.ts";
import { threadBlock, warnIdleThreads } from "./threads.ts";

/** mock 응답: 초안 과업과, 아웃라인 갱신(고칠 것이 없다고 답한다) */
const mock: MockResponder = (task, req) => (task === "outline" ? JSON.stringify({ changes: [], dropped: [], warnings: [] }) : mockDraft(task, req));

export const plot: HarnessModule = {
  id: "plot",
  recipes: { plan: PLAN_ORDER, "outline-update": OUTLINE_UPDATE_ORDER },
  planner,
  mock,
  hooks: {
    // 챕터를 닫은 갱신 호출이 끊겼으면 여기서 다시 돌린다 (장기 기억의 따라잡기 뒤에 돈다)
    catchUp: catchUpOutline,
    // 챕터가 닫히면 뒤 장의 아웃라인을 지금까지의 이야기에 맞춘다 (장기 기억의 챕터 요약 뒤에 돈다)
    chapterClosed: (lc, node, bible) => updateOutline(lc, node, bible()),
    // 오래 그대로인 줄기를 알린다
    sceneDone: (lc) => warnIdleThreads(lc.work, lc.bible, lc.opts.log),
  },
  blocks: [
    // 집필에는 계약이 움직이기로 한 줄기만 싣는다
    { recipe: "write", id: "threads", provide: ({ ctx, contract }) => ({ zone: "volatile", role: "user", priority: 4, text: threadBlock(ctx, contract?.threads?.move ?? []) }) },
  ],
};
