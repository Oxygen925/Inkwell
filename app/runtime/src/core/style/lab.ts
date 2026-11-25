// 문체 실험 (2026-11-25 사용자 결정: 하네스 공통, A/B 평가부터).
// 하네스 기본값의 두 변형(지금은 기본 집필 원칙의 글)으로 같은 고정 장면을 쓰게 하고, 사람이 어느 쪽이 나은지 고른다.
// 표는 글이 아니라 변형에 쌓인다. 결과는 집계로만 보여 주고, 기본값을 바꾸는 일은 사람이 한다.
// 보여 주는 글은 수리 전의 초안이다(집필 지시의 효과를 직접 보기 위해서). 검사와 수리는 돌리지 않는다.

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Ctx } from "../assemble/assemble.ts";
import { writeMessages } from "../assemble/recipes.ts";
import { newRunId, write } from "../kernel/loop.ts";
import { computeState } from "../kernel/state.ts";
import { Caller } from "../llm.ts";
import { initWork } from "../sample.ts";
import { stripTags } from "../speech.ts";
import { Work } from "../store.ts";
import type { Node, RoleModel, RunRecord, SceneContract } from "../types.ts";
import { appendJsonl, newId, nowIso, readJsonl, writeJsonAtomic, writeTextAtomic } from "../util.ts";
import { LAB_FIXTURES, type LabFixture, type LabScene } from "./lab-fixtures.ts";
import { WRITING_RULES } from "./rules-prose.ts";

/** 고정 장면의 길이. 나란히 놓고 읽을 수 있게 평소보다 짧게 둔다 */
const LAB_LENGTH = { target: 800, max: 1500 };
/** 채택 기준 (권장안): 결과를 기본값에 옮기려면 표가 이만큼, 이만큼의 장르에서 같은 쪽이어야 한다. 화면에 알림으로만 쓴다 */
export const ADOPT_MIN_VOTES = 10;
export const ADOPT_MIN_GENRES = 2;
/** 장면마다 만드는 쌍의 기본 수. 장면 6개에 12쌍이라야 채택 기준(표 10개)에 닿는다 (2026-11-25 사용자 결정) */
export const DEFAULT_REPEATS = 2;
const MAX_REPEATS = 3;

/** 글의 문제를 짚는 태그. 기존 규칙 이름에 맞춘다: 표가 쌓이면 고칠 자리(교정 지침, 문체 판정 기준)를 가리킨다 */
export const LAB_TAGS: { key: string; label: string }[] = [
  { key: "style.tell/설명", label: "설명조 (뜻을 풀어 짚는다)" },
  { key: "style.tell/강조", label: "강조 과잉 (같은 것을 되풀이해 힘준다)" },
  { key: "style.tell/정보", label: "정보 과다 (필요 없는 것을 늘어놓는다)" },
  { key: "style.judge.rhythm", label: "리듬이 단조롭다" },
  { key: "style.judge.cliche", label: "상투적이다" },
  { key: "style.judge.overwrought", label: "수식이 많다" },
  { key: "style.judge.translationese", label: "번역투" },
  { key: "style.judge.connective", label: "접속사가 많다" },
  { key: "style.judge.nominal", label: "명사화가 많다" },
  { key: "style.paragraph", label: "문단 구성이 단조롭다" },
  { key: "style.judge.voice", label: "장르의 어조와 안 맞는다" },
];
const TAG_KEYS = new Set(LAB_TAGS.map((t) => t.key));

export interface Variant {
  name: string;
  /** 기본 집필 원칙을 대신할 글 전체 */
  rules: string;
}

export interface Experiment {
  id: string;
  title: string;
  created: string;
  model: RoleModel;
  a: Variant;
  b: Variant;
  /** 쓸 고정 장면의 묶음(장르) id */
  fixtures: string[];
  /** 장면마다 뽑는 쌍의 수 */
  repeats: number;
}

interface Sample {
  /** 화자 표식을 뗀 본문 */
  text: string;
  /** 응답이 끝까지 왔는가. 잘린 채 끝났으면 false */
  complete: boolean;
}

export interface Pair {
  id: string;
  scene: string;
  genre: string;
  label: string;
  round: number;
  a: Sample;
  b: Sample;
  /** 화면의 왼쪽에 놓이는 변형. 만들 때 한 번 무작위로 정한다 */
  left: "a" | "b";
  created: string;
}

export interface SideNote {
  tags: string[];
  /** 거슬린다고 표시한 구절 */
  marks: string[];
}

/** 한 쌍에 대한 표. 같은 쌍에 다시 던지면 나중 것이 앞선다. 변형 기준으로 풀어서 적는다 */
export interface Vote {
  pair: string;
  winner: "a" | "b" | "same" | "neither";
  a: SideNote;
  b: SideNote;
  at: string;
}

export type Choice = "left" | "right" | "same" | "neither";

interface Job {
  running: boolean;
  done: number;
  total: number;
  error?: string;
  abort?: AbortController;
}

const count4 = () => ({ a: 0, b: 0, same: 0, neither: 0 });

export class LabError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class Lab {
  private jobs = new Map<string, Job>();

  constructor(readonly root: string) {}

  private dir(id: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new LabError(400, "실험 id가 맞지 않습니다");
    return join(this.root, "experiments", id);
  }
  private get(id: string): Experiment {
    const f = join(this.dir(id), "experiment.json");
    if (!existsSync(f)) throw new LabError(404, "없는 실험입니다");
    return JSON.parse(readFileSync(f, "utf8")) as Experiment;
  }
  pairs(id: string): Pair[] {
    return readJsonl<Pair>(join(this.dir(id), "pairs.jsonl"));
  }
  /** 쌍마다 가장 나중의 표 */
  votes(id: string): Map<string, Vote> {
    const out = new Map<string, Vote>();
    for (const v of readJsonl<Vote>(join(this.dir(id), "votes.jsonl"))) out.set(v.pair, v);
    return out;
  }
  private scenesOf(exp: Experiment): { fixture: LabFixture; scene: LabScene }[] {
    return LAB_FIXTURES.filter((f) => exp.fixtures.includes(f.id)).flatMap((fixture) => fixture.scenes.map((scene) => ({ fixture, scene })));
  }
  private status(id: string, exp: Experiment) {
    const job = this.jobs.get(id);
    const total = this.scenesOf(exp).length * exp.repeats;
    return { running: !!job?.running, done: this.pairs(id).length, total, error: job?.error };
  }

  /** 실험 목록과, 실험을 만들 때 필요한 것(지금의 기본 집필 원칙, 고정 장면, 태그) */
  overview() {
    const base = join(this.root, "experiments");
    const ids = existsSync(base) ? readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(base, d.name, "experiment.json"))).map((d) => d.name) : [];
    const experiments = ids
      .map((id) => {
        const exp = this.get(id);
        return { id, title: exp.title, created: exp.created, model: exp.model, a: exp.a.name, b: exp.b.name, ...this.status(id, exp), voted: this.votes(id).size };
      })
      .sort((x, z) => z.created.localeCompare(x.created));
    return {
      defaults: { rules: WRITING_RULES, repeats: DEFAULT_REPEATS },
      fixtures: LAB_FIXTURES.map((f) => ({ id: f.id, genre: f.genre, title: f.title, scenes: f.scenes.map((s) => ({ id: s.id, label: s.label })) })),
      tags: LAB_TAGS,
      adopt: { votes: ADOPT_MIN_VOTES, genres: ADOPT_MIN_GENRES },
      experiments,
    };
  }

  create(input: { title?: string; a?: Partial<Variant>; b?: Partial<Variant>; fixtures?: string[]; repeats?: number; model?: Partial<RoleModel> }): Experiment {
    const title = input.title?.trim();
    if (!title) throw new LabError(400, "실험의 제목을 적어 주세요");
    const variant = (v: Partial<Variant> | undefined, fallback: string): Variant => {
      const rules = (v?.rules ?? "").replace(/\r\n?/g, "\n").trim();
      if (!rules) throw new LabError(400, "변형의 집필 원칙이 비었습니다");
      return { name: v?.name?.trim() || fallback, rules };
    };
    const a = variant(input.a, "A");
    const b = variant(input.b, "B");
    if (a.rules === b.rules) throw new LabError(400, "두 변형의 집필 원칙이 같습니다. 한쪽을 고쳐 주세요");
    const known = new Set(LAB_FIXTURES.map((f) => f.id));
    const fixtures = (input.fixtures?.length ? input.fixtures : [...known]).filter((f) => known.has(f));
    if (!fixtures.length) throw new LabError(400, "고정 장면을 하나 이상 골라 주세요");
    const repeats = Math.min(MAX_REPEATS, Math.max(1, Math.round(Number(input.repeats) || DEFAULT_REPEATS)));
    const backend = input.model?.backend;
    if (backend !== "siwc" && backend !== "openrouter" && backend !== "mock") throw new LabError(400, "모델의 백엔드를 골라 주세요");
    const model = input.model?.model?.trim() || (backend === "mock" ? "mock" : "");
    if (!model) throw new LabError(400, "모델 이름을 적어 주세요");
    const exp: Experiment = { id: newId("exp"), title, created: nowIso(), model: { backend, model, ...(input.model?.effort ? { effort: input.model.effort } : {}) }, a, b, fixtures, repeats };
    mkdirSync(this.dir(exp.id), { recursive: true });
    writeJsonAtomic(join(this.dir(exp.id), "experiment.json"), exp);
    return exp;
  }

  /** 고정 장면을 작품 폴더로 펼친다. 호출 전문(runs/…/calls.jsonl)도 여기에 남는다 */
  private materialize(expId: string, exp: Experiment, fixture: LabFixture, scene: LabScene): Work {
    const dir = join(this.dir(expId), "scenes", scene.id);
    if (!existsSync(join(dir, "work.json"))) {
      initWork(dir, { sample: false, title: fixture.title });
      for (const [path, text] of Object.entries(fixture.files)) writeTextAtomic(join(dir, "bible", path), text);
      const w = new Work(dir);
      const m = exp.model;
      w.saveConfig({
        ...w.config, length: LAB_LENGTH, models: { plan: m, write: m, review: m, extract: m, summarize: m },
        gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false },
      });
      if (scene.prior) {
        const node: Node = { id: "n_prior", by: "author", body: scene.prior.trim(), via: "app", chapter: "ch1", created: nowIso() };
        w.addNode(node);
        w.setHead(node.id, "append");
      }
    }
    return new Work(dir);
  }

  private async sample(work: Work, scene: LabScene, variant: Variant, model: RoleModel, signal: AbortSignal): Promise<Sample> {
    const bible = work.bible();
    const path = work.path();
    const ctx: Ctx = { work, bible, view: computeState(work, bible, path), path, summaries: [], coef: work.tokensPerChar(), writingRules: variant.rules };
    const contract: SceneContract = { id: `lab_${scene.id}`, chapter: "ch1", index: scene.prior ? 2 : 1, introduces: [], length: LAB_LENGTH, ...scene.contract };
    const run: RunRecord = {
      id: newRunId(), mode: "novel", status: "running", scenes: [], requested: 1, remaining: 1, maxCalls: 10,
      spent: { calls: 0, inputTokens: 0, outputTokens: 0, ms: 0 }, started: nowIso(),
    };
    const runDir = work.p("runs", run.id);
    mkdirSync(runDir, { recursive: true });
    const caller = new Caller(runDir, run, { write: model }, run.maxCalls, () => bible.hash, signal);
    const draft = await write(ctx, caller, contract, writeMessages(ctx, contract), { count: 1, log: () => {}, signal }, () => {});
    return { text: stripTags(draft.text).text.trim(), complete: draft.finish === "complete" };
  }

  /**
   * 아직 없는 쌍을 차례로 만든다. 실험의 모델을 부른다(mock이 아니면 실제 호출이다). 쌍 하나에 호출 둘이다.
   * 오류가 나면 거기서 멈추고 다시 부르지 않는다. 다시 시작하면 남은 쌍부터 이어 만든다.
   */
  start(id: string): { started: boolean; total: number } {
    const exp = this.get(id);
    if (this.jobs.get(id)?.running) throw new LabError(409, "이미 만드는 중입니다");
    const todo: { fixture: LabFixture; scene: LabScene; round: number }[] = [];
    const have = new Set(this.pairs(id).map((p) => `${p.scene}#${p.round}`));
    for (let round = 1; round <= exp.repeats; round++) for (const s of this.scenesOf(exp)) if (!have.has(`${s.scene.id}#${round}`)) todo.push({ ...s, round });
    const job: Job = { running: true, done: 0, total: todo.length, abort: new AbortController() };
    this.jobs.set(id, job);
    if (!todo.length) {
      job.running = false;
      return { started: false, total: 0 };
    }
    void (async () => {
      try {
        for (const t of todo) {
          const work = this.materialize(id, exp, t.fixture, t.scene);
          const a = await this.sample(work, t.scene, exp.a, exp.model, job.abort!.signal);
          const b = await this.sample(work, t.scene, exp.b, exp.model, job.abort!.signal);
          const pair: Pair = { id: newId("pair"), scene: t.scene.id, genre: t.fixture.genre, label: t.scene.label, round: t.round, a, b, left: Math.random() < 0.5 ? "a" : "b", created: nowIso() };
          appendJsonl(join(this.dir(id), "pairs.jsonl"), pair);
          job.done++;
        }
      } catch (e) {
        // 사용자가 멈춘 것은 오류로 적지 않는다
        if (!job.abort!.signal.aborted) job.error = e instanceof Error ? e.message : String(e);
      } finally {
        job.running = false;
      }
    })();
    return { started: true, total: todo.length };
  }

  stop(id: string): void {
    this.jobs.get(id)?.abort?.abort();
  }

  /** 만들기가 끝나기를 기다린다 (테스트용) */
  async wait(id: string): Promise<void> {
    while (this.jobs.get(id)?.running) await Bun.sleep(10);
  }

  vote(id: string, input: { pair?: string; choice?: string; left?: Partial<SideNote>; right?: Partial<SideNote> }): Vote {
    const pair = this.pairs(id).find((p) => p.id === input.pair);
    if (!pair) throw new LabError(404, "없는 쌍입니다");
    const choice = input.choice as Choice;
    if (!["left", "right", "same", "neither"].includes(choice)) throw new LabError(400, "고른 쪽이 맞지 않습니다");
    const other = pair.left === "a" ? "b" : "a";
    const note = (n: Partial<SideNote> | undefined, text: string): SideNote => ({
      tags: [...new Set((n?.tags ?? []).filter((t) => TAG_KEYS.has(t)))],
      // 표시한 구절은 그 글에 실제로 있는 것만 받는다
      marks: [...new Set((n?.marks ?? []).map((m) => String(m).replace(/\s+/g, " ").trim()).filter((m) => m && text.replace(/\s+/g, " ").includes(m)))].slice(0, 20),
    });
    const left = note(input.left, pair[pair.left].text);
    const right = note(input.right, pair[other].text);
    const vote: Vote = {
      pair: pair.id,
      winner: choice === "left" ? pair.left : choice === "right" ? other : choice,
      a: pair.left === "a" ? left : right,
      b: pair.left === "a" ? right : left,
      at: nowIso(),
    };
    appendJsonl(join(this.dir(id), "votes.jsonl"), vote);
    return vote;
  }

  /**
   * 집계. 쌍마다의 좌우는 싣지 않지만, 안마다의 표와 표시한 구절을 자기가 던진 표와 맞춰 보면 좌우를 알 수 있다.
   * 그래서 평가 화면의 응답(view)과 따로 두고, 화면은 남은 쌍이 있으면 물어본 뒤에 부른다.
   */
  summary(id: string) {
    const pairs = this.pairs(id);
    const votes = this.votes(id);
    const overall = count4();
    const byGenre: Record<string, ReturnType<typeof count4>> = {};
    const tags = { a: {} as Record<string, number>, b: {} as Record<string, number> };
    const marks = { a: new Map<string, number>(), b: new Map<string, number>() };
    for (const p of pairs) {
      const v = votes.get(p.id);
      if (!v) continue;
      overall[v.winner]++;
      (byGenre[p.genre] ??= count4())[v.winner]++;
      for (const side of ["a", "b"] as const) {
        for (const t of v[side].tags) tags[side][t] = (tags[side][t] ?? 0) + 1;
        for (const m of v[side].marks) marks[side].set(m, (marks[side].get(m) ?? 0) + 1);
      }
    }
    const lead = (side: "a" | "b") => Object.values(byGenre).filter((g) => g[side] > g[side === "a" ? "b" : "a"]).length;
    const voted = votes.size;
    // 기준에는 승패가 갈린 표만 센다. '비슷하다'와 '둘 다 나쁘다'는 어느 안의 근거도 아니다
    const decisive = overall.a + overall.b;
    const ahead = overall.a > overall.b && lead("a") >= ADOPT_MIN_GENRES && !lead("b") ? "a" : overall.b > overall.a && lead("b") >= ADOPT_MIN_GENRES && !lead("a") ? "b" : undefined;
    // 표가 모자라면 앞선 쪽이 있어도 고르지 않는다
    const winner = decisive >= ADOPT_MIN_VOTES ? ahead : undefined;
    const list = (m: Map<string, number>) => [...m.entries()].sort((x, z) => z[1] - x[1]).map(([text, n]) => ({ text, n }));
    return {
      pairs: pairs.length, voted, decisive, overall, byGenre, tags, marks: { a: list(marks.a), b: list(marks.b) },
      verdict: {
        enough: decisive >= ADOPT_MIN_VOTES,
        winner,
        note:
          decisive < ADOPT_MIN_VOTES
            ? `승패가 갈린 표가 ${decisive}개입니다 (던진 표 ${voted}개). 기본값에 옮기기에는 적습니다 (기준 ${ADOPT_MIN_VOTES}개).`
            : winner
              ? `승패가 갈린 표 ${decisive}개, ${ADOPT_MIN_GENRES}개 이상의 장르에서 같은 쪽이 앞섭니다.`
              : `승패가 갈린 표는 ${decisive}개지만 장르마다 결과가 갈리거나 차이가 없습니다.`,
      },
    };
  }

  /** 평가 화면이 받는 것. 쌍은 왼쪽·오른쪽으로만 보여 주고, 표도 본 쪽 기준으로 돌려준다. 안 기준으로 센 것은 하나도 싣지 않는다 */
  view(id: string) {
    const exp = this.get(id);
    const votes = this.votes(id);
    const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
    const la = lines(exp.a.rules);
    const lb = lines(exp.b.rules);
    return {
      id: exp.id, title: exp.title, created: exp.created, model: exp.model, repeats: exp.repeats,
      fixtures: LAB_FIXTURES.filter((f) => exp.fixtures.includes(f.id)).map((f) => ({ id: f.id, genre: f.genre, title: f.title })),
      a: exp.a, b: exp.b,
      /** 두 변형에서 다른 줄 */
      diff: { onlyA: la.filter((l) => !lb.includes(l)), onlyB: lb.filter((l) => !la.includes(l)) },
      status: this.status(id, exp),
      tags: LAB_TAGS,
      pairs: this.pairs(id).map((p) => {
        const v = votes.get(p.id);
        const other = p.left === "a" ? "b" : "a";
        return {
          id: p.id, label: p.label, genre: p.genre, round: p.round,
          left: p[p.left], right: p[other],
          vote: v && { choice: (v.winner === p.left ? "left" : v.winner === other ? "right" : v.winner) as Choice, left: v[p.left], right: v[other] },
        };
      }),
      // 집계는 여기에 싣지 않는다. 안마다의 표와 표시가 던진 표와 나란히 있으면 그 쌍의 좌우가 드러난다. 따로 묻는다(summary)
      voted: votes.size,
    };
  }
}
