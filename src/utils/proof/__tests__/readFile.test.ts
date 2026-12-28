import { readFile } from "../readFile";
import { FP } from "@/test-utils/proof";

class MockWorker extends EventTarget {
  postMessage = jest.fn((_message: unknown) => undefined);
  terminate = jest.fn(() => undefined);
  reply(data: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}
const mockWorkers: MockWorker[] = [];
jest.mock(
  "../hash.worker?worker",
  () =>
    jest.fn(() => {
      const worker = new MockWorker();
      mockWorkers.push(worker);
      return worker;
    }),
  { virtual: true },
);

const file = new Blob(["0123456789"]);
function start() {
  const control = new AbortController();
  const parts: number[] = [];
  const done = readFile(file, (part) => parts.push(part), control.signal);
  const worker = mockWorkers[mockWorkers.length - 1];
  if (!worker) throw new Error("Expected a worker");
  return { control, parts, done, worker };
}

it("hands the file to a worker, reports the progress and ends the worker", async () => {
  const { parts, done, worker } = start();
  expect(worker.postMessage).toHaveBeenCalledWith(file);
  worker.reply({ done: 4 });
  worker.reply({ done: 10 });
  expect(worker.terminate).not.toHaveBeenCalled();
  worker.reply({ fingerprint: FP });
  await expect(done).resolves.toBe(FP);
  expect(parts).toEqual([0.4, 1]);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it.each([{ failed: true }, { fingerprint: "1234" }, null])(
  "fails on %p",
  async (data) => {
    const { done, worker } = start();
    worker.reply(data);
    await expect(done).rejects.toThrow("The file could not be read");
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  },
);

it("fails when the worker does not start, and stops when nobody waits", async () => {
  const broken = start();
  broken.worker.dispatchEvent(new Event("error"));
  await expect(broken.done).rejects.toThrow("The file could not be read");
  const left = start();
  left.control.abort();
  expect(left.worker.terminate).toHaveBeenCalledTimes(1);
});
