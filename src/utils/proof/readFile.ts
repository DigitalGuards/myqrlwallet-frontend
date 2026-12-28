import { isRecord } from "@/utils/guards";
import { isFingerprint } from "./calls";
import HashWorker from "./hash.worker?worker";

/**
 * Takes the fingerprint in the background, so the page stays smooth. The bytes
 * never leave this device. An aborted reading never settles.
 */
export function readFile(
  file: Blob,
  onProgress: (part: number) => void,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new HashWorker();
    const stop = () => {
      worker.terminate();
    };
    const fail = () => {
      stop();
      reject(new Error("The file could not be read"));
    };
    signal.addEventListener("abort", stop, { once: true });
    worker.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (isRecord(data) && typeof data["done"] === "number") {
        onProgress(data["done"] / file.size);
      } else if (isRecord(data) && isFingerprint(data["fingerprint"])) {
        stop();
        resolve(data["fingerprint"]);
      } else fail();
    });
    worker.addEventListener("error", fail);
    worker.postMessage(file);
  });
}
