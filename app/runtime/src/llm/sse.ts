// 최소 SSE 파서. data 줄만 모아 이벤트 단위로 내보낸다.

export interface SSEMessage {
  event?: string;
  data: string;
}

export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEMessage> {
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | undefined;
  let data: string[] = [];

  const flush = function* (): Generator<SSEMessage> {
    if (data.length > 0) yield { event, data: data.join("\n") };
    event = undefined;
    data = [];
  };

  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      let line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line === "") {
        yield* flush();
      } else if (line.startsWith(":")) {
        // comment / keep-alive
      } else {
        const idx = line.indexOf(":");
        const field = idx < 0 ? line : line.slice(0, idx);
        let value = idx < 0 ? "" : line.slice(idx + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "data") data.push(value);
        else if (field === "event") event = value;
      }
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0 && buffer.startsWith("data:")) {
    data.push(buffer.slice(5).trimStart());
  }
  yield* flush();
}
