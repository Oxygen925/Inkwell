// 초최소 입력(한 줄 전제) 자동 초안 벤치마크 러너 (1~3계층 정량 리포트).
// CLI(draft-bench)에서 전제 4~5종을 Auto-Draft → 확정 → 첫 장면 1개까지 돌리고 지표를 집계한다.

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { paragraphShape } from "../../core/style/engine.ts";
import { longestShared } from "../../core/style/lab-source.ts";
import type { RoleModel } from "../../core/types.ts";
import { nowIso, writeJsonAtomic } from "../../core/util.ts";
import { Engine, type StartOptions } from "../../engine.ts";
import { measureBibleDir, type DraftMetrics } from "./draft-lint.ts";

export interface BenchCase {
  id: string;
  label: string;
  premise: string;
}

/** 장르와 추상도를 섞은 고정 한 줄 전제 5종 */
export const BENCH_CASES: BenchCase[] = [
  { id: "fantasy-loop", label: "회귀 판타지", premise: "죽을 때마다 특정한 지점으로 기억만 가지고 되돌아가는 판타지 이야기" },
  { id: "mystery-cabin", label: "폐쇄공간 미스터리", premise: "눈보라로 고립된 산장에서 손님 하나가 사라진다" },
  { id: "office-romance", label: "현대 로맨스", premise: "폐점 직전 동네 서점에서 경쟁사 직원을 만난다" },
  { id: "sf-orbit", label: "SF 생존", premise: "궤도 정거장의 산소 공급이 72시간 남았다" },
  { id: "minimal-keywords", label: "초최소 키워드", premise: "망한 국밥집, 귀신, 빚쟁이" },
];

export interface DownstreamMetrics {
  attempted: boolean;
  done: boolean;
  stopReason?: string;
  sceneChars: number;
  calls: number;
  hardFindings: number;
  softFindings: number;
  /** 예시 대사와 본문 간 8자 이상 연속 일치 건수 */
  exampleCopyCount: number;
  paragraphIssues: string[];
}

export interface BenchItemResult {
  caseId: string;
  label: string;
  premise: string;
  workId: string;
  ok: boolean;
  error?: string;
  voicePreset: string;
  draftCalls: number;
  draftMs: number;
  finalizeOk: boolean;
  finalizeProblems: string[];
  metrics?: DraftMetrics;
  downstream?: DownstreamMetrics;
}

export interface BenchReport {
  at: string;
  backend: string;
  model: string;
  withScene: boolean;
  results: BenchItemResult[];
  summary: {
    total: number;
    finalizePassRate: number;
    lintPassRate: number;
    avgDraftCalls: number;
    avgDefectsPer1k: number;
    avgOverlap: number;
    avgDialogueStd: number;
    sceneDoneRate?: number;
  };
}

function countDraftCalls(workDir: string): number {
  const p = join(workDir, "draft", "calls.jsonl");
  if (!existsSync(p)) return 0;
  return readFileSync(p, "utf8").split("\n").filter(Boolean).length;
}

export async function runDraftBench(opts: {
  root: string;
  only?: string[];
  withScene?: boolean;
  backend?: RoleModel["backend"];
  model?: string;
  effort?: RoleModel["effort"];
  maxDraftCalls?: number;
  maxSceneCalls?: number;
  onLog?: (line: string) => void;
}): Promise<BenchReport> {
  const log = opts.onLog ?? console.log;
  const cases = opts.only?.length ? BENCH_CASES.filter((c) => opts.only!.includes(c.id)) : BENCH_CASES;
  if (!cases.length) throw new Error(`일치하는 벤치마크 전제가 없습니다. 가능: ${BENCH_CASES.map((c) => c.id).join(", ")}`);

  mkdirSync(opts.root, { recursive: true });
  const engine = new Engine(opts.root);
  const results: BenchItemResult[] = [];
  const startOpts: StartOptions = {
    backend: opts.backend,
    model: opts.model,
    effort: opts.effort,
  };

  try {
    for (const c of cases) {
      const workId = `bench-${c.id}`;
      const workDir = join(opts.root, workId);
      if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });

      log(`\n[${c.id}] ${c.label} — "${c.premise}"`);
      const t0 = Date.now();
      const item: BenchItemResult = {
        caseId: c.id,
        label: c.label,
        premise: c.premise,
        workId,
        ok: false,
        voicePreset: "",
        draftCalls: 0,
        draftMs: 0,
        finalizeOk: false,
        finalizeProblems: [],
      };

      try {
        engine.draftStart(workId, { premise: c.premise });
        const unsub = engine.subscribe(workId, (e) => {
          if (e.type === "setup.changed" && e.note) log(`  · ${e.note}`);
          else if (e.type === "setup.failed") log(`  ! 실패: ${e.error}`);
        });
        engine.draftAuto(workId, { ...startOpts, maxCalls: opts.maxDraftCalls ?? 18 });
        await engine.wait(workId);
        unsub();

        item.draftMs = Date.now() - t0;
        item.draftCalls = countDraftCalls(workDir);
        const view = engine.draftView(workId);
        item.voicePreset = view.voicePreset;

        const fin = engine.draftFinalize(workId, { autoApprove: true });
        item.finalizeOk = fin.ok;
        if (!fin.ok) {
          item.finalizeProblems = fin.problems;
          item.error = `확정 실패: ${fin.problems.join("; ")}`;
          log(`  ! 확정 실패: ${fin.problems.join("; ")}`);
        } else {
          const snap0 = engine.snapshot(workId);
          item.metrics = measureBibleDir(workDir, {
            statusAttrs: snap0.config.statusAttrs,
            factsPerEntity: snap0.config.budget.factsPerEntity,
          });
          log(
            `  ✓ 확정 (${item.draftCalls}호출, ${(item.draftMs / 1000).toFixed(1)}s, 프리셋=${item.voicePreset}) | ` +
              `동질화=${item.metrics.homogeneity.pairwiseLexicalOverlap}, 대사분산=${item.metrics.homogeneity.dialogueLengthStd}, ` +
              `결함/1k=${item.metrics.style.defectsPer1kChars}, 활용률=${item.metrics.cohesion.castUtilization}`,
          );

          if (opts.withScene !== false) {
            log(`  · 첫 장면 1개 생성 중…`);
            engine.start(workId, { ...startOpts, count: 1, maxCalls: opts.maxSceneCalls ?? 20 });
            await engine.wait(workId);
            const snap = engine.snapshot(workId);
            const run = snap.runs[0];
            const firstScene = snap.scenes[0];
            const body = firstScene?.body ?? "";
            const examples = Object.values(engine.bibleFiles(workId).files)
              .filter((f) => f.startsWith("entities/"))
              .flatMap((f) =>
                engine
                  .readBible(workId, f)
                  .split("\n")
                  .map((l) => l.match(/^-\s+"(.+)"$/)?.[1])
                  .filter((x): x is string => !!x),
              );
            const copyCount = body ? examples.filter((line) => longestShared(body, line) >= 8).length : 0;
            const para = body ? paragraphShape(body).findings.map((f) => f.sub) : [];
            const hard = firstScene ? firstScene.flagged.filter((f) => f.severity === "hard").length : 0;
            const soft = firstScene ? firstScene.flagged.filter((f) => f.severity === "soft").length : 0;

            item.downstream = {
              attempted: true,
              done: !!firstScene && run?.status === "done",
              stopReason: run?.stopReason,
              sceneChars: body.length,
              calls: run?.spent.calls ?? 0,
              hardFindings: hard,
              softFindings: soft,
              exampleCopyCount: copyCount,
              paragraphIssues: para,
            };
            log(
              `  ✓ 첫 장면: ${item.downstream.done ? "완료" : `중단(${item.downstream.stopReason ?? run?.status})`} ` +
                `${body.length}자, ${item.downstream.calls}호출, hard=${hard}, soft=${soft}, 대사베끼기=${copyCount}, 문단=[${para.join(",")}]`,
            );
          }
          item.ok = true;
        }
      } catch (e) {
        item.draftMs = Date.now() - t0;
        item.draftCalls = countDraftCalls(workDir);
        item.error = e instanceof Error ? e.message : String(e);
        log(`  ! 오류: ${item.error}`);
      }
      results.push(item);
    }
  } finally {
    engine.closeAll();
  }

  const total = results.length;
  const finalized = results.filter((r) => r.finalizeOk);
  const measured = results.filter((r) => r.metrics);
  const avg = (xs: number[]) => (xs.length ? Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3)) : 0);
  const scenes = results.filter((r) => r.downstream?.attempted);

  const report: BenchReport = {
    at: nowIso(),
    backend: opts.backend ?? "config",
    model: opts.model ?? "config",
    withScene: opts.withScene !== false,
    results,
    summary: {
      total,
      finalizePassRate: total ? Number((finalized.length / total).toFixed(3)) : 0,
      lintPassRate: total ? Number((measured.filter((r) => r.metrics!.pass).length / total).toFixed(3)) : 0,
      avgDraftCalls: avg(results.map((r) => r.draftCalls)),
      avgDefectsPer1k: avg(measured.map((r) => r.metrics!.style.defectsPer1kChars)),
      avgOverlap: avg(measured.map((r) => r.metrics!.homogeneity.pairwiseLexicalOverlap)),
      avgDialogueStd: avg(measured.map((r) => r.metrics!.homogeneity.dialogueLengthStd)),
      ...(scenes.length ? { sceneDoneRate: Number((scenes.filter((r) => r.downstream!.done).length / scenes.length).toFixed(3)) } : {}),
    },
  };

  writeJsonAtomic(join(opts.root, `bench-${report.at.replace(/[:.]/g, "-")}.json`), report);
  return report;
}

/** 터미널 출력용 요약 표 */
export function formatBenchReport(r: BenchReport): string {
  const lines = [
    `\n=== 초안 벤치마크 요약 (${r.at}, backend=${r.backend}, model=${r.model}) ===`,
    `확정 통과율: ${(r.summary.finalizePassRate * 100).toFixed(0)}% | Lint 통과율: ${(r.summary.lintPassRate * 100).toFixed(0)}% | 평균 호출: ${r.summary.avgDraftCalls} | 평균 결함/1k: ${r.summary.avgDefectsPer1k} | 평균 동질화: ${r.summary.avgOverlap} | 평균 대사분산: ${r.summary.avgDialogueStd}` +
      (r.summary.sceneDoneRate !== undefined ? ` | 첫 장면 완료율: ${(r.summary.sceneDoneRate * 100).toFixed(0)}%` : ""),
    "",
  ];
  for (const x of r.results) {
    const m = x.metrics;
    const d = x.downstream;
    lines.push(
      `- [${x.caseId}] ${x.finalizeOk ? "OK" : "FAIL"} (${x.draftCalls}호출, 프리셋=${x.voicePreset || "-"})` +
        (m
          ? ` | 동질화=${m.homogeneity.pairwiseLexicalOverlap} 공유=${m.homogeneity.sharedKeywords.length} 대사분산=${m.homogeneity.dialogueLengthStd} 활용=${m.cohesion.castUtilization} 결함/1k=${m.style.defectsPer1kChars}`
          : ` | ${x.error ?? ""}`) +
        (d ? ` | 첫장면=${d.done ? `${d.sceneChars}자/${d.calls}호출/베끼기${d.exampleCopyCount}` : `중단(${d.stopReason ?? "-"})`}` : ""),
    );
  }
  return lines.join("\n");
}
