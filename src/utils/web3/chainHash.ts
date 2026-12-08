/**
 * Block and transaction hashes on the QRL 2.0 network the wallet talks to:
 * 64 bytes (Keccak-512), written as `0x` and 128 hex digits.
 */
export const CHAIN_HASH_HEX_LENGTH = 128;
export const CHAIN_HASH_PATTERN = /^0x[0-9a-fA-F]{128}$/;

/** A 64-byte hash (hex string or bytes) as lowercase hex, or null for anything else. */
export function normalizeChainHash(value: unknown): string | null {
  if (value instanceof Uint8Array) {
    return value.length * 2 === CHAIN_HASH_HEX_LENGTH
      ? `0x${Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("")}`
      : null;
  }
  return typeof value === "string" && CHAIN_HASH_PATTERN.test(value)
    ? value.toLowerCase()
    : null;
}
