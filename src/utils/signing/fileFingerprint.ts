import { sha512 } from "@noble/hashes/sha2.js";

/** Files are read in pieces of this size, so a video of many gigabytes works too. */
export const CHUNK = 4 * 1024 * 1024;

/** SHA-512 of the bytes, the number `sha512sum` prints for the same file. */
export async function fingerprintOf(
  file: Blob,
  onProgress: (done: number) => void = () => undefined,
  chunk = CHUNK,
): Promise<string> {
  const hash = sha512.create();
  let done = 0;
  while (done < file.size) {
    const piece = await file.slice(done, done + chunk).arrayBuffer();
    if (piece.byteLength === 0)
      throw new Error("The file could not be read to its end");
    hash.update(new Uint8Array(piece));
    done += piece.byteLength;
    onProgress(done);
  }
  return Array.from(hash.digest(), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
