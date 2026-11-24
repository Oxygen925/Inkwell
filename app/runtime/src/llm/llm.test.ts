import { describe, expect, test } from "bun:test";
import { pkceChallenge } from "./siwc/auth.ts";
import { toResponsesInput } from "./siwc/backend.ts";
import { parseSSE } from "./sse.ts";

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

describe("parseSSE", () => {
  test("청크 경계와 CRLF, 주석, event 필드", async () => {
    const out = [];
    for await (const m of parseSSE(streamOf(": ping\r\n", "event: a\r\ndata: {\"x\"", ":1}\r\n\r\ndata: [DONE]\n\n"))) {
      out.push(m);
    }
    expect(out).toEqual([
      { event: "a", data: '{"x":1}' },
      { event: undefined, data: "[DONE]" },
    ]);
  });

  test("마지막 빈 줄 없이 끝나는 스트림", async () => {
    const out = [];
    for await (const m of parseSSE(streamOf("data: tail"))) out.push(m.data);
    expect(out).toEqual(["tail"]);
  });
});

describe("pkceChallenge", () => {
  test("RFC 7636 부록 B 예시", async () => {
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});

describe("toResponsesInput", () => {
  test("system은 instructions로, 나머지는 순서 유지", () => {
    const r = toResponsesInput([
      { role: "system", content: "A" },
      { role: "user", content: "u1" },
      { role: "system", content: "B" },
      { role: "assistant", content: "a1" },
    ]);
    expect(r.instructions).toBe("A\n\nB");
    expect(r.input).toEqual([
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" },
    ]);
  });

  test("system이 없으면 instructions 생략", () => {
    expect(toResponsesInput([{ role: "user", content: "x" }]).instructions).toBeUndefined();
  });
});
