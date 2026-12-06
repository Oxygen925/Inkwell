// 문체 교정 풀패키지 테스트: 확장 코드 규칙, 내장 문체 표본, 윤문 패스 안전장치, lab A/B 연동.
import "../../harness.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { staticBlock } from "../assemble/assemble.ts";
import { reviewMessages, writeMessages } from "../assemble/recipes.ts";
import { draftMessages, redoMessages } from "../../modules/plot/draft-flow.ts";
import { runScenes } from "../kernel/loop.ts";
import { computeState } from "../kernel/state.ts";
import { mockScript } from "../mock.ts";
import { initWork } from "../sample.ts";
import { Work } from "../store.ts";
import { writeTextAtomic } from "../util.ts";
import { codeCheck, reviewDraft, runChecks, sentenceRhythm, styleGuides } from "./engine.ts";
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

  test("구조적 AI 패턴: ~가 아닌 ~였다, 직유 과다, 과도한 장문·쉼표, 억지 여운 결말을 서술에서만 잡는다", () => {
    const text = [
      "그것은 우연이 아닌 필연이었다.",
      "마치 얼음처럼 차가운 바람이 창문을 때렸고, 그림자는 유령처럼 벽을 기어올랐으며, 침묵은 칼날처럼 목을 조이는 듯했다.",
      "복도 끝에서 들려온 발소리는 젖은 돌바닥을 밟으며 느리게 다가왔고, 촛불이 흔들리고, 벽지의 얼룩이 번지고, 문고리가 천천히 돌아가고, 결국 낡은 경첩이 삐걱거리며 어둠 속으로 열렸다.",
      '"마치 꿈처럼 이상했어. 이건 시작이었다."',
      "에다는 창문을 닫았다. 하지만 불행은 이제 막 시작되었다는 것을 아직 알지 못했다.",
    ].join(" ");
    const filler = Array.from({ length: 12 }, (_, i) => `철수가 ${i + 1}번째 서류를 책상 위에 가지런히 올려놓았다.`).join(" ");
    const fullText = `${filler} ${text}`;
    const findings = runChecks({ ...base, text: fullText });
    expect(findings.some((f) => f.rule === "style.contrast" && f.sub === "~가 아닌 ~였다")).toBe(true);
    expect(findings.some((f) => f.rule === "style.simile" && f.sub === "직유 과다")).toBe(true);
    expect(findings.some((f) => f.rule === "style.modifier" && f.sub === "과도한 장문·쉼표")).toBe(true);
    expect(findings.some((f) => f.rule === "style.explanatory" && f.sub === "억지 여운 결말")).toBe(true);

    // 대사 안에만 있을 때는 잡히지 않아야 한다
    const dialogueOnly = '"그건 우연이 아닌 필연이었다. 이건 모든 일의 시작이었다."';
    const dFindings = runChecks({ ...base, text: dialogueOnly });
    expect(dFindings.filter((f) => f.rule === "style.contrast" || f.rule === "style.explanatory")).toHaveLength(0);
  });

  test("문장 길이 분산(Burstiness): 평탄한 서술은 잡고 완급 있는 서술은 통과시킨다", () => {
    // 12문장이 모두 비슷한 길이(20~24자)
    const flat = [
      "에다는 낡은 창문을 천천히 열어젖혔다.",
      "차가운 새벽 공기가 방안으로 밀려들었다.",
      "골목 아래에서는 수레 바퀴가 굴러갔다.",
      "요한은 식탁 위 주전자를 조용히 들었다.",
      "미지근한 찻물이 찻잔 바닥을 적시었다.",
      "벽시계 바늘은 여섯 시를 지나고 있었다.",
      "오븐 안에서는 아직 온기가 남아 있었다.",
      "에다는 앞치마 끈을 단단히 묶어 올렸다.",
      "문 밖에서 누군가 계단을 올라오고 있었다.",
      "두 사람은 서로의 얼굴을 잠시 바라보았다.",
      "바닥 널빤지가 발밑에서 가볍게 삐걱였다.",
      "현관 자물쇠가 둔탁한 소리를 내며 돌았다.",
    ].join(" ");
    const flatRes = sentenceRhythm(flat);
    expect(flatRes.count).toBe(12);
    expect(flatRes.cv).toBeLessThan(0.3);
    expect(flatRes.findings).toHaveLength(1);
    expect(runChecks({ ...base, text: flat }).some((f) => f.rule === "style.rhythm" && f.sub === "문장 길이 평탄")).toBe(true);

    // 짧은 문장과 긴 문장이 섞인 서술
    const varied = [
      "문이 열렸다.",
      "비에 젖은 외투에서 빗물이 뚝뚝 떨어졌고, 흙탕물이 묻은 구두 자국이 현관 나무 바닥을 가로질러 부엌 문턱까지 길게 이어졌다.",
      "요한이었다.",
      "에다는 손에 들고 있던 밀가루 자루를 조리대 모서리에 내려놓은 채, 식어 가는 화덕 너머로 그의 젖은 어깨를 한참이나 말없이 바라보았다.",
      "침묵이 흘렀다.",
      "바깥 골목에서는 석탄을 실은 화물 마차가 돌바닥을 덜컹거리며 지나갔고, 창유리가 그 진동에 맞춰 작게 떨렸다.",
      "\"늦었네.\"",
      "그는 대답하지 않았다.",
      "외투 주머니에서 구겨진 전보 한 장을 꺼내 식탁 한가운데에 올려놓자, 젖은 종이 귀퉁이가 노란 램프 불빛 아래에서 천천히 말려 올라갔다.",
      "에다가 한 걸음 다가섰다.",
      "종이 위에는 검게 번진 잉크 자국 사이로 화물역 북쪽 창고의 번호와 오늘 밤 자정이라는 시각이 삐뚤빼뚤 적혀 있었다.",
      "숨이 멎었다.",
    ].join(" ");
    const variedRes = sentenceRhythm(varied);
    expect(variedRes.count).toBeGreaterThanOrEqual(10);
    expect(variedRes.cv).toBeGreaterThanOrEqual(0.3);
    expect(variedRes.findings).toHaveLength(0);
    expect(runChecks({ ...base, text: varied }).some((f) => f.rule === "style.rhythm")).toBe(false);
  });

  test("설명조 억제: 첫 장면 지시에서 독자용 해설 유도를 빼고, scene-facts는 배경 참고로 표기하며 불출연 인물 관계를 제외한다", () => {
    const { work, cleanup } = tempWork();
    try {
      const bible = work.bible();
      const [cast0, offstage] = bible.entities;
      expect(cast0 && offstage).toBeTruthy();
      const view = computeState(work, bible, []);
      // 불출연 인물(offstage) → 출연 인물(cast0) 방향의 관계 사실 추가
      view.facts.push({
        id: "f_offstage_rel",
        subject: offstage!.id,
        category: "relation",
        attr: cast0!.name,
        object: cast0!.id,
        value: "출연하지 않는 인물이 출연 인물을 경계하는 관계",
        origin: "author",
        authority: "hard",
        standing: "world",
        validFrom: "root",
      });
      const ctx = { work, bible, view, path: [], summaries: [] };
      const contract = {
        id: "c_first",
        chapter: "ch1",
        index: 1,
        gist: "첫 장면 시험",
        cast: [cast0!.id],
        introduces: [],
        pov: cast0!.id,
        must: [],
        mustNot: [],
        length: { target: 1000, max: 2000 },
        created: new Date().toISOString(),
      };
      const user = writeMessages(ctx, contract).messages[1]!.content;
      expect(user).toContain("브리핑하거나 해설하지 않고");
      expect(user).not.toContain("독자가 따라올 수 있는 속도로");
      expect(user).not.toContain("# 이 장면에 필요한 사실");
      expect(user).not.toContain("출연하지 않는 인물이 출연 인물을 경계하는 관계");
      if (user.includes("배경 참고 사실")) {
        expect(user).toContain("# 배경 참고 사실 (설정 충돌 방지용 — 본문에 나열하거나 해설하지 않는다)");
      }
    } finally {
      cleanup();
    }
  });

  test("행동 묘사 과밀(style.action)과 장면 내 표현 반복(style.repeat)을 서술에서 잡는다", () => {
    const repetitive = [
      "에다는 손을 들어 고개를 숙이고 시선을 내렸다. 입술을 다물고 어깨를 움츠린 채 숨을 골랐다.",
      "마테오는 손을 흔들며 고개를 끄덕였다. 시선을 돌리고 입술을 떼며 어깨를 들썩였다.",
      "에다가 빈 접시를 식탁에 놓았다. 다시 손가락을 오므리고 고개를 들었다.",
      "마테오가 빈 접시를 바라보았다. 그의 눈이 흔들리고 숨이 짧아졌다.",
      "에다는 빈 접시를 치우지 않았다. 손끝이 식탁을 스치고 무릎이 떨렸다.",
      "창밖에는 찬 바람이 불었고 가로등 불빛이 젖은 돌바닥 위로 길게 번졌다.",
      "골목 끝에서 수레 바퀴가 굴러가는 소리가 희미하게 들렸다 사라졌다.",
      "오븐 안에서는 붉은 불씨가 천천히 가라앉고 있었다.",
      "가게 안의 벽시계가 일곱 시를 알리며 낮게 울렸다.",
      "에다는 주전자를 들어 찻잔에 뜨거운 물을 천천히 따랐다.",
    ].join(" ");
    const fs = runChecks({ ...base, text: repetitive });
    expect(fs.some((f) => f.rule === "style.action" && f.sub === "신체 동작 과밀")).toBe(true);
    expect(fs.some((f) => f.rule === "style.repeat" && f.sub === "장면 내 표현 반복")).toBe(true);
  });

  test("검수(review): 직전 장면 끝을 reviewMessages에 싣고, 직전 장면 문장을 against로 삼은 scene.continuity를 통과시킨다", async () => {
    const { work, cleanup } = tempWork();
    try {
      const bible = work.bible();
      const prevNode = {
        id: "n_prev_cont",
        by: "model" as const,
        body: "첫 문단이다.\n\n에다는 오븐 문을 닫고 쇠고리를 단단히 걸었다.",
        via: "run" as const,
        chapter: "ch1",
        created: new Date().toISOString(),
      };
      const ctx = { work, bible, view: computeState(work, bible, [prevNode]), path: [prevNode], summaries: [] };
      const contract = {
        id: "c_cont",
        chapter: "ch1",
        index: 2,
        gist: "연속성 시험",
        cast: [bible.entities[0]!.id],
        introduces: [],
        pov: bible.entities[0]!.id,
        must: [],
        mustNot: [],
        length: { target: 1000, max: 2000 },
        created: new Date().toISOString(),
      };
      const draftText = "에다는 열린 오븐 문을 밀어 닫으려 했다.";
      const rm = reviewMessages(ctx, contract, [], draftText);
      expect(rm.messages[1]!.content).toContain("# 직전 장면의 마지막 대목 (장면 경계 연속성 대조용)");
      expect(rm.messages[1]!.content).toContain("에다는 오븐 문을 닫고 쇠고리를 단단히 걸었다.");

      const fakeCaller = {
        call: async () => ({
          callId: "c_fake",
          text: JSON.stringify({
            findings: [
              {
                rule: "scene.continuity",
                quote: "에다는 열린 오븐 문을 밀어 닫으려 했다.",
                against: "에다는 오븐 문을 닫고 쇠고리를 단단히 걸었다.",
                message: "직전 장면 끝에서 닫아 걸어 둔 오븐 문이 설명 없이 열려 있다.",
              },
            ],
          }),
          finish: "complete" as const,
        }),
      } as unknown as Parameters<typeof reviewDraft>[1];
      const checked = codeCheck(ctx, contract, draftText, "complete");
      const res = await reviewDraft(ctx, fakeCaller, contract, [], { work: draftText, stripped: checked.stripped });
      expect(res.dropped).toBe(0);
      expect(res.findings).toHaveLength(1);
      expect(res.findings[0]!.rule).toBe("scene.continuity");
      expect(res.findings[0]!.severity).toBe("hard");
    } finally {
      cleanup();
    }
  });
});
