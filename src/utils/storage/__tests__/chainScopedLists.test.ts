const mockNetworks: { id: string; genesisHash?: string }[] = [];

jest.mock("@/config", () => ({
  QRL_PROVIDER: { TEST_NET_V3: { id: "TEST_NET_V3" }, TEST_NET: { id: "TEST_NET" } },
  get AVAILABLE_NETWORKS() {
    return mockNetworks;
  },
  SERVER_URL: "https://server.invalid",
}));
jest.mock("@/config/runtimeProfile", () => ({
  IS_V3_PROFILE: true,
  profileStorageKey: (key: string) => key,
}));
let mockEpoch = "epoch-1";
jest.mock("@/utils/walletEpoch", () => ({
  INITIAL_WALLET_EPOCH: "legacy",
  getWalletEpoch: () => mockEpoch,
  isWalletEpochCurrent: (epoch: string) => epoch === mockEpoch,
}));
jest.mock("@/utils/web3/contractChecks", () => ({
  assertNodeCaughtUp: jest.fn(),
  hasContractCode: jest.fn(),
  fetchTokenSymbol: jest.fn(),
  fetchNftCollectionName: jest.fn(),
}));

import StorageUtil from "../storage";
import {
  migrateLegacyNftLists,
  migrateLegacyTokenLists,
} from "../chainScopedMigration";
import {
  assertNodeCaughtUp,
  fetchNftCollectionName,
  fetchTokenSymbol,
  hasContractCode,
} from "@/utils/web3/contractChecks";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length(): number {
    return this.values.size;
  }
  clear(): void {
    this.values.clear();
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const NET = "TEST_NET_V3";
const HASH_A = `0x${"aa".repeat(64)}`;
const HASH_B = `0x${"bb".repeat(64)}`;
const TAG_A = `g${"aa".repeat(8)}`;
const TAG_B = `g${"bb".repeat(8)}`;
const ACCOUNT = `Q${"1".repeat(128)}`;
const OTHER = `Q${"2".repeat(128)}`;
const RPC = "https://rpc.invalid";
const T1 = `Q${"a".repeat(40)}`;
const T2 = `Q${"b".repeat(40)}`;
const T3 = `Q${"c".repeat(40)}`;

const wrapped = (value: unknown) =>
  JSON.stringify({ value, timestamp: Date.now(), version: "v1" });
const stored = (key: string): unknown => {
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  const parsed: unknown = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null && "value" in parsed
    ? parsed.value
    : undefined;
};
const legacy = (identifier: string, account = ACCOUNT) =>
  `${NET}_${account.toLowerCase()}_${identifier}`;
const tagged = (tag: string, identifier: string, account = ACCOUNT) =>
  `${NET}_${account.toLowerCase()}_${tag}_${identifier}`;

const allKeys = (): string[] =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "");

const caughtUpMock = jest.mocked(assertNodeCaughtUp);
const codeMock = jest.mocked(hasContractCode);
const symbolMock = jest.mocked(fetchTokenSymbol);
const nameMock = jest.mocked(fetchNftCollectionName);

function setGenesis(hash: string | undefined) {
  mockNetworks.length = 0;
  mockNetworks.push({ id: NET, genesisHash: hash });
}

beforeEach(() => {
  mockEpoch = "epoch-1";
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: new MemoryStorage(),
  });
  setGenesis(HASH_A);
  caughtUpMock.mockReset();
  codeMock.mockReset();
  symbolMock.mockReset();
  nameMock.mockReset();
});

describe("chain-tagged list keys", () => {
  it("keeps a list saved under one block 0 hash out of another chain", async () => {
    await StorageUtil.updateTokenList(NET, ACCOUNT, [{ address: T1 }]);
    await StorageUtil.updateNftList(NET, ACCOUNT, [{ contractAddress: T1, tokenId: "1" }]);
    await StorageUtil.hideToken(NET, ACCOUNT, T1);
    await StorageUtil.hideNft(NET, ACCOUNT, `${T1}:1`);
    expect(stored(tagged(TAG_A, "TOKEN_LIST"))).toBeUndefined();
    expect(stored(tagged(TAG_A, "TOKEN_LIST_V3"))).toEqual([{ address: T1 }]);
    expect(stored(tagged(TAG_A, "NFT_LIST_V3"))).toBeDefined();
    expect(stored(tagged(TAG_A, "HIDDEN_TOKENS_V3"))).toBeDefined();
    expect(stored(tagged(TAG_A, "HIDDEN_NFTS_V3"))).toBeDefined();

    setGenesis(HASH_B);
    expect(await StorageUtil.getTokenList(NET, ACCOUNT)).toEqual([]);
    expect(await StorageUtil.getNftList(NET, ACCOUNT)).toEqual([]);
    expect(await StorageUtil.getHiddenTokens(NET, ACCOUNT)).toEqual([]);
    expect(await StorageUtil.getHiddenNfts(NET, ACCOUNT)).toEqual([]);
    await StorageUtil.updateTokenList(NET, ACCOUNT, [{ address: T2 }]);
    expect(stored(tagged(TAG_B, "TOKEN_LIST_V3"))).toEqual([{ address: T2 }]);

    setGenesis(HASH_A);
    expect(await StorageUtil.getTokenList(NET, ACCOUNT)).toEqual([{ address: T1 }]);
  });

  it("keeps today's key format when the network has no pinned genesis hash", async () => {
    for (const hash of [undefined, ""]) {
      localStorage.clear();
      setGenesis(hash);
      await StorageUtil.updateTokenList(NET, ACCOUNT, [{ address: T1 }]);
      await StorageUtil.updateNftList(NET, ACCOUNT, []);
      await StorageUtil.hideToken(NET, ACCOUNT, T1);
      await StorageUtil.hideNft(NET, ACCOUNT, "k");
      expect(allKeys().sort()).toEqual(
        [
          legacy("TOKEN_LIST_V3"),
          legacy("NFT_LIST_V3"),
          legacy("HIDDEN_TOKENS_V3"),
          legacy("HIDDEN_NFTS_V3"),
        ].sort(),
      );
      // Nothing is pending without a tag.
      expect(StorageUtil.hasLegacyScopedList("token", NET, ACCOUNT)).toBe(false);
    }
  });

  it("clearAllTokenData and clearAllNftData remove tagged keys", () => {
    for (const key of [
      tagged(TAG_A, "TOKEN_LIST_V3"),
      tagged(TAG_B, "HIDDEN_TOKENS_V3", OTHER),
      tagged(TAG_A, "NFT_LIST_V3"),
      tagged(TAG_B, "HIDDEN_NFTS_V3", OTHER),
      legacy("TOKEN_LIST_V3"),
    ]) {
      localStorage.setItem(key, wrapped([]));
    }
    localStorage.setItem("unrelated", "x");
    StorageUtil.clearAllTokenData();
    StorageUtil.clearAllNftData();
    expect(allKeys()).toEqual(["unrelated"]);
  });

  it("account clears remove every variant of that account and nothing of others", async () => {
    const kinds = ["TOKEN_LIST_V3", "NFT_LIST_V3", "HIDDEN_TOKENS_V3", "HIDDEN_NFTS_V3"];
    for (const identifier of kinds) {
      for (const account of [ACCOUNT, OTHER]) {
        localStorage.setItem(legacy(identifier, account), wrapped([]));
        localStorage.setItem(tagged(TAG_A, identifier, account), wrapped([]));
        localStorage.setItem(tagged(TAG_B, identifier, account), wrapped([]));
      }
    }
    await StorageUtil.clearTokenList(NET, ACCOUNT);
    await StorageUtil.clearNftList(NET, ACCOUNT);
    const left = allKeys();
    for (const identifier of ["TOKEN_LIST_V3", "NFT_LIST_V3"]) {
      expect(left).not.toContain(legacy(identifier));
      expect(left).not.toContain(tagged(TAG_A, identifier));
      expect(left).not.toContain(tagged(TAG_B, identifier));
      expect(left).toContain(legacy(identifier, OTHER));
      expect(left).toContain(tagged(TAG_A, identifier, OTHER));
      expect(left).toContain(tagged(TAG_B, identifier, OTHER));
    }
    // The hidden lists of the account stay until their own clear.
    expect(left).toContain(tagged(TAG_B, "HIDDEN_TOKENS_V3"));
    expect(left).toHaveLength(kinds.length * 6 - 6);
  });

  it("hidden clears reset the current chain and remove the account legacy key", async () => {
    for (const identifier of ["HIDDEN_TOKENS_V3", "HIDDEN_NFTS_V3"]) {
      localStorage.setItem(legacy(identifier), wrapped(["x"]));
      localStorage.setItem(tagged(TAG_A, identifier), wrapped(["x"]));
      localStorage.setItem(tagged(TAG_B, identifier), wrapped(["x"]));
      localStorage.setItem(legacy(identifier, OTHER), wrapped(["x"]));
    }
    await StorageUtil.clearHiddenTokens(NET, ACCOUNT);
    await StorageUtil.clearHiddenNfts(NET, ACCOUNT);
    expect(allKeys().sort()).toEqual(
      [
        tagged(TAG_B, "HIDDEN_TOKENS_V3"),
        tagged(TAG_B, "HIDDEN_NFTS_V3"),
        legacy("HIDDEN_TOKENS_V3", OTHER),
        legacy("HIDDEN_NFTS_V3", OTHER),
      ].sort(),
    );
  });
});

describe("saved lists at any age", () => {
  const sevenHoursOld = (value: unknown) =>
    JSON.stringify({ value, timestamp: Date.now() - 7 * 60 * 60 * 1000, version: "v1" });

  it("reads the tagged lists and keeps their keys", async () => {
    localStorage.setItem(tagged(TAG_A, "TOKEN_LIST_V3"), sevenHoursOld([{ address: T1 }]));
    localStorage.setItem(tagged(TAG_A, "HIDDEN_TOKENS_V3"), sevenHoursOld([T2]));
    localStorage.setItem(tagged(TAG_A, "NFT_LIST_V3"), sevenHoursOld([{ contractAddress: T1, tokenId: "1" }]));
    localStorage.setItem(tagged(TAG_A, "HIDDEN_NFTS_V3"), sevenHoursOld([`${T2}:1`]));
    expect(await StorageUtil.getTokenList(NET, ACCOUNT)).toEqual([{ address: T1 }]);
    expect(await StorageUtil.getHiddenTokens(NET, ACCOUNT)).toEqual([T2]);
    expect(await StorageUtil.getNftList(NET, ACCOUNT)).toEqual([{ contractAddress: T1, tokenId: "1" }]);
    expect(await StorageUtil.getHiddenNfts(NET, ACCOUNT)).toEqual([`${T2}:1`]);
    await StorageUtil.hideToken(NET, ACCOUNT, T3);
    await StorageUtil.hideNft(NET, ACCOUNT, `${T3}:1`);
    expect(stored(tagged(TAG_A, "HIDDEN_TOKENS_V3"))).toEqual([T2, T3.toLowerCase()]);
    expect(stored(tagged(TAG_A, "HIDDEN_NFTS_V3"))).toEqual([`${T2}:1`, `${T3}:1`.toLowerCase()]);
  });

  it("reads the untagged and global lists an older version saved", () => {
    localStorage.setItem(legacy("TOKEN_LIST_V3"), sevenHoursOld([{ address: T1 }]));
    localStorage.setItem("TOKEN_LIST_V3", sevenHoursOld([{ address: T2 }]));
    localStorage.setItem("HIDDEN_TOKENS_V3", sevenHoursOld([T3]));
    expect(StorageUtil.getLegacyScopedList("token", NET, ACCOUNT)).toEqual([{ address: T1 }]);
    expect(StorageUtil.getLegacyGlobalTokenList()).toEqual([{ address: T2 }]);
    expect(StorageUtil.getLegacyGlobalHiddenTokens()).toEqual([T3]);
    StorageUtil.mergeIntoLegacyTokenList(NET, ACCOUNT, [{ address: T3 }]);
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual([{ address: T1 }, { address: T3 }]);
  });
});

describe("migration of untagged token lists", () => {
  const savedTokens = [
    { address: T1, symbol: "AAA" },
    { address: T2, symbol: "BBB" },
    { address: T3, symbol: "CCC" },
  ];

  it("keeps matching tokens, drops no-code and changed-symbol tokens, then deletes the legacy key", async () => {
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(savedTokens));
    codeMock.mockImplementation((address) => Promise.resolve(address !== T2));
    symbolMock.mockImplementation((address) => Promise.resolve(address === T1 ? "AAA" : "ZZZ"));
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "TOKEN_LIST_V3"))).toEqual([savedTokens[0]]);
    expect(localStorage.getItem(legacy("TOKEN_LIST_V3"))).toBeNull();
  });

  it("on an RPC error keeps the legacy key and writes nothing", async () => {
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(savedTokens));
    codeMock.mockResolvedValue(true);
    symbolMock.mockImplementation((address) =>
      address === T3 ? Promise.reject(new Error("network error")) : Promise.resolve("AAA"),
    );
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(localStorage.getItem(tagged(TAG_A, "TOKEN_LIST_V3"))).toBeNull();
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual(savedTokens);

    codeMock.mockRejectedValue(new Error("timeout"));
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(localStorage.getItem(tagged(TAG_A, "TOKEN_LIST_V3"))).toBeNull();
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual(savedTokens);

    // The next load retries and completes.
    codeMock.mockResolvedValue(true);
    symbolMock.mockImplementation((address) =>
      Promise.resolve(savedTokens.find((t) => t.address === address)?.symbol ?? ""),
    );
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "TOKEN_LIST_V3"))).toEqual(savedTokens);
    expect(localStorage.getItem(legacy("TOKEN_LIST_V3"))).toBeNull();
  });

  it("waits for a node that is still catching up and has no code for any contract yet", async () => {
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(savedTokens));
    caughtUpMock.mockRejectedValueOnce(new Error("The node is still catching up"));
    codeMock.mockResolvedValue(false);
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(localStorage.getItem(tagged(TAG_A, "TOKEN_LIST_V3"))).toBeNull();
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual(savedTokens);

    codeMock.mockResolvedValue(true);
    symbolMock.mockImplementation((address) =>
      Promise.resolve(savedTokens.find((t) => t.address === address)?.symbol),
    );
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "TOKEN_LIST_V3"))).toEqual(savedTokens);
    expect(localStorage.getItem(legacy("TOKEN_LIST_V3"))).toBeNull();
  });

  it("drops a token whose symbol() reverts and keeps the rest", async () => {
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(savedTokens));
    codeMock.mockResolvedValue(true);
    symbolMock.mockImplementation((address) =>
      Promise.resolve(address === T2 ? undefined : savedTokens.find((t) => t.address === address)?.symbol),
    );
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "TOKEN_LIST_V3"))).toEqual([savedTokens[0], savedTokens[2]]);
    expect(localStorage.getItem(legacy("TOKEN_LIST_V3"))).toBeNull();
  });

  it("matches the symbol after trim and ignoring case, and checks each address once", async () => {
    localStorage.setItem(
      legacy("TOKEN_LIST_V3"),
      wrapped([
        { address: T1, symbol: "AAA" },
        { address: T1.toUpperCase().replace("Q", "q"), symbol: "AAA" },
      ]),
    );
    codeMock.mockResolvedValue(true);
    symbolMock.mockResolvedValue("  aaa ");
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(codeMock).toHaveBeenCalledTimes(1);
    expect(stored(tagged(TAG_A, "TOKEN_LIST_V3"))).toHaveLength(1);
  });

  it("defers when one call exceeds its own timeout", async () => {
    jest.useFakeTimers();
    try {
      localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(savedTokens));
      codeMock.mockReturnValue(new Promise(() => undefined));
      const run = migrateLegacyTokenLists(NET, ACCOUNT, RPC);
      await jest.advanceTimersByTimeAsync(8001);
      await run;
      expect(localStorage.getItem(tagged(TAG_A, "TOKEN_LIST_V3"))).toBeNull();
      expect(stored(legacy("TOKEN_LIST_V3"))).toEqual(savedTokens);
    } finally {
      jest.useRealTimers();
    }
  });

  it("runs at most four checks at a time and stops at the first transient failure", async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      address: `Q${String(i).repeat(40)}`,
      symbol: "S",
    }));
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(many));
    let active = 0;
    let peak = 0;
    let started = 0;
    codeMock.mockImplementation(async () => {
      started += 1;
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (started === 5) throw new Error("failed to fetch");
      return true;
    });
    symbolMock.mockResolvedValue("S");
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(peak).toBeLessThanOrEqual(4);
    expect(started).toBeLessThan(10);
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual(many);
    expect(localStorage.getItem(tagged(TAG_A, "TOKEN_LIST_V3"))).toBeNull();
  });

  it("writes nothing and keeps the keys when the wallet epoch changed during the checks", async () => {
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(savedTokens));
    codeMock.mockImplementation(() => {
      mockEpoch = "epoch-2";
      return Promise.resolve(true);
    });
    symbolMock.mockResolvedValue("AAA");
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(localStorage.getItem(tagged(TAG_A, "TOKEN_LIST_V3"))).toBeNull();
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual(savedTokens);
  });

  it("writes no NFT list after an epoch change", async () => {
    const entry = { contractAddress: T1, tokenId: "1" };
    localStorage.setItem(legacy("NFT_LIST_V3"), wrapped([entry]));
    codeMock.mockImplementation(() => {
      mockEpoch = "epoch-2";
      return Promise.resolve(true);
    });
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(localStorage.getItem(tagged(TAG_A, "NFT_LIST_V3"))).toBeNull();
    expect(stored(legacy("NFT_LIST_V3"))).toEqual([entry]);
  });

  it("merges into the tagged list without duplicates", async () => {
    localStorage.setItem(
      tagged(TAG_A, "TOKEN_LIST_V3"),
      wrapped([{ address: T1.toUpperCase().replace("Q", "q"), symbol: "AAA" }, { address: T3 }]),
    );
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped(savedTokens));
    codeMock.mockResolvedValue(true);
    symbolMock.mockImplementation((address) =>
      Promise.resolve(savedTokens.find((t) => t.address === address)?.symbol ?? ""),
    );
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "TOKEN_LIST_V3"))).toEqual([
      { address: T1.toUpperCase().replace("Q", "q"), symbol: "AAA" },
      { address: T3 },
      savedTokens[1],
    ]);
  });

  it("moves the hidden lists as they are, without RPC calls", async () => {
    localStorage.setItem(legacy("HIDDEN_TOKENS_V3"), wrapped([T1, T2]));
    localStorage.setItem(tagged(TAG_A, "HIDDEN_TOKENS_V3"), wrapped([T2.toLowerCase()]));
    localStorage.setItem(legacy("HIDDEN_NFTS_V3"), wrapped([`${T1}:1`]));
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "HIDDEN_TOKENS_V3"))).toEqual([T2.toLowerCase(), T1]);
    expect(stored(tagged(TAG_A, "HIDDEN_NFTS_V3"))).toEqual([`${T1}:1`]);
    expect(localStorage.getItem(legacy("HIDDEN_TOKENS_V3"))).toBeNull();
    expect(localStorage.getItem(legacy("HIDDEN_NFTS_V3"))).toBeNull();
    expect(codeMock).not.toHaveBeenCalled();
    expect(symbolMock).not.toHaveBeenCalled();
  });

  it("does nothing on a network without a chain tag", async () => {
    setGenesis(undefined);
    await StorageUtil.updateTokenList(NET, ACCOUNT, savedTokens);
    await migrateLegacyTokenLists(NET, ACCOUNT, RPC);
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual(savedTokens);
    expect(codeMock).not.toHaveBeenCalled();
  });
});

describe("global list parking", () => {
  it("merges into the legacy key by lowercase address on a tagged network only", () => {
    const first = { address: T1, symbol: "AAA" };
    localStorage.setItem(legacy("TOKEN_LIST_V3"), wrapped([first]));
    StorageUtil.mergeIntoLegacyTokenList(NET, ACCOUNT, [
      { address: T1.toUpperCase().replace("Q", "q") },
      { address: T2 },
    ]);
    expect(stored(legacy("TOKEN_LIST_V3"))).toEqual([first, { address: T2 }]);
    expect(StorageUtil.hasChainTag(NET)).toBe(true);
    setGenesis(undefined);
    expect(StorageUtil.hasChainTag(NET)).toBe(false);
  });
});

describe("migration of untagged NFT lists", () => {
  const nfts = [
    { contractAddress: T1, tokenId: "1", collectionName: "Art" },
    { contractAddress: T1, tokenId: "2", collectionName: "Art" },
    { contractAddress: T2, tokenId: "1", collectionName: "Old" },
    { contractAddress: T3, tokenId: "7" },
    { contractAddress: `Q${"d".repeat(40)}`, tokenId: "1" },
  ];

  it("keeps entries whose contract has code and whose collection name matches", async () => {
    localStorage.setItem(legacy("NFT_LIST_V3"), wrapped(nfts));
    codeMock.mockImplementation((address) => Promise.resolve(!address.startsWith("Qdddd")));
    nameMock.mockImplementation((address) => Promise.resolve(address === T1 ? "Art" : "Changed"));
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "NFT_LIST_V3"))).toEqual([nfts[0], nfts[1], nfts[3]]);
    expect(localStorage.getItem(legacy("NFT_LIST_V3"))).toBeNull();
    expect(nameMock).toHaveBeenCalledTimes(2);
  });

  it("keeps an entry when name() reverts but the contract has code, and matches names loosely", async () => {
    localStorage.setItem(
      legacy("NFT_LIST_V3"),
      wrapped([nfts[0], { contractAddress: T3, tokenId: "9", collectionName: " Gallery " }]),
    );
    codeMock.mockResolvedValue(true);
    nameMock.mockImplementation((address) => Promise.resolve(address === T1 ? undefined : "gallery"));
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "NFT_LIST_V3"))).toHaveLength(2);
    // A different readable name still drops the entry.
    localStorage.setItem(legacy("NFT_LIST_V3"), wrapped([{ ...nfts[2] }]));
    localStorage.removeItem(tagged(TAG_A, "NFT_LIST_V3"));
    nameMock.mockResolvedValue("Other");
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "NFT_LIST_V3"))).toEqual([]);
  });

  it("waits for a node that is still catching up and has no code for any contract yet", async () => {
    localStorage.setItem(legacy("NFT_LIST_V3"), wrapped(nfts));
    caughtUpMock.mockRejectedValueOnce(new Error("The node is still catching up"));
    codeMock.mockResolvedValue(false);
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(localStorage.getItem(tagged(TAG_A, "NFT_LIST_V3"))).toBeNull();
    expect(stored(legacy("NFT_LIST_V3"))).toEqual(nfts);

    codeMock.mockResolvedValue(true);
    nameMock.mockResolvedValue(undefined);
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "NFT_LIST_V3"))).toEqual(nfts);
    expect(localStorage.getItem(legacy("NFT_LIST_V3"))).toBeNull();
  });

  it("merges by address and token id and keeps the legacy key on an RPC error", async () => {
    localStorage.setItem(tagged(TAG_A, "NFT_LIST_V3"), wrapped([nfts[0]]));
    localStorage.setItem(legacy("NFT_LIST_V3"), wrapped([nfts[0], nfts[1]]));
    codeMock.mockResolvedValue(true);
    nameMock.mockRejectedValueOnce(new Error("failed to fetch"));
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "NFT_LIST_V3"))).toEqual([nfts[0]]);
    expect(stored(legacy("NFT_LIST_V3"))).toEqual([nfts[0], nfts[1]]);

    nameMock.mockResolvedValue("Art");
    await migrateLegacyNftLists(NET, ACCOUNT, RPC);
    expect(stored(tagged(TAG_A, "NFT_LIST_V3"))).toEqual([nfts[0], nfts[1]]);
    expect(localStorage.getItem(legacy("NFT_LIST_V3"))).toBeNull();
  });
});
