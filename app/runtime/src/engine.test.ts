import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "./engine.ts";

const root = mkdtempSync(join(tmpdir(), "engine-"));
const engine = new Engine(root);
afterAll(() => {
  engine.closeAll();
  rmSync(root, { recursive: true, force: true });
});

test("bible을 깨뜨리는 저장은 되돌리고 거절한다", () => {
  engine.createWork("w1", { sample: true });
  const before = engine.readBible("w1", "entities/seoyun.md");
  expect(() => engine.writeBible("w1", "entities/seoyun.md", "머리말 없음")).toThrow(/저장하지 않았습니다/);
  expect(readFileSync(join(root, "w1", "bible", "entities", "seoyun.md"), "utf8")).toBe(before);
  expect(() => engine.writeBible("w1", "../work.json", "{}")).toThrow();
  expect(() => engine.snapshot("w1")).not.toThrow();
});

test("앱 안의 편집 뒤 manuscript가 트리를 따라간다", async () => {
  engine.createWork("w2", { sample: true });
  engine.start("w2", { count: 1, backend: "mock" });
  await engine.wait("w2");
  engine.exportManuscript("w2");
  const s = engine.snapshot("w2");
  const last = s.scenes[s.scenes.length - 1]!;
  engine.edit("w2", last.id, "고친 본문.");
  const file = readFileSync(join(root, "w2", "manuscript", "01-ch1.md"), "utf8");
  expect(file).toContain("고친 본문.");
  expect(file).toContain(`<!-- scene ${last.id} -->`);
});

test("잘못된 작품 id는 거절한다", () => {
  expect(() => engine.open("../x")).toThrow();
});
