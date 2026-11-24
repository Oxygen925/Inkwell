// 이야기 줄기. 조립에 싣는 열린 줄기와, 오래 그대로인 줄기의 경고.

import type { Ctx } from "../../core/assemble/assemble.ts";
import type { Bible } from "../../core/bible.ts";
import type { Work } from "../../core/store.ts";
import type { Id } from "../../core/types.ts";
import { computeState, openThreads, threadIdle, threadRefs } from "../../core/kernel/state.ts";

/** 열린 줄기. 기획은 모두, 집필은 계약이 움직일 줄기만 */
export function threadBlock(ctx: Ctx, only?: Id[]): string {
  const warn = ctx.work.config.threads.idleWarn;
  const list = threadRefs(ctx.view).filter((t) => (t.thread.status === "open" || t.thread.status === "advanced") && (!only || only.includes(t.thread.id)));
  if (!list.length) return "";
  return `# ${only ? "이 장면에서 움직일 줄기" : "열린 이야기 줄기"}\n${list
    .map((t) => {
      const idle = threadIdle(ctx.path, t.thread);
      return `- [${t.ref}] ${t.thread.description}${t.thread.status === "advanced" ? " (진행 중)" : ""}${!only && idle >= warn ? ` · ${idle}장면째 그대로` : ""}`;
    })
    .join("\n")}`;
}

export function warnIdleThreads(work: Work, bible: Bible, log: (l: string) => void) {
  const path = work.path();
  const view = computeState(work, bible, path);
  const scenes = path.filter((n) => n.body);
  for (const t of openThreads(view)) {
    const i = scenes.findIndex((n) => n.id === t.lastTouched);
    const idle = i < 0 ? 0 : scenes.length - 1 - i;
    if (idle >= work.config.threads.idleAlert) log(`  줄기 경고: '${t.description}'가 ${idle}장면째 그대로입니다`);
  }
}
