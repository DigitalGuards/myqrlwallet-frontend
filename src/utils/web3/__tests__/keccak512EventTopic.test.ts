/**
 * Token creation finds its factory's TokenCreated log by topic 0. On QRL 2.0
 * that topic is the whole 64-byte Keccak-512 hash of the event signature, the
 * value Hyperion 0.4.0 prints with --hashes for the factory's event.
 */
import { describe, expect, it } from "@jest/globals";
import Web3 from "@theqrl/web3";
import { normalizeQrlVm64Topic } from "../address";

const TOKEN_CREATED_TOPIC =
  "0x44fef96adb1b4a2eb71c4e3c7725a2f2adf6012b278870160d5f49a5e5686366ca1770b8242a7ce03cee05074d0fadbdf0c23612e92fefd8eb3303fa5653ac27";

describe("TokenCreated event topic", () => {
  it("is the full Keccak-512 signature hash the compiler emits", () => {
    // Encoding needs no network: any provider call fails the test.
    const web3 = new Web3({
      request: () => Promise.reject(new Error("Unexpected RPC")),
    });
    const topic = web3.qrl.abi.encodeEventSignature(
      "TokenCreated(address,address)",
    );
    expect(topic).toBe(TOKEN_CREATED_TOPIC);
    expect(normalizeQrlVm64Topic(topic)).toBe(TOKEN_CREATED_TOPIC);
    expect(web3.utils.keccak512("TokenCreated(address,address)")).toBe(
      TOKEN_CREATED_TOPIC,
    );
  });
});
