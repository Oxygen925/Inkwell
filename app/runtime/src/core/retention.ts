// 보존 기간 (6부 6절). 최근 N개 실행만 호출 전문(messages, output)과 초안 출력을 남긴다.
// 메타데이터(모델, 사용량, 조립 기록, 시간)는 남긴다. 한 번 지운 실행은 run.json의 pruned로 다시 보지 않는다.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Work } from "./store.ts";
import type { CallRecord } from "./types.ts";
import { writeJsonAtomic } from "./util.ts";

export function pruneRuns(work: Work, current: string): number {
  const dir = work.p("runs");
  if (!existsSync(dir)) return 0;
  const keep = work.config.retention.keepRuns;
  // 같은 초에 만든 실행은 id 순서가 시간 순서가 아니므로 시작 시각으로 정렬한다
  const runs = readdirSync(dir)
    .filter((r) => r !== current && existsSync(work.p("runs", r, "run.json")))
    .map((r) => ({ r, rec: JSON.parse(readFileSync(work.p("runs", r, "run.json"), "utf8")) as { pruned?: boolean; status?: string; started?: string } }))
    .sort((a, b) => (a.rec.started ?? "").localeCompare(b.rec.started ?? "") || a.r.localeCompare(b.r));
  const old = runs.slice(0, Math.max(0, runs.length - (keep - 1)));
  let n = 0;
  for (const { r, rec } of old) {
    const runFile = work.p("runs", r, "run.json");
    if (rec.pruned || rec.status === "running" || rec.status === "waiting") continue;
    const calls = work.p("runs", r, "calls.jsonl");
    if (existsSync(calls)) {
      const lines = readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => {
        try {
          const c = JSON.parse(l) as CallRecord;
          return JSON.stringify({ ...c, messages: [], output: "", pruned: true });
        } catch {
          return l;
        }
      });
      writeFileSync(calls, lines.length ? `${lines.join("\n")}\n` : "", "utf8");
    }
    const outputs = work.p("runs", r, "outputs.jsonl");
    if (existsSync(outputs)) {
      const lines = readFileSync(outputs, "utf8").split("\n").filter(Boolean).map((l) => {
        try {
          const o = JSON.parse(l) as Record<string, unknown>;
          return JSON.stringify(o.kind === "draft" ? { ...o, draft: undefined, pruned: true } : o);
        } catch {
          return l;
        }
      });
      writeFileSync(outputs, lines.length ? `${lines.join("\n")}\n` : "", "utf8");
    }
    writeJsonAtomic(runFile, { ...rec, pruned: true });
    n++;
  }
  return n;
}
