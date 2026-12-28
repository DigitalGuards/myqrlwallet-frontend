/** @jest-environment jsdom */
import { configure } from "mobx";
import QrlStore from "../qrlStore";
import { fetchBalance } from "@/utils/web3";
import TokenStore from "../tokenStore";
import {
  fetchTokenSymbol,
  hasContractCode,
} from "@/utils/web3/contractChecks";

const mockNetworks: { id: string; genesisHash?: string }[] = [];

jest.mock("@/config", () => ({
  QRL_PROVIDER: { TEST_NET_V3: { id: "TEST_NET_V3", url: "https://rpc.invalid" } },
  get AVAILABLE_NETWORKS() {
    return mockNetworks;
  },
  EXPLORER_BASE: "https://explorer.invalid",
  SERVER_URL: "https://server.invalid",
}));
jest.mock("@/config/runtimeProfile", () => ({
  IS_V3_PROFILE: true,
  profileStorageKey: (key: string) => key,
  assertSupportedAccountSource: () => undefined,
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ deriveHexSeedAsync: jest.fn() }));
jest.mock("@/desktop/bridge", () => ({ isDesktop: false, desktopSigner: {} }));
jest.mock("@/desktop/walletHydration", () => ({}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: jest.requireActual<typeof import("@/utils/storage/storage")>(
    "@/utils/storage/storage",
  ).default,
}));
jest.mock("@/utils/web3", () => ({ getQrlWeb3: jest.fn(), fetchBalance: jest.fn() }));
jest.mock("@/utils/web3/vm64Logs", () => ({}));
jest.mock("@/utils/nativeWalletMutation", () => ({ walletMutations: {} }));
jest.mock("@/constants", () => ({ KNOWN_TOKEN_LIST: [] }));
jest.mock("@/utils/formatting", () => ({ getOptimalTokenBalance: (value: string) => value }));
jest.mock("@/utils/web3/contractChecks", () => ({
  assertNodeCaughtUp: jest.fn(),
  hasContractCode: jest.fn(),
  fetchTokenSymbol: jest.fn(),
  fetchNftCollectionName: jest.fn(),
}));

const ACCOUNT = `Q${"1".repeat(128)}`;
const T1 = `Q${"a".repeat(40)}`;
const T2 = `Q${"b".repeat(40)}`;
const TAG = `g${"aa".repeat(8)}`;

const wrapped = (value: unknown) =>
  JSON.stringify({ value, timestamp: Date.now(), version: "v1" });

function makeStore() {
  const store = new QrlStore();
  store.qrlConnection.blockchain = "TEST_NET_V3";
  store.activeAccount.accountAddress = ACCOUNT;
  return store;
}

beforeEach(() => {
  jest.clearAllMocks();
  configure({ enforceActions: "never" });
  jest.spyOn(QrlStore.prototype, "initializeBlockchain").mockResolvedValue(undefined);
  localStorage.clear();
  localStorage.setItem("TOKEN_LIST_GATE_MIGRATED_V1", "1");
  localStorage.setItem("TOKEN_LIST_V3", wrapped([{ address: T1, symbol: "AAA" }, { address: T2, symbol: "BBB" }]));
  mockNetworks.length = 0;
  jest.mocked(hasContractCode).mockImplementation((address) => Promise.resolve(address === T1));
  jest.mocked(fetchTokenSymbol).mockResolvedValue("AAA");
});

it("sends the old global list through the chain check on a tagged network", async () => {
  mockNetworks.push({ id: "TEST_NET_V3", genesisHash: `0x${"aa".repeat(64)}` });
  const tokens = new TokenStore(makeStore());
  await tokens.initialize();
  expect(hasContractCode).toHaveBeenCalledTimes(2);
  expect(tokens.tokenList.map((t) => t.address)).toEqual([T1]);
  const tagged = localStorage.getItem(`TEST_NET_V3_${ACCOUNT.toLowerCase()}_${TAG}_TOKEN_LIST_V3`);
  expect(tagged).not.toBeNull();
  expect(localStorage.getItem(`TEST_NET_V3_${ACCOUNT.toLowerCase()}_TOKEN_LIST_V3`)).toBeNull();
  expect(localStorage.getItem("TOKEN_LIST_V3")).toBeNull();
});

it("keeps today's direct move on an untagged network", async () => {
  mockNetworks.push({ id: "TEST_NET_V3" });
  const tokens = new TokenStore(makeStore());
  await tokens.initialize();
  expect(hasContractCode).not.toHaveBeenCalled();
  expect(tokens.tokenList.map((t) => t.address)).toEqual([T1, T2]);
});

describe("while the next account's old list is being checked", () => {
  const OTHER = `Q${"2".repeat(128)}`;
  const taggedKey = (account: string) =>
    `TEST_NET_V3_${account.toLowerCase()}_${TAG}_TOKEN_LIST_V3`;
  const saved = (account: string): string => localStorage.getItem(taggedKey(account)) ?? "";

  /** ACCOUNT shows T1. OTHER is active, and its check of T2 waits for `answer`. */
  async function switchWithSlowCheck(alreadySaved: string[] = []) {
    mockNetworks.push({ id: "TEST_NET_V3", genesisHash: `0x${"aa".repeat(64)}` });
    const qrl = makeStore();
    const tokens = new TokenStore(qrl);
    await tokens.initialize();
    expect(tokens.tokenList.map((t) => t.address)).toEqual([T1]);

    localStorage.setItem(
      `TEST_NET_V3_${OTHER.toLowerCase()}_TOKEN_LIST_V3`,
      wrapped([{ address: T2, symbol: "BBB" }]),
    );
    const state = { waiting: false };
    if (alreadySaved.length > 0)
      localStorage.setItem(
        taggedKey(OTHER),
        wrapped(alreadySaved.map((address) => ({ address, symbol: "SAVED" }))),
      );
    let answer: (code: boolean) => void = () => undefined;
    jest.mocked(hasContractCode).mockImplementation(
      () => new Promise((resolve) => { answer = resolve; state.waiting = true; }),
    );
    jest.mocked(fetchTokenSymbol).mockResolvedValue("BBB");
    jest.mocked(fetchBalance).mockResolvedValue(BigInt(0));
    qrl.activeAccount.accountAddress = OTHER;
    const switched = tokens.handleActiveAccountChanged(OTHER);
    for (let turn = 0; turn < 50 && !state.waiting; turn++) await Promise.resolve();
    expect(state.waiting).toBe(true);
    return { tokens, finish: async () => { answer(true); await switched; } };
  }

  it("a balance refresh does not save the previous account's tokens under it", async () => {
    const { tokens, finish } = await switchWithSlowCheck();
    await tokens.refreshTokenBalances();
    expect(saved(OTHER)).not.toContain(T1);
    expect(tokens.tokenList.map((t) => t.address)).not.toContain(T1);
    await finish();
    expect(tokens.tokenList.map((t) => t.address)).toEqual([T2]);
    expect(saved(OTHER)).not.toContain(T1);
    expect(saved(ACCOUNT)).toContain(T1);
  });

  it("a token added meanwhile is kept next to the saved and the moved ones", async () => {
    const before = `Q${"d".repeat(40)}`;
    const { tokens, finish } = await switchWithSlowCheck([before]);
    const added = `Q${"c".repeat(40)}`;
    await tokens.addToken({ name: "C", symbol: "CCC", address: added, amount: "0", decimals: 18 });
    await finish();
    expect(tokens.tokenList.map((t) => t.address).sort()).toEqual([T2, added, before]);
    expect(saved(OTHER)).not.toContain(T1);
  });
});
