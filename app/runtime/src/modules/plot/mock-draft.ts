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
const PICKED = { trait: { owner: "ent_yunha", attr: "감정 표현" }, beat: "반전" };

function names(c: DraftContent) {
  const m = new Map(c.characters.map((x) => [x.id, x.name]));
  return (id: string) => m.get(id) ?? id;
}

export function mockDraftReply(task: string): string | undefined {
  const c = fixture();
  const n = names(c);
  switch (task) {
    case "draft_concept":
      return JSON.stringify({
        concepts: [
          {
            title: c.title || "안개가 삼킨 섬",
            genre: c.genre || "미스터리·심리 스릴러",
            pov: c.pov || "주인공 1인칭",
            voicePreset: "dry",
            hook: "실종된 아버지의 흔적을 쫓을수록 친절한 고향 사람들의 침묵이 조여 온다.",
            conflict: "주인공은 아버지의 행방을 밝히려 하지만, 섬 전체가 18년 전 사건을 덮기 위해 입을 다물고 있다.",
            tone: "진실을 밝혀내지만 돌아갈 고향을 잃는 서늘한 여운.",
            slots: ["주인공: 실종된 아버지를 찾으러 돌아온 딸", "조력자 겸 공범: 섬의 순경", "대립축: 마을을 쥔 이장", "사건 당사자: 실종된 아버지"],
          },
          {
            title: "안개 너머의 기록",
            genre: "오컬트 미스터리",
            pov: "3인칭 제한",
            voicePreset: "dense",
            hook: "섬에 안개가 낄 때마다 사라진 사람들의 목소리가 무전기에 잡힌다.",
            conflict: "주인공은 무전기의 목소리를 추적하지만 섬의 금기를 어길수록 기억을 잃는다.",
            tone: "기괴한 여운.",
            slots: ["주인공: 무전기를 주운 외지인", "대립축: 등대지기"],
          },
          {
            title: "겨울 선착장",
            genre: "휴먼 드라마",
            pov: "주인공 1인칭",
            voicePreset: "plain",
            hook: "아버지가 남긴 빈집을 정리하며 잊었던 가족의 사정을 마주한다.",
            conflict: "집을 팔고 떠나려 하지만 마을 사람들과 얽힌 오래된 빚이 발목을 잡는다.",
            tone: "담담한 화해.",
            slots: ["주인공: 집을 정리하러 온 딸", "사건 당사자: 마을 어른들"],
          },
        ],
      });
    case "draft_select":
      return JSON.stringify({ choices: [] });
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
      // 성격은 주요 인물마다 후보로만 낸다 (사용자 결정 2026-11-28). 첫 번째가 견본의 원래 값이다
      const personality = (x: DraftContent["characters"][number]) => x.traits.find((t) => t.attr === "성격")?.value;
      const chars = c.characters.map((x) => ({ ...x, traits: x.traits.filter((t) => !(x.id === PICKED.trait.owner && t.attr === PICKED.trait.attr) && !(x.major && t.attr === "성격")) }));
      const orig = c.characters.find((x) => x.id === PICKED.trait.owner)!.traits.find((t) => t.attr === PICKED.trait.attr)!.value;
      const alts = ["일이 생기면 먼저 뛰어들고 나중에 수습한다. 아끼는 사람의 일도 묻지 않고 대신 처리해 버린다. 어릴 때 기다리다 놓친 일이 많았다.", "속을 드러내지 않고 한 발 물러서 지켜본다. 상대가 먼저 무너질 때까지 말을 아껴 주도권을 쥔다. 믿었던 사람에게 크게 데인 적이 있다."];
      return JSON.stringify({
        pov: c.pov,
        characters: chars,
        picks: [
          ...c.characters
            .filter((x) => x.major && personality(x))
            .map((x) => ({ label: `${x.name}의 성격`, options: [personality(x)!, ...alts], answer: "", target: { kind: "trait", character: x.name, attr: "성격" } })),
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
      // 숨기는 사실은 후보로만 낸다 (사용자 결정 2026-11-28). 견본의 비밀마다 후보 묶음 하나, 첫 번째가 원래 값이다
      const others = ["섬을 떠나려던 사람들의 배를 몰래 막았다", "18년 전 실종자 가운데 한 명과 연락하고 있다"];
      return JSON.stringify({
        relations: c.relations.map((r) => ({ ...r, a: n(r.a), b: n(r.b) })),
        secrets: [],
        address: c.address.map((a) => ({ ...a, from: n(a.from), to: n(a.to) })),
        picks: c.secrets.map((s) => ({
          label: `${n(s.owner)}가 숨기는 것 (${s.attr})`,
          options: [s.text, ...others],
          answer: "",
          target: { kind: "secret", owner: n(s.owner), attr: s.attr, knownTo: s.knownTo.map(n) },
        })),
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
  }
  return undefined;
}

/** 다시 만들 항목의 지시 머리(# 이번 단계: …) → 그 단계의 mock 과업 */
const STAGE_HEAD: Record<string, string> = {
  "질문": "draft_questions", "배경과 규칙": "draft_world", "인물": "draft_characters", "관계와 비밀": "draft_relations",
  "줄거리 뼈대": "draft_plot_beats", "장별 아웃라인": "draft_plot_chapters", "인물별 예시와 서술 원칙": "draft_style_examples",
  "인물별 예시 대사와 서술 원칙": "draft_style_examples",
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
    typeof x === "string"
      ? `${x} (다시)`
      : Array.isArray(x)
        ? x.map(mark)
        : x && typeof x === "object"
          ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "answer" ? "" : k === "character" ? v : mark(v)]))
          : x;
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
