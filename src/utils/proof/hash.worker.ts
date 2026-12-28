/** Takes the fingerprint of one file away from the page's own thread. */
import { fingerprintOf } from "../signing/fileFingerprint";

export type FromWorker =
  | { done: number }
  | { fingerprint: string }
  | { failed: true };

const post = (message: FromWorker) => {
  self.postMessage(message);
};

self.addEventListener("message", (event: MessageEvent<Blob>) => {
  fingerprintOf(event.data, (done) => {
    post({ done });
  }).then(
    (fingerprint) => {
      post({ fingerprint });
    },
    () => {
      post({ failed: true });
    },
  );
});
