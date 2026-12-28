/**
 * Call data and answers of the MyQRLProof contract, written out by hand: one
 * word is 64 bytes on QRL 2.0. The tests hold the call data that web3 makes.
 */
import { normalizeQrlAddress } from "@/utils/web3/address";

export interface Seal {
  /** The address that sealed, with its checksum. */
  by: string;
  /** Time of the block, in seconds since 1970. */
  time: number;
  block: number;
}

/** The most seals the contract returns in one answer. */
export const PAGE = 100;

const SELECTOR = {
  seal: "bbf8f8fe",
  sealCount: "7aeb5b3b",
  sealOf: "b1efbe39",
  sealsOf: "01c0294f",
} as const;

const WORD = 128;
const word = (value: number): string => value.toString(16).padStart(WORD, "0");

/** A fingerprint: SHA-512 as 128 small hex digits, the text `sha512sum` prints. */
export const isFingerprint = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{128}$/.test(value) &&
  !/^0+$/.test(value);

export const sealData = (fingerprint: string): string => {
  // The contract refuses zero, and anything else here would seal nonsense.
  if (!isFingerprint(fingerprint)) throw new Error("Not a fingerprint");
  return `0x${SELECTOR.seal}${fingerprint}`;
};
export const sealCountData = (fingerprint: string): string =>
  `0x${SELECTOR.sealCount}${fingerprint}`;
export const sealOfData = (fingerprint: string, by: string): string =>
  `0x${SELECTOR.sealOf}${fingerprint}${by.slice(1).toLowerCase()}`;
export const sealsOfData = (
  fingerprint: string,
  from: number,
  max: number,
): string => `0x${SELECTOR.sealsOf}${fingerprint}${word(from)}${word(max)}`;

/** Splits an answer into words and refuses everything that is not a whole number of them. */
function wordsOf(answer: unknown): string[] {
  if (typeof answer !== "string" || !/^0x(?:[0-9a-fA-F]{128})+$/.test(answer))
    throw new Error("The contract did not answer");
  return answer.slice(2).match(/.{128}/g) ?? [];
}

function numberOf(value: string | undefined): number {
  if (value === undefined) throw new Error("Unexpected answer");
  const number = Number(BigInt(`0x${value}`));
  if (!Number.isSafeInteger(number))
    throw new Error("Unexpected number in the answer");
  return number;
}

function addressOf(value: string | undefined): string {
  const address = normalizeQrlAddress(`Q${(value ?? "").toLowerCase()}`);
  if (address === null) throw new Error("Unexpected address in the answer");
  return address;
}

export function readCount(answer: unknown): number {
  const words = wordsOf(answer);
  if (words.length !== 1) throw new Error("Unexpected answer");
  return numberOf(words[0]);
}

/** Null when this address never sealed the fingerprint. */
export function readMark(answer: unknown): Omit<Seal, "by"> | null {
  const words = wordsOf(answer);
  if (words.length !== 2) throw new Error("Unexpected answer");
  const time = numberOf(words[0]);
  return time === 0 ? null : { time, block: numberOf(words[1]) };
}

export function readSeals(answer: unknown): Seal[] {
  const [offset, size, ...rest] = wordsOf(answer);
  const count = numberOf(size);
  if (numberOf(offset) !== 64 || count > PAGE || rest.length !== 3 * count)
    throw new Error("Unexpected answer");
  return Array.from({ length: count }, (_, i) => {
    const seal = {
      by: addressOf(rest[3 * i]),
      time: numberOf(rest[3 * i + 1]),
      block: numberOf(rest[3 * i + 2]),
    };
    if (seal.time === 0) throw new Error("Unexpected answer");
    return seal;
  });
}
