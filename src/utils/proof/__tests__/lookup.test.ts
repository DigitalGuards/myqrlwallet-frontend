import { isRecord } from "@/utils/guards";
import { lookUp, proofNetwork, sealBy, type Ask } from "../lookup";
import { CONTRACT, FP, NOW, page, word } from "@/test-utils/proof";

const A = CONTRACT.slice(1).toLowerCase();
const B = "ab".repeat(64);
const GENESIS = `0x${"0d".repeat(64)}`;
const NETWORK = {
  contract: CONTRACT,
  chainId: "0x7e7e",
  genesisHash: GENESIS,
  url: "https://rpc.example",
};

/** A network made of fixed answers. `calls` holds the data of every contract call. */
function network(answers: Record<string, unknown>, now = NOW * 1000) {
  const calls: string[] = [];
  const request: Ask = (method, params) => {
    let key = method;
    if (method === "qrl_call") {
      const [tx, block] = params;
      if (!isRecord(tx) || typeof tx["data"] !== "string")
        throw new Error("Unexpected call");
      expect(tx["to"]).toBe(CONTRACT);
      expect(block).toBe("latest");
      calls.push(tx["data"]);
      key = tx["data"].slice(2, 10);
    }
    if (method === "qrl_getBlockByNumber" && params[0] === "0x0")
      key = "first block";
    const result = key in answers ? answers[key] : { missing: key };
    return result instanceof Error
      ? Promise.reject(result)
      : Promise.resolve({ result, now });
  };
  return { request, calls };
}
const head = (time = NOW - 30) => ({
  number: "0x5530",
  timestamp: `0x${time.toString(16)}`,
});
const good = {
  qrl_chainId: "0x7e7e",
  "first block": { number: "0x0", hash: GENESIS },
  qrl_getBlockByNumber: head(),
};
/** The same chain id on a chain that was started anew. */
const anew = {
  "first block": { number: "0x0", hash: `0x${"0e".repeat(64)}` },
};

it("sealed: the oldest first, and the own seal whatever its spelling", async () => {
  const { request } = network({
    ...good,
    "01c0294f": page([A, NOW, 7], [B, NOW + 60, 8]),
  });
  const answer = await lookUp(NETWORK, FP, `Q${B.toUpperCase()}`, request);
  expect(answer).toMatchObject({
    kind: "sealed",
    count: 2,
    seals: [{ by: CONTRACT, block: 7 }, { block: 8 }],
    mine: { block: 8 },
  });
  expect(
    await lookUp(NETWORK, FP, `Q${"cd".repeat(64)}`, request),
  ).toMatchObject({ kind: "sealed", mine: null });
});

it("more than a page: the count and the own seal are asked for", async () => {
  const crowd = Array.from({ length: 100 }, (_, i): [string, number, number] => [
    word(i + 1),
    NOW,
    9,
  ]);
  const { request, calls } = network({
    ...good,
    "01c0294f": page(...crowd),
    "7aeb5b3b": `0x${word(250)}`,
    b1efbe39: `0x${word(NOW + 5)}${word(11)}`,
  });
  expect(await lookUp(NETWORK, FP, CONTRACT, request)).toMatchObject({
    kind: "sealed",
    count: 250,
    mine: { by: CONTRACT, time: NOW + 5, block: 11 },
  });
  expect(calls).toHaveLength(3);
});

it("says who asked and how far the network is when nothing is sealed", async () => {
  const { request } = network({ ...good, "01c0294f": page() });
  expect(await lookUp(NETWORK, FP, null, request)).toEqual({
    kind: "none",
    block: 0x5530,
    time: NOW - 30,
  });
});

// The worst thing the wallet can say is "not sealed" without knowing it.
it.each<[string, Record<string, unknown>]>([
  ["there is no contract", { "01c0294f": "0x" }],
  ["the call fails", { "01c0294f": new Error("429") }],
  ["it is another network", { qrl_chainId: "0x1" }],
  ["the network has no name", { qrl_chainId: null }],
  ["the network was started anew", anew],
  ["there is no first block", { "first block": null }],
  ["there is no newest block", { qrl_getBlockByNumber: null }],
  ["the network has stopped", { qrl_getBlockByNumber: head(NOW - 1000) }],
  ["the block call fails", { qrl_getBlockByNumber: new Error("x") }],
])("could not check when %s", async (_name, answers) => {
  const { request } = network({ ...good, "01c0294f": page(), ...answers });
  expect((await lookUp(NETWORK, FP, null, request)).kind).toBe("unknown");
});

it("counts a seal it found even when the network has stopped", async () => {
  const { request } = network({
    ...good,
    qrl_getBlockByNumber: head(1),
    "01c0294f": page([A, NOW, 7]),
  });
  expect((await lookUp(NETWORK, FP, null, request)).kind).toBe("sealed");
});

it("asks for the seal of one address", async () => {
  const mark = `0x${word(NOW)}${word(12)}`;
  const of = (answers: Record<string, unknown>) =>
    sealBy(NETWORK, FP, CONTRACT, network({ ...good, ...answers }).request);
  expect(await of({ b1efbe39: mark })).toEqual({ time: NOW, block: 12 });
  expect(await of({ b1efbe39: `0x${word(0)}${word(0)}` })).toBeNull();
  await expect(of({ b1efbe39: "0x" })).rejects.toThrow();
  await expect(of({ b1efbe39: mark, qrl_chainId: "0x1" })).rejects.toThrow();
  await expect(of({ b1efbe39: mark, ...anew })).rejects.toThrow();
});

it("needs a contract, a chain, its first block and an address to ask", () => {
  const config = {
    id: "TEST_NET_V3",
    url: "https://rpc.example",
    name: "Test",
    explorer: "",
    expectedChainId: "0x7e7e",
    genesisHash: GENESIS,
    qrns: { expectedChainId: "", registry: "" },
  };
  expect(proofNetwork(config, CONTRACT)).toEqual(NETWORK);
  expect(proofNetwork(config, "")).toBeNull();
  expect(proofNetwork(undefined, CONTRACT)).toBeNull();
  expect(proofNetwork({ ...config, url: "" }, CONTRACT)).toBeNull();
  expect(proofNetwork({ ...config, expectedChainId: "" }, CONTRACT)).toBeNull();
  expect(proofNetwork({ ...config, genesisHash: "" }, CONTRACT)).toBeNull();
});
