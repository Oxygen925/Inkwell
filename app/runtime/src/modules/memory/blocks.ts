// 장기 기억 모듈이 조립에 끼우는 블록. 같은 블록이라도 과업마다 우선순위와 줄이는 방법이 다르다.
// 집필(write): 지난 이야기, 장면 사실, 언급될 인물, 이야기 시점, 설정 재주입. 기획(plan): 현재 상태, 이야기 시점, 지난 이야기.

import { type BlockProvider, factLine, fitLines, inStatic } from "../../core/assemble/assemble.ts";
import type { ExtraEntry } from "../../core/kernel/state.ts";
import type { Id } from "../../core/types.ts";
import { clockBlock, mentionBlock, sceneFacts } from "./facts.ts";
import { reinforceBlock } from "./reinforce.ts";
import { extras } from "./state.ts";
import { summaryZone } from "./summary.ts";

// ────────────────────────────────────────── 집필

/** 지난 이야기. 계단을 넘으면 체크포인트를 남긴다 (4부 6.2절) */
const writeSummaries: BlockProvider = ({ ctx, window }) => {
  const sum = summaryZone(ctx, window?.id, { persist: true });
  const sumLines = sum.text ? sum.text.split("\n").slice(1) : [];
  return { zone: "slow", role: "user", priority: 3, text: sum.text, fit: fitLines("# 지난 이야기", sumLines), warnings: sum.warnings };
};

const SCENE_FACTS_HEAD = "# 배경 참고 사실 (설정 충돌 방지용 — 본문에 나열하거나 해설하지 않는다)";

const writeSceneFacts: BlockProvider = ({ ctx, contract, window }) => {
  if (!contract) return undefined;
  const sf = sceneFacts(ctx, contract, window?.id);
  const factLines = sf.facts.map((f) => `- ${factLine(ctx.view, f)}`);
  return {
    zone: "volatile", role: "user", priority: 6, facts: sf.facts,
    text: factLines.length ? `${SCENE_FACTS_HEAD}\n${factLines.join("\n")}` : "", fit: fitLines(SCENE_FACTS_HEAD, factLines, true),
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

/** 아웃라인 갱신에는 방금 닫힌 장의 장면까지 모두 싣는다(원문 창이 없다). 이 호출의 주 입력이라 우선순위를 높게 둔다 */
const updateSummaries: BlockProvider = ({ ctx }) => {
  const sum = summaryZone(ctx);
  return { zone: "slow", role: "user", priority: 9, text: sum.text, warnings: sum.warnings };
};

/** 기획에 줄마다 싣는 엑스트라 수. 넘으면 나머지는 이름만 싣는다 (이름은 cast 검증과 겹치는 이름 막기에 필요하다) */
export const EXTRAS_PLAN_MAX = 20;

/** 엑스트라 명부 (2026-11-25 사용자 결정): 주요 인물과 따로, 누구인지와 언제 나왔는지를 한 줄씩 */
const planExtras: BlockProvider = ({ ctx }) => {
  const list = extras(ctx.view, ctx.path);
  const where = (e: ExtraEntry) =>
    !e.count ? "나온 적 없음. 언급만 됨" : e.count === 1 ? `1번 나옴. 장면 ${e.first!.scene}` : `${e.count}번 나옴. 처음 장면 ${e.first!.scene}, 마지막 장면 ${e.last!.scene}`;
  const lines = list.slice(0, EXTRAS_PLAN_MAX).map((e) => `- ${e.entity.name}${e.entity.aliases.length ? ` (별칭 ${e.entity.aliases.join("/")})` : ""}: ${e.entity.role ?? "역할 기록 없음"} (${where(e)})`);
  const rest = list.slice(EXTRAS_PLAN_MAX).map((e) => e.entity.name);
  if (rest.length) lines.push(`- 그 밖의 엑스트라 ${rest.length}명: ${rest.join(", ")}`);
  return {
    zone: "volatile", role: "user", priority: 10, required: true,
    text: lines.length ? `# 엑스트라 명부 (작품 설정에 없이 본문에서 생긴 인물. 다시 나오면 같은 사람으로 이어 쓰고, 이름을 그대로 cast나 mentions에 적는다)\n${lines.join("\n")}` : "",
  };
};

export const memoryBlocks: { recipe: string; id: string; provide: BlockProvider }[] = [
  { recipe: "write", id: "summaries", provide: writeSummaries },
  { recipe: "write", id: "scene-facts", provide: writeSceneFacts },
  { recipe: "write", id: "mentions", provide: writeMentions },
  { recipe: "write", id: "clock", provide: writeClock },
  { recipe: "write", id: "reinforce", provide: writeReinforce },
  { recipe: "plan", id: "extras", provide: planExtras },
  { recipe: "plan", id: "state", provide: planState },
  { recipe: "plan", id: "clock", provide: planClock },
  { recipe: "plan", id: "summaries", provide: planSummaries },
  // 아웃라인 갱신(플롯 모듈의 과업): 주요 인물의 현재 상태와 지난 이야기 전체
  { recipe: "outline-update", id: "state", provide: planState },
  { recipe: "outline-update", id: "summaries", provide: updateSummaries },
];
