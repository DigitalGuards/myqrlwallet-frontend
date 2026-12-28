import { ask } from "../rpc";

const answers: Array<() => Response | Promise<Response>> = [];
const asked: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  answers.length = 0;
  asked.length = 0;
  jest.useFakeTimers({ now: 5000 });
  jest.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
    const body: unknown =
      typeof init?.body === "string" ? JSON.parse(init.body) : null;
    asked.push({ url: url instanceof Request ? url.url : url.toString(), body });
    const next = answers.shift();
    if (!next) throw new Error("No answer prepared");
    return Promise.resolve(next());
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const json = (body: unknown, init?: ResponseInit) => () =>
  new Response(JSON.stringify(body), init);
const settle = async <T>(promise: Promise<T>): Promise<T> => {
  promise.catch(() => undefined);
  await jest.advanceTimersByTimeAsync(1000);
  return promise;
};

it("asks once and takes the server's clock", async () => {
  const date = "Sun, 27 Dec 2026 00:00:00 GMT";
  answers.push(json({ result: "0x1" }, { headers: { date } }));
  expect(await settle(ask("https://rpc.example", "qrl_chainId", []))).toEqual({
    result: "0x1",
    now: Date.parse(date),
  });
  expect(asked).toEqual([
    {
      url: "https://rpc.example",
      body: { jsonrpc: "2.0", id: 1, method: "qrl_chainId", params: [] },
    },
  ]);
});

it("uses this device's clock when the server tells none", async () => {
  answers.push(json({ result: null }));
  expect(await settle(ask("https://rpc.example", "x", []))).toEqual({
    result: null,
    now: 5000,
  });
});

it.each<[string, () => Response | Promise<Response>]>([
  ["no connection", () => Promise.reject(new Error("offline"))],
  ["a refusal", json({}, { status: 429 })],
  ["an error in the answer", json({ error: { code: 1 }, result: null })],
  ["no result", json({ id: 1 })],
  ["something else than JSON", () => new Response("<html>")],
])("asks a second time after %s, and then gives up", async (_name, bad) => {
  answers.push(bad, json({ result: 7 }));
  expect((await settle(ask("https://rpc.example", "x", []))).result).toBe(7);
  answers.push(bad, bad);
  await expect(settle(ask("https://rpc.example", "x", []))).rejects.toThrow();
  expect(asked).toHaveLength(4);
});
