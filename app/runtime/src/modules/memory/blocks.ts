// 장기 기억 모듈이 조립에 끼우는 블록. 같은 블록이라도 과업마다 우선순위와 줄이는 방법이 다르다.
// 집필(write): 지난 이야기, 장면 사실, 언급될 인물, 이야기 시점, 설정 재주입. 기획(plan): 현재 상태, 이야기 시점, 지난 이야기.

import { type BlockProvider, factLine, fitLines, inStatic } from "../../core/assemble/assemble.ts";
import type { Id } from "../../core/types.ts";
import { clockBlock, mentionBlock, sceneFacts } from "./facts.ts";
import { reinforceBlock } from "./reinforce.ts";
import { summaryZone } from "./summary.ts";

// ────────────────────────────────────────── 집필

/** 지난 이야기. 계단을 넘으면 체크포인트를 남긴다 (4부 6.2절) */
const writeSummaries: BlockProvider = ({ ctx, window }) => {
  const sum = summaryZone(ctx, window?.id, { persist: true });
  const sumLines = sum.text ? sum.text.split("\n").slice(1) : [];
  return { zone: "slow", role: "user", priority: 3, text: sum.text, fit: fitLines("# 지난 이야기", sumLines), warnings: sum.warnings };
};

const writeSceneFacts: BlockProvider = ({ ctx, contract, window }) => {
  if (!contract) return undefined;
  const sf = sceneFacts(ctx, contract, window?.id);
  const factLines = sf.facts.map((f) => `- ${factLine(ctx.view, f)}`);
  return {
    zone: "volatile", role: "user", priority: 6, facts: sf.facts,
    text: factLines.length ? `# 이 장면에 필요한 사실\n${factLines.join("\n")}` : "", fit: fitLines("# 이 장면에 필요한 사실", factLines, true),
  };
};

const writeMentions: BlockProvider = ({ ctx, contract }) => {
  if (!contract) return undefined;
  const mb = mentionBlock(ctx, contract);
  return { zone: "volatile", role: "user", priority: 5, text: mb.text, facts: mb.facts };
};

const writeClock: BlockProvider = ({ ctx }) => ({ zone: "volatile", role: "user", priority: 4, text: clockBlock(ctx) });

const writeReinforce: BlockProvider = ({ ctx, contract }) =>
  contract ? { zone: "volatile", role: "user", priority: 7, text: reinforceBlock(ctx, contract.cast).text } : undefined;

// ────────────────────────────────────────── 기획

/** 현재 상태 (일부): 직전 장면의 출연진(없으면 주요 인물)의 사실을 인물마다 factsPerEntity개까지 */
const planState: BlockProvider = ({ ctx, window }) => {
  const { view } = ctx;
  const ents = [...view.entities.values()];
  const lastPresence = window ? view.presences.get(window.id) : undefined;
  const focus = new Set(lastPresence?.cast ?? ents.filter((e) => e.major).map((e) => e.id));
  const per = ctx.work.config.budget.factsPerEntity;
  const seen = new Map<Id, number>();
  // static에 이미 실린 주요 인물 설정은 세지 않는다. 세면 특성이 자리를 다 써서 비밀과 상태가 잘린다
  const facts = view.facts.filter((f) => focus.has(f.subject) && !inStatic(ctx, f) && (seen.set(f.subject, (seen.get(f.subject) ?? 0) + 1).get(f.subject)! <= per));
  const factLines = facts.map((f) => `- ${factLine(view, f)}`);
  return { zone: "volatile", role: "user", priority: 5, text: facts.length ? `# 현재 상태 (일부)\n${factLines.join("\n")}` : "", fit: fitLines("# 현재 상태 (일부)", factLines, true) };
};

const planClock: BlockProvider = ({ ctx }) => ({ zone: "volatile", role: "user", priority: 6, text: clockBlock(ctx) });

/** 기획은 체크포인트를 남기지 않는다 */
const planSummaries: BlockProvider = ({ ctx, window }) => {
  const sum = summaryZone(ctx, window?.id);
  return { zone: "slow", role: "user", priority: 3, text: sum.text, warnings: sum.warnings };
};

export const memoryBlocks: { recipe: string; id: string; provide: BlockProvider }[] = [
  { recipe: "write", id: "summaries", provide: writeSummaries },
  { recipe: "write", id: "scene-facts", provide: writeSceneFacts },
  { recipe: "write", id: "mentions", provide: writeMentions },
  { recipe: "write", id: "clock", provide: writeClock },
  { recipe: "write", id: "reinforce", provide: writeReinforce },
  { recipe: "plan", id: "state", provide: planState },
  { recipe: "plan", id: "clock", provide: planClock },
  { recipe: "plan", id: "summaries", provide: planSummaries },
];
