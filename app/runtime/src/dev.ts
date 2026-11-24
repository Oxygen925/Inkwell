// 화면 확인용 실행: mock 응답을 천천히 흘려 스트리밍이 보이게 한다.
// --port <n>, --works <dir> 로 포트와 작품 폴더를, --delay <ms>로 mock 조각 사이 지연을 바꿀 수 있다 (사용자 서버와 겹치지 않게).
const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
process.env.HARNESS_MOCK_DELAY ??= arg("--delay") ?? "30";
if (arg("--port")) process.env.HARNESS_PORT = arg("--port");
if (arg("--works")) process.env.HARNESS_WORKS = arg("--works");
await import("./server.ts");
export {};
