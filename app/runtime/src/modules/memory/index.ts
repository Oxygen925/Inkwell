// 장기 기억 모듈. 서사 상태 계산, 추출, 요약, 상태에서 사실 고르기, 설정 재주입, 따라잡기를 맡는다.

import type { HarnessModule } from "../../core/kernel/module.ts";
import { memoryBlocks } from "./blocks.ts";
import { catchUp, updateAfterAccept } from "./catchup.ts";
import { noteDrift } from "./reinforce.ts";
import { stateApi } from "./state.ts";
import { chapterSummary } from "./summary.ts";

export const memory: HarnessModule = {
  id: "memory",
  state: stateApi,
  blocks: memoryBlocks,
  hooks: {
    // 경로에서 추출이나 요약이 빠진 노드를 채우고, 마무리가 빠진 챕터를 마무리한다
    catchUp: (lc) => catchUp(lc.work, lc.bible, lc.caller, lc.run, lc.opts, lc.step, lc.closeChapter),
    // 말투가 벗어난 인물을 적어 둔다 (설정 재주입)
    accepted: noteDrift,
    // 추출과 장면 요약
    afterAccept: (lc, { node, contract }) => updateAfterAccept(lc.work, lc.bible, lc.caller, lc.run, node, contract, lc.opts, lc.step),
    // 챕터 요약
    chapterClosed: (lc, node, bible) => chapterSummary(lc.work, bible(), lc.caller, lc.run, node, lc.opts, lc.step),
  },
};
