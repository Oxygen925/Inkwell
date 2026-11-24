// 트리 조작: 편집(revision), 되감기, 고르기, 외부 편집 들이기. LLM을 부르지 않는다.
// 고친 노드는 추출·요약이 없는 채로 남고, 다음 실행의 따라잡기가 채운다.
// 다시 붙은 노드(sameAs)의 변경분은 읽을 때 원래 노드에서 가져온다. 요약·집계는 복사한다 (1부 4.3절, 4부 7절).

import { readFileSync } from "node:fs";
import { resolveDelta } from "../modules/memory/state.ts";
import { diffWithProblems, type Work } from "./store.ts";
import type { Node, NodeId } from "./types.ts";
import { newId, normText, nowIso } from "./util.ts";

export interface Reattached {
  head: NodeId;
  revised: NodeId[];
  carried: number;
}

/**
 * 현재 경로의 노드들을 고친다. 가장 앞의 고친 노드부터 경로 끝까지를 한 번에 다시 붙인다 (6부 7.4절).
 * edits: 노드 id → 새 본문
 */
export function reattach(work: Work, edits: Map<NodeId, string>, via: "app" | "external"): Reattached {
  const path = work.path();
  const start = path.findIndex((n) => edits.has(n.id));
  if (start < 0) throw new Error("고칠 노드가 현재 경로에 없습니다");
  const map = new Map<string, string>();
  const created: Node[] = [];
  const revised: NodeId[] = [];
  let parent = path[start]!.parent;
  for (const n of path.slice(start)) {
    const body = edits.get(n.id);
    const id = newId("n");
    const base = { id, parent, contract: n.contract, chapter: n.chapter, created: nowIso() };
    let node: Node;
    if (body !== undefined) {
      node = { ...base, by: "user", body: normText(body).trim(), revises: n.id, via };
      revised.push(id);
    } else {
      node = { ...base, by: n.by, sameAs: n.sameAs ?? n.id, via: n.via, run: n.run };
    }
    created.push(node);
    map.set(n.id, id);
    parent = id;
  }
  for (const n of created) work.addNode(n);

  // 다시 붙은 노드: 변경분은 표식만 남기고 읽을 때 원래 노드에서 가져온다 (1부 4.3절).
  // 장면 요약과 검출 집계는 본문이 같으므로 그대로 가져온다
  const carriedFrom = new Map([...map].filter(([, nu]) => created.find((c) => c.id === nu)?.sameAs).map(([old, nu]) => [old, nu]));
  const latest = new Map(work.deltas().filter((d) => d.kind !== "manual").map((d) => [d.node, d]));
  const summaries = work.summaries();
  const counts = work.countNotes();
  let carried = 0;
  for (const [old, nu] of carriedFrom) {
    if (resolveDelta(latest, old).delta) {
      work.addDelta({ node: nu, run: "carry", ops: [], carried: { from: old } });
      carried++;
    }
    const s = summaries.filter((x) => x.level === "scene" && x.node === old).pop();
    if (s) work.addSummary({ ...s, id: newId("sum"), node: nu, carried: true });
    const c = counts.filter((x) => x.node === old).pop();
    if (c) work.addCountNote({ ...c, node: nu });
  }
  // 작가 연산(스레드 열기·내리기)은 그 노드의 자리로 옮겨 적는다
  for (const d of work.deltas().filter((x) => x.kind === "manual" && map.has(x.node))) {
    work.addDelta({ ...d, node: map.get(d.node)! });
  }
  // 챕터 요약: 모두 가져온다. 고친 장면이 있는 챕터의 것은 stale로 적고, 따라잡기가 다시 만든다 (4부 7절)
  const editedChapters = new Set(created.filter((c) => c.revises).map((c) => c.chapter));
  for (const s of summaries.filter((x) => x.level === "chapter")) {
    if (!map.has(s.node)) continue;
    work.addSummary({
      ...s, id: newId("sum"), node: map.get(s.node)!, from: s.from ? (map.get(s.from) ?? s.from) : undefined, carried: true,
      stale: s.stale || editedChapters.has(s.chapter) || undefined,
    });
  }
  const head = created[created.length - 1]!.id;
  work.setHead(head, "edit");
  for (const r of revised) work.addFeedback({ kind: via === "external" ? "external-edit" : "edit", via, node: r });
  return { head, revised, carried };
}

export function editNode(work: Work, node: NodeId, body: string): Reattached {
  return reattach(work, new Map([[node, body]]), "app");
}

/** 되감기: 현재 위치를 경로 위의 노드로 옮긴다. 뒤의 노드는 가지로 남는다 */
export function rewind(work: Work, node: NodeId) {
  if (!work.path().some((n) => n.id === node)) throw new Error("현재 경로에 없는 노드입니다");
  work.setHead(node, "rewind");
}

/** 다른 가지 고르기: 그 노드의 가장 나중 잎까지 내려간다 */
export function choose(work: Work, node: NodeId) {
  const nodes = work.rawNodes();
  if (!nodes.some((n) => n.id === node)) throw new Error("없는 노드입니다");
  let cur = node;
  for (;;) {
    const kids = nodes.filter((n) => n.parent === cur);
    if (!kids.length) break;
    cur = kids[kids.length - 1]!.id;
  }
  work.setHead(cur, "choose");
}

export interface ImportResult {
  changed: number;
  problems: string[];
  reattached?: Reattached;
}

/** manuscript/의 외부 편집을 들인다 (6부 7.4절). 들일 수 없는 차이가 있는 파일은 건너뛴다 */
export function importManuscript(work: Work): ImportResult {
  const edits = new Map<NodeId, string>();
  const problems: string[] = [];
  for (const f of work.manuscriptDir()) {
    const r = diffWithProblems(work, readFileSync(work.p("manuscript", f), "utf8"));
    if (r.problems.length) {
      problems.push(...r.problems.map((p) => `${f}: ${p} (이 파일은 들이지 않았습니다)`));
      continue;
    }
    for (const c of r.changed) edits.set(c.node, c.text);
  }
  if (!edits.size) return { changed: 0, problems };
  const reattached = reattach(work, edits, "external");
  return { changed: edits.size, problems, reattached };
}

/** 노드의 형제 (리롤 후보들) */
export function siblings(work: Work, node: NodeId): Node[] {
  const n = work.node(node);
  if (!n) return [];
  return work.nodes().filter((x) => x.parent === n.parent && x.body);
}
