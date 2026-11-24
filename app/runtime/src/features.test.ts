import "./harness.ts";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRun, runScenes } from "./core/kernel/loop.ts";
import { mockScript } from "./core/mock.ts";
import { initWork } from "./core/sample.ts";
import { computeState } from "./core/kernel/state.ts";
import { Work } from "./core/store.ts";
import { choose, editNode, importManuscript, rewind } from "./core/tree.ts";
import type { WorkConfig } from "./core/types.ts";

const MOCK = { backend: "mock" as const, model: "mock" };

type Cfg = Partial<Omit<WorkConfig, "gates">> & { gates?: Partial<WorkConfig["gates"]> };

export function sampleWork(cfg: Cfg = {}): { work: Work; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  initWork(join(dir, "w"), { sample: true });
  const w = new Work(join(dir, "w"));
  w.saveConfig({ ...w.config, ...cfg, gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false, ...cfg.gates } });
  return { work: new Work(join(dir, "w")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const run = (work: Work, extra: Partial<Parameters<typeof runScenes>[1]> = {}) =>
  runScenes(work, { count: 1, override: MOCK, log: () => {}, ...extra });

describe("트리 조작", () => {
  test("중간 장면을 고치면 뒤 장면은 변경분·요약을 가져오고 LLM을 부르지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work, { count: 2 });
      const path = work.path().filter((n) => n.body);
      expect(path).toHaveLength(3);
      const r = editNode(work, path[1]!.id, "서윤은 혼자 포구로 내려갔다. 새벽 바다는 조용했다.");
      expect(r.revised).toHaveLength(1);
      expect(r.carried).toBe(1);
      const after = work.path().filter((n) => n.body);
      expect(after).toHaveLength(3);
      expect(after[2]!.sameAs).toBe(path[2]!.id);
      expect(after[2]!.body).toBe(path[2]!.body);
      // 다음 실행의 따라잡기: 고친 장면만 추출·요약 (2회), 다시 붙은 장면은 0회
      const r2 = await run(work, { count: 0 });
      expect(r2.spent.calls).toBe(2);
      // 표식은 첫 노드 id
      const files = [...work.manuscriptFiles().values()].join("\n");
      expect(files).toContain(`<!-- scene ${path[2]!.id} -->`);
      expect(files).toContain(`<!-- scene ${path[1]!.id} -->`);
    } finally {
      cleanup();
    }
  });

  test("리롤은 형제를 만들고, 되감기와 고르기로 가지를 오간다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      const r1 = await run(work);
      const first = r1.scenes[0]!;
      const r2 = await run(work, { reroll: first });
      const second = r2.scenes[0]!;
      expect(work.node(second)?.parent).toBe(work.node(first)?.parent);
      expect(work.node(second)?.contract).toBe(work.node(first)?.contract);
      expect(work.head()).toBe(second);
      rewind(work, "n_first");
      expect(work.head()).toBe("n_first");
      choose(work, first);
      expect(work.head()).toBe(first);
    } finally {
      cleanup();
    }
  });
});

const callsOf = (work: Work, runId: string) =>
  readFileSync(work.p("runs", runId, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { recipe: string; messages: { content: string }[] });

describe("언급 인물과 같은 자리 다시 쓰기", () => {
  test("기획의 mentions는 엔티티로 풀고, 집필에 그 인물의 핵심 사실을 넣는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      const r = await run(work);
      const c = work.contracts().pop()!;
      expect(c.mentions).toEqual(["ent_jeongho"]); // '없는사람'은 버린다
      const write = callsOf(work, r.id).find((x) => x.recipe === "write")!;
      const user = write.messages[1]!.content;
      expect(user).toContain("# 언급될 인물");
      expect(user).toContain("실종: 이 년 전 11월");
      // 시점 인물(서윤)이 모르는 비밀은 넣지 않는다
      expect(user).not.toContain("밀수선");
    } finally {
      cleanup();
    }
  });

  test("계약 없는 작가 장면을 리롤하면 원본에서 계약을 뽑아 같은 자리를 다시 쓴다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      const r = await run(work, { reroll: "n_first" });
      const node = work.node(r.scenes[0]!)!;
      expect(node.parent).toBeUndefined();
      expect(work.head()).toBe(node.id);
      const c = work.contracts().find((x) => x.id === node.contract)!;
      expect(c.rewriteOf).toBe("n_first");
      expect(c.index).toBe(1);
      const calls = callsOf(work, r.id);
      const plan = calls.find((x) => x.recipe === "plan")!.messages[1]!.content;
      expect(plan).toContain("# 원래 장면");
      expect(plan).not.toContain("# 아웃라인");
      expect(plan).not.toContain("# 현재 상태");
      expect(calls.find((x) => x.recipe === "write")!.messages[1]!.content).toContain("# 원래 장면 (같은 자리를 다시 쓴다)");
      // 다시 쓴 버전을 또 리롤하면 같은 계약과 같은 원본을 쓴다
      const r2 = await run(work, { reroll: node.id });
      expect(work.node(r2.scenes[0]!)?.contract).toBe(c.id);
      expect(callsOf(work, r2.id).find((x) => x.recipe === "write")!.messages[1]!.content).toContain("# 원래 장면");
    } finally {
      cleanup();
    }
  });
});

describe("외부 편집", () => {
  test("CRLF로 저장해도 변화가 없으면 들이지 않고, 본문을 고치면 revision으로 들인다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work, { count: 1 });
      const { written } = work.exportManuscript();
      expect(written).toHaveLength(1);
      const file = written[0]!;
      const text = readFileSync(file, "utf8");
      writeFileSync(file, `﻿${text.replace(/\n/g, "\r\n")}`, "utf8");
      expect(importManuscript(work).changed).toBe(0);
      expect(work.exportManuscript().written).toHaveLength(0);
      const head = work.head()!;
      writeFileSync(file, text.replace("두 사람은 도현의 작은 배에 올랐다.", "두 사람은 낡은 목선에 올랐다."), "utf8");
      const r = importManuscript(work);
      expect(r.changed).toBe(1);
      const now = work.node(work.head()!)!;
      expect(now.revises).toBe(head);
      expect(now.via).toBe("external");
      expect(now.body).toContain("낡은 목선");
      // 들인 뒤에는 파일과 트리가 같다
      expect(importManuscript(work).changed).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("내보낸 뒤 앱에서 고치면 manuscript가 따라가고, 다음 실행이 옛 파일로 되돌리지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work);
      work.exportManuscript();
      const target = work.head()!;
      editNode(work, target, "앱에서 고친 본문이다. 서윤은 등대로 돌아갔다.");
      work.syncManuscript();
      await run(work, { count: 0 });
      expect(work.node(work.head()!)?.body).toBe("앱에서 고친 본문이다. 서윤은 등대로 돌아갔다.");
      expect(importManuscript(work).changed).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("표식이 경로에 없는 파일은 들이지 않는다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      await run(work);
      const [file] = work.exportManuscript().written;
      writeFileSync(file!, readFileSync(file!, "utf8").replace(/<!-- scene n_first -->/, "<!-- scene n_nope -->"), "utf8");
      const r = importManuscript(work);
      expect(r.changed).toBe(0);
      expect(r.problems.join()).toContain("n_nope");
    } finally {
      cleanup();
    }
  });
});

describe("챕터와 게이트", () => {
  test("챕터 장면 수 상한에서 챕터를 닫고, 챕터 요약·문체 판정 뒤 챕터 게이트에서 기다린다", async () => {
    const { work, cleanup } = sampleWork({ chapterMaxScenes: 2, gates: { contract: false, chapter: true, conflict: false, newEntity: false } });
    try {
      const r = await run(work, { count: 3 });
      expect(r.status).toBe("waiting");
      expect(r.gate?.kind).toBe("chapter");
      expect(r.scenes).toHaveLength(1);
      const chapterSum = work.summaries().find((s) => s.level === "chapter");
      expect(chapterSum?.chapter).toBe("ch1");
      expect(work.judgeNotes()[0]?.findings[0]?.rule).toBe("style.judge.rhythm");
      // 승인 전에는 다시 기다린다
      const again = await run(work, { resume: readRun(work, r.id)! });
      expect(again.status).toBe("waiting");
      work.addApproval({ kind: "chapter", target: r.gate!.target!, decision: "approve", at: "" });
      const done = await run(work, { resume: readRun(work, r.id)! });
      expect(done.status).toBe("done");
      expect(done.scenes).toHaveLength(3);
      const last = work.node(done.scenes[2]!)!;
      expect(last.chapter).toBe("ch2");
    } finally {
      cleanup();
    }
  });

  test("한 장면씩 써도 챕터 게이트가 다음 실행에서 걸린다", async () => {
    const { work, cleanup } = sampleWork({ chapterMaxScenes: 2, gates: { contract: false, chapter: true, conflict: false, newEntity: false } });
    try {
      const r1 = await run(work); // ch1 2번째 장면: 챕터를 닫는다
      expect(r1.status).toBe("done");
      const r2 = await run(work);
      expect(r2.status).toBe("waiting");
      expect(r2.gate).toEqual({ kind: "chapter", target: r1.scenes[0] });
      expect(r2.spent.calls).toBe(0);
      work.addApproval({ kind: "chapter", target: r1.scenes[0]!, decision: "approve", at: "" });
      const r3 = await run(work);
      expect(r3.status).toBe("done");
      expect(work.node(r3.scenes[0]!)?.chapter).toBe("ch2");
    } finally {
      cleanup();
    }
  });

  test("계약 승인 게이트: 기획 뒤 기다리고, 승인하면 그 계약으로 쓴다", async () => {
    const { work, cleanup } = sampleWork({ gates: { contract: true, chapter: false, conflict: false, newEntity: false } });
    try {
      const r = await run(work);
      expect(r.status).toBe("waiting");
      expect(r.gate?.kind).toBe("contract");
      const plans = r.spent.calls;
      work.addApproval({ kind: "contract", target: r.gate!.target!, decision: "approve", at: "" });
      const done = await run(work, { resume: readRun(work, r.id)! });
      expect(done.status).toBe("done");
      expect(work.node(done.scenes[0]!)?.contract).toBe(r.gate!.target);
      expect(plans).toBeGreaterThan(0);
    } finally {
      cleanup();
    }
  });

  test("설정 충돌 게이트: 충돌 항목이 결정될 때까지 다음 장면을 쓰지 않는다", async () => {
    const { work, cleanup } = sampleWork({ gates: { contract: false, chapter: false, conflict: true, newEntity: false } });
    mockScript.extract = () =>
      JSON.stringify({ facts: [{ subject: "한서윤", attr: "나이", value: "27세", category: "trait", replaces: null, quote: "두 사람은 도현의 작은 배에 올랐다" }] });
    try {
      const r = await run(work, { count: 2 });
      expect(r.status).toBe("waiting");
      expect(r.gate?.kind).toBe("conflict");
      expect(r.scenes).toHaveLength(1);
      const q = computeState(work, work.bible(), work.path()).queue.find((o) => o.reason === "conflict")!;
      work.addDecision({ opId: q.opId, decision: "reject", at: "" });
      delete mockScript.extract;
      const done = await run(work, { resume: readRun(work, r.id)! });
      expect(done.status).toBe("done");
      expect(done.scenes).toHaveLength(2);
    } finally {
      delete mockScript.extract;
      cleanup();
    }
  });

  test("사용자 정지는 user 사유로 멈춘다", async () => {
    const { work, cleanup } = sampleWork();
    try {
      const ac = new AbortController();
      ac.abort();
      const r = await run(work, { signal: ac.signal });
      expect(r.status).toBe("stopped");
      expect(r.stopReason).toBe("user");
    } finally {
      cleanup();
    }
  });
});
