// 초안 단계의 mock 응답. haemudo 초안(test/fixtures/haemudo-draft.json)을 단계별로 나눠 돌려준다.
// 후보마다 첫 번째가 haemudo의 원래 값이라, 모두 첫 번째를 고르면 손으로 옮긴 bible과 같아진다.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MockResponder } from "../../core/mock.ts";
import type { DraftContent } from "./draft.ts";

const FIXTURE = resolve(import.meta.dir, "../../../test/fixtures/haemudo-draft.json");
let cache: DraftContent | undefined;
const fixture = (): DraftContent => (cache ??= JSON.parse(readFileSync(FIXTURE, "utf8")) as DraftContent);

/** 후보로 빼는 값: 인물의 특성 하나, 비밀 하나, 줄거리의 반전 */
const PICKED = { trait: { owner: "ent_yunha", attr: "감정 표현" }, secret: { owner: "ent_okseon", attr: "은폐" }, beat: "반전" };

function names(c: DraftContent) {
  const m = new Map(c.characters.map((x) => [x.id, x.name]));
  return (id: string) => m.get(id) ?? id;
}

export function mockDraftReply(task: string): string | undefined {
  const c = fixture();
  const n = names(c);
  switch (task) {
    case "draft_chat":
      return "mock 대답: 말씀하신 방향으로 가려면 이 단계의 한 칸을 바꾸면 됩니다. 합의한 것: 작가의 말대로 간다.";
    case "draft_questions":
      return JSON.stringify({
        picks: [
          { label: "아버지가 사라진 까닭을 주인공은 어떻게 짐작하는가?", options: ["사고라고 믿으려 한다", "누군가 감췄다고 의심한다", "스스로 떠났다고 생각한다"], answer: "", target: { kind: "answer" } },
          { label: "섬 사람들은 외지인이 된 주인공을 어떻게 대하는가?", options: ["친절하지만 말을 아낀다", "노골적으로 경계한다", "무관심하다"], answer: "", target: { kind: "answer" } },
          { label: "이야기의 끝에서 주인공이 잃는 것은?", options: ["고향에 대한 믿음", "오랜 친구", "자기 기억에 대한 확신"], answer: "", target: { kind: "answer" } },
        ],
      });
    case "draft_world":
      return JSON.stringify({ places: c.places, rules: c.rules, picks: [] });
    case "draft_characters": {
      const chars = c.characters.map((x) => (x.id === PICKED.trait.owner ? { ...x, traits: x.traits.filter((t) => t.attr !== PICKED.trait.attr) } : x));
      const orig = c.characters.find((x) => x.id === PICKED.trait.owner)!.traits.find((t) => t.attr === PICKED.trait.attr)!.value;
      return JSON.stringify({
        pov: c.pov,
        characters: chars,
        picks: [
          {
            label: `${n(PICKED.trait.owner)}의 ${PICKED.trait.attr}`,
            options: [orig, "화가 나면 말이 빨라지고 손이 먼저 나간다", "감정이 오를수록 농담이 늘어난다"],
            answer: "",
            target: { kind: "trait", character: n(PICKED.trait.owner), attr: PICKED.trait.attr },
          },
        ],
      });
    }
    case "draft_relations": {
      const sec = c.secrets.find((s) => s.owner === PICKED.secret.owner && s.attr === PICKED.secret.attr)!;
      return JSON.stringify({
        relations: c.relations.map((r) => ({ ...r, a: n(r.a), b: n(r.b) })),
        secrets: c.secrets.filter((s) => s !== sec).map((s) => ({ ...s, owner: n(s.owner), knownTo: s.knownTo.map(n) })),
        address: c.address.map((a) => ({ ...a, from: n(a.from), to: n(a.to) })),
        picks: [
          {
            label: `${n(sec.owner)}가 숨기는 것`,
            options: [sec.text, "섬을 떠나려던 사람들의 배를 몰래 막았다", "18년 전 실종자 가운데 한 명과 연락하고 있다"],
            answer: "",
            target: { kind: "secret", owner: n(sec.owner), attr: sec.attr, knownTo: sec.knownTo.map(n) },
          },
        ],
      });
    }
    case "draft_plot_beats": {
      const twist = c.beats.find((b) => b.title === PICKED.beat)!;
      return JSON.stringify({
        beats: c.beats.filter((b) => b !== twist),
        picks: [
          {
            label: "반전과 결말",
            options: [twist.text, "아버지는 처음부터 마을과 한편이었고, 윤하를 섬에서 떼어 놓으려 실종을 꾸몄다.", "18년 전 사건의 열쇠는 윤하 자신의 기억에 있었고, 아버지는 그 기억을 지키려 했다."],
            answer: "",
            target: { kind: "beat", title: PICKED.beat },
          },
        ],
      });
    }
    case "draft_plot_chapters":
      return JSON.stringify({
        chapters: [
          { title: "귀향", points: ["윤하가 해무도 선착장에 내린다", "도현이 마중을 나와 있다"] },
          { title: "빈집", points: ["아버지의 집에서 옛 일기를 찾는다"] },
        ],
      });
    case "draft_style_examples":
      return JSON.stringify({ examples: c.examples.map((e) => ({ ...e, character: n(e.character) })), principles: c.principles });
    case "draft_style_voice":
      return JSON.stringify({
        voice: "",
        banned: c.banned,
        picks: [
          {
            label: "문체 예문",
            options: ["선착장의 판자가 젖어 있었다. 나는 가방 끈을 고쳐 쥐었다.", "안개가 짙었다. 섬은 기억보다 작았고, 냄새는 기억보다 진했다.", "배에서 내리자마자 신발 밑창으로 소금기가 배어들었다."],
            answer: "",
            target: { kind: "voice" },
          },
        ],
      });
  }
  return undefined;
}

/** 다시 만들 항목의 지시 머리(# 이번 단계: …) → 그 단계의 mock 과업 */
const STAGE_HEAD: Record<string, string> = {
  "질문": "draft_questions", "배경과 규칙": "draft_world", "인물": "draft_characters", "관계와 비밀": "draft_relations",
  "줄거리 뼈대": "draft_plot_beats", "장별 아웃라인": "draft_plot_chapters", "인물별 예시와 서술 원칙": "draft_style_examples", "문체 예문과 금지 표현": "draft_style_voice",
};

/**
 * 골라 다시 만들기의 mock. 지시에는 다시 만들 항목의 지금 값이 없으므로(버린 안 한 줄만, 2026-11-20),
 * 그 단계의 mock 기본 응답에서 같은 자리의 항목을 꺼내 글마다 " (다시)"를 붙여 돌려준다
 */
export function mockRedoReply(content: string): string {
  const keys = (content.match(/다시 만들 키: (.+)/)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const head = content.match(/# 이번 단계: (.+)/)?.[1]?.trim() ?? "";
  const text = STAGE_HEAD[head] ? mockDraftReply(STAGE_HEAD[head]!) : undefined;
  const base = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  const mark = (x: unknown): unknown =>
    typeof x === "string" ? `${x} (다시)` : Array.isArray(x) ? x.map(mark) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "answer" ? "" : mark(v)])) : x;
  const items = keys.map((key) => {
    const [f, i] = key.split(":");
    const v = i === undefined ? base[f!] : (base[f!] as unknown[] | undefined)?.[Number(i)];
    return { key, value: v === undefined ? "" : mark(v) };
  });
  return JSON.stringify({ items });
}

/** mock 백엔드에 끼우는 응답: 초안 과업(draft_*)만 맡는다 */
export const mockDraft: MockResponder = (task, req) => {
  if (task === "draft_redo") return mockRedoReply(req.messages[req.messages.length - 1]?.content ?? "");
  if (task.startsWith("draft_")) return mockDraftReply(task) ?? "";
  return undefined;
};
