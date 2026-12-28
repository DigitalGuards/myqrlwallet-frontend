import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockCall = jest.fn<() => Promise<unknown>>();
const mockGetBlock = jest.fn<(block: string) => Promise<unknown>>();
jest.mock("../web3Lazy", () => ({
  getQrlWeb3: () =>
    Promise.resolve({
      default: Object.assign(
        jest.fn(() => ({ qrl: { getBlock: mockGetBlock } })),
        { providers: { HttpProvider: jest.fn() } },
      ),
    }),
}));
jest.mock("../contractFactory", () => ({
  contractMethods: () => ({
    symbol: () => ({ call: () => mockCall() }),
    name: () => ({ call: () => mockCall() }),
  }),
}));

import {
  assertNodeCaughtUp,
  contractAnswered,
  fetchNftCollectionName,
  fetchTokenSymbol,
} from "../contractChecks";

const ADDRESS = `Q${"a".repeat(128)}`;
const RPC = "https://rpc.example";

/** The shapes @theqrl/web3 6.1.0 throws from a contract call, measured. */
const nodeError = (code: number, message: string) => ({
  name: "InvalidResponseError",
  code: 101,
  message: `Returned error: ${message}`,
  cause: { code, message },
});
const answers: [string, unknown][] = [
  [
    "a revert",
    {
      name: "ContractExecutionError",
      code: 310,
      message: "Error happened while trying to execute a function inside a smart contract",
      cause: { name: "Eip838ExecutionError", code: 3, message: "execution reverted" },
    },
  ],
  [
    "a revert that names a timeout",
    { code: 310, message: "Error happened", cause: { code: 3, message: "execution reverted: timeout" } },
  ],
  ["empty return data", { name: "AbiError", code: 205, message: "Parameter decoding error" }],
  ["an invalid opcode", nodeError(-32000, "invalid opcode: INVALID")],
  ["a call out of gas", nodeError(-32000, "out of gas")],
  ["a gas overflow", nodeError(-32000, "gas uint64 overflow")],
  ["a stack underflow", nodeError(-32000, "stack underflow (0 <=> 1)")],
];
const noAnswers: [string, unknown][] = [
  ["a node still syncing", nodeError(-32000, "header not found")],
  ["a pruned state", nodeError(-32000, "missing trie node abc")],
  ["a refused method", nodeError(-32601, "Method not allowed")],
  ["HTTP 401", { name: "HttpStatusError", code: 508, message: "HTTP STATUS ERROR", statusCode: 401 }],
  ["a lost connection", new TypeError("Failed to fetch")],
  ["an unknown error", new Error("something new")],
  ["text", "execution reverted"],
];

describe("contractAnswered", () => {
  it.each(answers)("takes %s as the contract's answer", (_name, error) => {
    expect(contractAnswered(error)).toBe(true);
  });

  it.each(noAnswers)("takes %s as no answer", (_name, error) => {
    expect(contractAnswered(error)).toBe(false);
  });
});

describe.each([
  ["fetchTokenSymbol", fetchTokenSymbol],
  ["fetchNftCollectionName", fetchNftCollectionName],
])("%s", (_name, read) => {
  beforeEach(() => {
    mockCall.mockReset();
  });

  it("returns the value", async () => {
    mockCall.mockResolvedValue("AAA");
    await expect(read(ADDRESS, RPC)).resolves.toBe("AAA");
  });

  it.each(answers)("returns undefined on %s", async (_case, error) => {
    mockCall.mockRejectedValue(error);
    await expect(read(ADDRESS, RPC)).resolves.toBeUndefined();
  });

  it.each(noAnswers)("throws on %s, so the saved entry stays", async (_case, error) => {
    mockCall.mockRejectedValue(error);
    await expect(read(ADDRESS, RPC)).rejects.toBe(error);
  });
});

describe("assertNodeCaughtUp", () => {
  const headOfAge = (seconds: number) => ({
    timestamp: BigInt(Math.floor(Date.now() / 1000) - seconds),
  });

  it.each([
    ["now", 0],
    ["an hour ago", 3600],
  ])("accepts a head of %s", async (_name, age) => {
    mockGetBlock.mockResolvedValue(headOfAge(age));
    await expect(assertNodeCaughtUp(RPC)).resolves.toBeUndefined();
    expect(mockGetBlock).toHaveBeenLastCalledWith("latest");
  });

  it.each([
    ["two days ago", headOfAge(2 * 86_400)],
    ["block 0 without a time", { timestamp: BigInt(0) }],
    ["an answer without a time", {}],
  ])("refuses a head of %s", async (_name, head) => {
    mockGetBlock.mockResolvedValue(head);
    await expect(assertNodeCaughtUp(RPC)).rejects.toThrow("still catching up");
  });

  it("passes an RPC error on", async () => {
    mockGetBlock.mockRejectedValue(new Error("failed to fetch"));
    await expect(assertNodeCaughtUp(RPC)).rejects.toThrow("failed to fetch");
  });
});
