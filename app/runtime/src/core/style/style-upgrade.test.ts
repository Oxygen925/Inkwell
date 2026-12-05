// 문체 교정 풀패키지 테스트: 확장 코드 규칙, 내장 문체 표본, 윤문 패스 안전장치, lab A/B 연동.
import "../../harness.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { staticBlock } from "../assemble/assemble.ts";
import { writeMessages } from "../assemble/recipes.ts";
import { draftMessages, redoMessages } from "../../modules/plot/draft-flow.ts";
import { runScenes } from "../kernel/loop.ts";
import { computeState } from "../kernel/state.ts";
import { mockScript } from "../mock.ts";
import { initWork } from "../sample.ts";
import { Work } from "../store.ts";
import { writeTextAtomic } from "../util.ts";
import { codeCheck, runChecks, styleGuides } from "./engine.ts";
import { polishMessages } from "./polish.ts";
import { Lab } from "./lab.ts";
import { DRAFT_WRITING_BASICS } from "./rules-plot.ts";
import { PASSIVE_FIX, WRITING_RULES } from "./rules-prose.ts";
import { VOICE_PRESETS } from "./voices.ts";

const MOCK = { backend: "mock" as const, model: "mock" };

function tempWork() {
  const dir = mkdtempSync(join(tmpdir(), "harness-style-"));
  initWork(dir, { sample: true, title: "문체 시험" });
  const work = new Work(dir);
  work.saveConfig({
    ...work.config,
    models: { plan: MOCK, write: MOCK, review: MOCK, extract: MOCK, summarize: MOCK },
    gates: { contract: false, chapter: false, conflict: false, newEntity: false, outline: false },
  });
  return { work, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

afterEach(() => {
  for (const k of Object.keys(mockScript)) delete mockScript[k];
});

describe("한국어 AI 문체 규칙 확장", () => {
  const base = {
    speech: [],
    leaks: [],
    names: new Map<string, string>(),
    address: [],
    recent: [],
    banned: [],
    allowLatin: new Set<string>(),
    finish: "complete" as const,
    overrides: {},
  };

  test("대비·요약 구문과 설명형 종결을 서술에서만 잡는다", () => {
    const text = `두려움이 아니라 호기심이었다. 문제는 시간이었다. 결국 혼자 남게 된 셈이었다. 그건 변명에 불과했다.

"그건 실수가 아니라 의도였다. 결국 네 잘못인 셈이었다."`;
    const findings = runChecks({ ...base, text });
    const contrasts = findings.filter((f) => f.rule === "style.contrast");
    const expl = findings.filter((f) => f.rule === "style.explanatory");
    expect(contrasts).toHaveLength(2);
    expect(expl).toHaveLength(2);
  });

  test("기본 금지 표현에 확장된 신체 반응 클리셰가 포함된다", () => {
    const { work, cleanup } = tempWork();
    try {
      const bible = work.bible();
      const text = "그가 눈을 가늘게 떴다. 입술을 깨물며 시선을 떨궜다.";
      const hits = runChecks({ ...base, text, banned: bible.banned }).filter((f) => f.rule === "style.banned.default");
      expect(hits.length).toBeGreaterThanOrEqual(3);
    } finally {
      cleanup();
    }
  });
});

describe("내장 문체 표본 (voicePreset)", () => {
  test("bible/voice.md가 비어 있으면 voicePreset 표본을 싣고, 직접 쓰면 작가 예문이 앞선다", () => {
    const { work, cleanup } = tempWork();
    try {
      // bible/voice.md를 비우고 dry 프리셋 지정
      writeTextAtomic(work.p("bible", "voice.md"), "");
      work.saveConfig({ ...work.config, style: { ...work.config.style, voicePreset: "dry" } });
      const b1 = work.bible();
      const ctx1 = { work, bible: b1, view: computeState(work, b1, []), path: [], summaries: [] };
      const s1 = staticBlock(ctx1);
      expect(s1).toContain("# 문체 예문 (이 문체를 따른다)");
      expect(s1).toContain(VOICE_PRESETS[0]!.sample.slice(0, 20));

      // bible/voice.md를 쓰면 작가 예문이 우선한다
      writeTextAtomic(work.p("bible", "voice.md"), "작가가 직접 쓴 고유한 문체 예문이다.");
      const b2 = work.bible();
      const ctx2 = { work, bible: b2, view: computeState(work, b2, []), path: [], summaries: [] };
      const s2 = staticBlock(ctx2);
      expect(s2).toContain("작가가 직접 쓴 고유한 문체 예문이다.");
      expect(s2).not.toContain(VOICE_PRESETS[0]!.sample.slice(0, 20));
    } finally {
      cleanup();
    }
  });
});

describe("문체 윤문 패스 (polish)", () => {
  test("style.polish가 켜지면 수용 전에 윤문을 돌리고 결과를 적용한다", async () => {
    const { work, cleanup } = tempWork();
    try {
      work.saveConfig({ ...work.config, style: { ...work.config.style, polish: true } });
      let polishCalled = false;
      mockScript.polish = (req) => {
        polishCalled = true;
        const draft = req.messages[req.messages.length - 1]!.content.match(/# 초안\n([\s\S]*?)\n\n# 과업/)?.[1] ?? "";
        return draft.replace("가슴이 뛰었다.", "숨이 가빠졌다.");
      };
      const run = await runScenes(work, { count: 1, log: () => {} });
      expect(run.status).toBe("done");
      expect(polishCalled).toBe(true);
      const node = work.node(run.scenes[0]!)!;
      expect(node.body).toContain("숨이 가빠졌다.");
      const steps = readFileSync(work.p("runs", run.id, "steps.jsonl"), "utf8");
      expect(steps).toContain('"stage":"polish"');
    } finally {
      cleanup();
    }
  });

  test("윤문 응답이 화자 표식을 지우거나 너무 짧아지면 안전 검사로 건너뛴다", async () => {
    const { work, cleanup } = tempWork();
    try {
      work.saveConfig({ ...work.config, style: { ...work.config.style, polish: true } });
      mockScript.polish = () => "너무 짧은 요약본이다.";
      const run = await runScenes(work, { count: 1, log: () => {} });
      expect(run.status).toBe("done");
      const node = work.node(run.scenes[0]!)!;
      // 원본이 그대로 유지되어야 한다
      expect(node.body).not.toBe("너무 짧은 요약본이다.");
      expect(node.body).toContain("7번 부표는 섬 북쪽 암초 근처야.");
    } finally {
      cleanup();
    }
  });
});

describe("문체 실험실 (lab) 프리셋·윤문 연동", () => {
  test("집필 원칙이 같아도 polish나 voicePreset이 다르면 A/B 실험을 만들고 실행할 수 있다", async () => {
    const root = mkdtempSync(join(tmpdir(), "harness-lab-polish-"));
    try {
      const l = new Lab(root);
      const exp = l.create({
        title: "윤문 패스 효과 비교",
        a: { name: "원본", rules: WRITING_RULES },
        b: { name: "윤문+건조", rules: WRITING_RULES, voicePreset: "dry", polish: true },
        fixtures: ["mystery"],
        repeats: 1,
        model: MOCK,
      });
      l.start(exp.id);
      await l.wait(exp.id);
      const view = l.view(exp.id);
      expect(view.status.done).toBe(2);
      expect(view.status.error).toBeUndefined();
      expect(view.a.polish).toBeUndefined();
      expect(view.b.polish).toBe(true);
      expect(view.b.voicePreset).toBe("dry");
      expect(l.overview().voicePresets.length).toBeGreaterThanOrEqual(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("초안 만들기 문체 연동", () => {
  test("DRAFT_WRITING_BASICS에 대비·요약, 설명형 종결 금지와 확장 금지 표현이 들어간다", () => {
    expect(DRAFT_WRITING_BASICS).toContain("~에 있어서");
    expect(DRAFT_WRITING_BASICS).toContain("~가 아니라 ~였다");
    expect(DRAFT_WRITING_BASICS).toContain("~인 셈이었다");
    expect(DRAFT_WRITING_BASICS).toContain("눈을 가늘게 떴");
  });

  test("voicePreset은 말투와 문체(draft_style_examples) 생성·재생성 지시에만 실린다", () => {
    const drySample = VOICE_PRESETS[0]!.sample;
    const styleUser = draftMessages("draft_style_examples", {}, { voicePreset: "dry" }).messages[1]!.content;
    expect(styleUser).toContain("# 문체 예문 (이 어조와 호흡에 맞춰 예시 장면과 대사를 쓴다)");
    expect(styleUser).toContain(drySample);

    const redoUser = redoMessages("style", "examples", {}, { examples: [], principles: [] }, ["examples:0"], { voicePreset: "dry" }).messages[1]!.content;
    expect(redoUser).toContain(drySample);

    const worldUser = draftMessages("draft_world", {}, { voicePreset: "dry" }).messages[1]!.content;
    expect(worldUser).not.toContain(drySample);
  });
});

describe("문체 교정 개선 (우선순위 1~3)", () => {
  const base = {
    speech: [],
    leaks: [],
    names: new Map<string, string>(),
    address: [],
    recent: [],
    banned: [],
    allowLatin: new Set<string>(),
    finish: "complete" as const,
    overrides: {},
  };

  test("정규식 정밀도: 그만·그에 대한·웃을 뿐이었다·만지게 되었다 오탐 방지 및 대사·속말 제외", () => {
    const text = `그만 가자. 그에 대한 기억을 떠올리며 웃을 뿐이었다. 문고리를 만지게 되었다.
"그건 잊혀진 일이야. 그녀에 대해 말해."
'보여진 것만 믿으면 안 돼. 그녀로부터 들었어.'`;
    const findings = runChecks({ ...base, text });
    expect(findings.filter((f) => f.rule === "style.pronoun")).toHaveLength(0);
    expect(findings.filter((f) => f.rule === "style.translationese")).toHaveLength(0);
    expect(findings.filter((f) => f.rule === "style.passive")).toHaveLength(0);
    expect(findings.filter((f) => f.rule === "style.passive.loose")).toHaveLength(0);
    expect(findings.filter((f) => f.rule === "style.explanatory")).toHaveLength(0);
    expect(PASSIVE_FIX["보여져"]).toBe("보여");
    expect(PASSIVE_FIX["되어져"]).toBe("돼");
    expect(PASSIVE_FIX["돼졌"]).toBe("됐");
  });

  test("WRITING_RULES가 긍정형 7원칙과 우선순위 표기를 포함한다", () => {
    expect(WRITING_RULES).toContain("작가 지시 > 문체 예문 > 기본 원칙");
    const bullets = WRITING_RULES.split("\n").filter((l) => l.startsWith("- "));
    expect(bullets.length).toBeLessThanOrEqual(8);
  });

  test("styleGuides: 1,000자 정규화, 구조·낱말 슬롯 분리, 금지어 직접 노출 제거", () => {
    const { work, cleanup } = tempWork();
    try {
      work.saveConfig({
        ...work.config,
        style: { ...work.config.style, enabled: true, window: 3, threshold: 2, offAfter: 3, maxGuides: 4 },
      });
      const n1 = { id: "n1", by: "model" as const, body: "장면1", via: "run" as const, chapter: "1", created: new Date().toISOString() };
      const n2 = { id: "n2", parent: "n1", by: "model" as const, body: "장면2", via: "run" as const, chapter: "1", created: new Date().toISOString() };
      work.addNode(n1);
      work.addNode(n2);
      // 긴 글(4000자)에 ~로부터 2회 → 1,000자당 0.5회이므로 낱말 지침 미발동
      // 반면 금지 표현·그녀는 높은 빈도, 구조 지침(style.tell/설명)은 2장면 합 2회
      work.addCountNote({
        kind: "counts", node: "n1", run: "r1", chars: 2000,
        counts: { "style.translationese/~로부터": 1, "style.translationese/그녀": 8, "style.banned.default": 6, "style.tell/설명": 1 },
        terms: { "style.banned.default": ["입꼬리가 올라"] },
      });
      work.addCountNote({
        kind: "counts", node: "n2", run: "r1", chars: 2000,
        counts: { "style.translationese/~로부터": 1, "style.translationese/그녀": 8, "style.banned.default": 6, "style.tell/설명": 1 },
        terms: { "style.banned.default": ["숨을 삼켰"] },
      });
      const bible = work.bible();
      const ctx = { work, bible, view: computeState(work, bible, [n1, n2]), path: [n1, n2], summaries: [] };
      const guides = styleGuides(ctx);
      // 1,000자당 0.5회인 ~로부터는 빠져야 함
      expect(guides.some((g) => g.includes("~로부터"))).toBe(false);
      // 구조 지침(style.tell/설명)이 낱말 지침에 밀리지 않고 포함됨
      expect(guides.some((g) => g.includes("해설하는 대신"))).toBe(true);
      // 금지어 원문("입꼬리가 올라", "숨을 삼켰")이 프롬프트에 직접 노출되지 않음
      expect(guides.join("\n")).not.toContain("입꼬리가 올라");
      expect(guides.join("\n")).not.toContain("숨을 삼켰");
      expect(guides.join("\n")).not.toContain("다음 표현을 쓰지 않는다:");
    } finally {
      cleanup();
    }
  });

  test("polish 안전 검사: 화자 표식 변경 시 윤문을 거절한다", async () => {
    const { work, cleanup } = tempWork();
    try {
      work.saveConfig({ ...work.config, style: { ...work.config.style, polish: true } });
      mockScript.polish = (req) => {
        const draft = req.messages[req.messages.length - 1]!.content.match(/# 초안\n([\s\S]*?)\n\n# 과업/)?.[1] ?? "";
        // 첫 번째 화자 표식의 화자를 임의로 바꿈
        return draft.replace(/\[\[[^>]+>/, "[[알수없는인물>");
      };
      const run = await runScenes(work, { count: 1, log: () => {} });
      expect(run.status).toBe("done");
      const steps = readFileSync(work.p("runs", run.id, "steps.jsonl"), "utf8");
      expect(steps).toContain('"stage":"polish"');
      expect(steps).toContain('"status":"failed"');
    } finally {
      cleanup();
    }
  });

  test("집필 컨텍스트 분리: static에서 주요 인물을 빼고 출연진만 cast-profiles에 싣는다", () => {
    const { work, cleanup } = tempWork();
    try {
      const bible = work.bible();
      const majors = bible.entities.filter((e) => e.major);
      expect(majors.length).toBeGreaterThanOrEqual(2);
      const castEnt = majors[0]!;
      const uncastEnt = majors[1]!;
      const ctx = { work, bible, view: computeState(work, bible, []), path: [], summaries: [] };
      const contract = {
        id: "c_test",
        chapter: "1",
        index: 1,
        gist: "출연 인물 한 명만 등장하는 장면",
        cast: [castEnt.id],
        introduces: [],
        pov: castEnt.id,
        must: [{ id: "m1", text: "단서를 확인한다" }],
        mustNot: [],
        length: { target: 1500, max: 2000 },
        created: new Date().toISOString(),
      };
      const asm = writeMessages(ctx, contract);
      const sys = asm.messages[0]!.content;
      const user = asm.messages[1]!.content;
      // system(static)에는 주요 인물 블록이 들어가지 않는다
      expect(sys).not.toContain("# 주요 인물:");
      expect(sys).not.toContain(uncastEnt.name);
      // user의 # 출연 인물에는 출연진만 들어가고 불출연 주요 인물은 들어가지 않는다
      expect(user).toContain("# 출연 인물");
      expect(user).toContain(`## ${castEnt.name}`);
      expect(user).not.toContain(`## ${uncastEnt.name}`);
      // 출연진 고정 사실은 검수용 facts에도 그대로 전달된다
      expect(asm.facts?.some((f) => f.subject === castEnt.id)).toBe(true);
      // 예시 대사는 기본 집필 cast-profiles에서 제외된다 (복붙 방지)
      expect(user).not.toContain("예시 대사:");
    } finally {
      cleanup();
    }
  });

  test("TIME_JUMP 대사 제외 및 polish 기본 예문 폴백", () => {
    const { work, cleanup } = tempWork();
    try {
      writeTextAtomic(work.p("bible", "voice.md"), "");
      work.saveConfig({ ...work.config, style: { ...work.config.style, voicePreset: undefined } });
      const bible = work.bible();
      const ctx = { work, bible, view: computeState(work, bible, []), path: [], summaries: [] };
      const contract = {
        id: "c_jump",
        chapter: "1",
        index: 1,
        gist: "대화 장면",
        cast: [bible.entities[0]!.id],
        introduces: [],
        pov: bible.entities[0]!.id,
        must: [],
        mustNot: [],
        length: { target: 1000, max: 2000 },
        created: new Date().toISOString(),
      };
      // 대사 안의 '며칠 뒤'는 시간 도약으로 잡히지 않아야 한다
      const checked = codeCheck(ctx, contract, '서진이 말했다. "며칠 뒤면 가게를 비울 거예요."', "complete");
      expect(checked.findings.filter((f) => f.rule === "time.jump")).toHaveLength(0);
      // bible/voice.md와 voicePreset이 비어 있어도 polishMessages는 plain 표본으로 폴백한다
      const p = polishMessages(ctx, contract, "초안 본문이다.", []);
      expect(p.messages[1]!.content).toContain("# 문체 예문");
      expect(p.messages[1]!.content).toContain(VOICE_PRESETS.find((v) => v.id === "plain")!.sample.slice(0, 20));
    } finally {
      cleanup();
    }
  });

  test("장면 전환 연결: 직전 장면 끝 1~2문단이 write task 직전과 polish에 실린다", () => {
    const { work, cleanup } = tempWork();
    try {
      const bible = work.bible();
      const prevNode = {
        id: "n_prev",
        by: "model" as const,
        body: "첫 번째 문단이다.\n\n두 번째 문단이다.\n\n에다는 문을 닫았다. 오븐 안에서 불꽃이 낮게 일었다.",
        via: "run" as const,
        chapter: "ch1",
        created: new Date().toISOString(),
      };
      const ctx = { work, bible, view: computeState(work, bible, [prevNode]), path: [prevNode], summaries: [] };
      const contract = {
        id: "c_next",
        chapter: "ch1",
        index: 2,
        gist: "바로 이어지는 장면",
        cast: [bible.entities[0]!.id],
        introduces: [],
        pov: bible.entities[0]!.id,
        time: { relation: "same" as const },
        must: [],
        mustNot: [],
        length: { target: 1000, max: 2000 },
        created: new Date().toISOString(),
      };
      const wUser = writeMessages(ctx, contract).messages[1]!.content;
      const tailPos = wUser.indexOf("# 직전 장면의 마지막 대목");
      const taskPos = wUser.indexOf("# 과업");
      expect(tailPos).toBeGreaterThan(-1);
      expect(tailPos).toBeLessThan(taskPos);
      expect(wUser).toContain("오븐 안에서 불꽃이 낮게 일었다.");
      expect(wUser).toContain("새 장면을 처음 여는 것처럼");

      const pUser = polishMessages(ctx, contract, "다음 초안이다.", []).messages[1]!.content;
      expect(pUser).toContain("# 바로 앞 장면의 끝 (읽기 전용");
      expect(pUser).toContain("오븐 안에서 불꽃이 낮게 일었다.");
    } finally {
      cleanup();
    }
  });
});
