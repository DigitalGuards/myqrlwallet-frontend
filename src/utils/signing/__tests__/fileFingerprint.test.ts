import { createHash, randomFillSync } from "node:crypto";
import { CHUNK, fingerprintOf } from "../fileFingerprint";

const bytes = randomFillSync(new Uint8Array(CHUNK + 300));
const want = (part: Uint8Array) =>
  createHash("sha512").update(part).digest("hex");

it.each([
  1, 111, 112, 113, 127, 128, 129, 255, 256, 4096,
  CHUNK - 1, CHUNK, CHUNK + 1,
])("is plain SHA-512 of %d bytes", async (size) => {
  const part = bytes.slice(0, size);
  expect(await fingerprintOf(new Blob([part]))).toBe(want(part));
});

it.each([1, 7, 127, 128, 129, 999, 1000, 1001])(
  "is the same number in pieces of %d bytes, and the progress ends at the size",
  async (chunk) => {
    const part = bytes.slice(0, 1000);
    const seen: number[] = [];
    expect(
      await fingerprintOf(new Blob([part]), (done) => seen.push(done), chunk),
    ).toBe(want(part));
    expect(seen[seen.length - 1]).toBe(1000);
  },
);

it("fails on a file that ends early", async () => {
  const short = new Blob(["0123456789"]);
  jest.spyOn(short, "slice").mockReturnValue(new Blob([]));
  await expect(fingerprintOf(short)).rejects.toThrow("to its end");
});
