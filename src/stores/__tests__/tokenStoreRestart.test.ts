/** @jest-environment jsdom */
import { configure } from "mobx";
import QrlStore from "../qrlStore";
import { fetchBalance } from "@/utils/web3";
import TokenStore from "../tokenStore";

// A start of the wallet with a saved token list, as on a desktop restart.

jest.mock("@/config", () => ({
  QRL_PROVIDER: { TEST_NET_V3: { id: "TEST_NET_V3", url: "https://rpc.invalid" } },
  AVAILABLE_NETWORKS: [{ id: "TEST_NET_V3", genesisHash: `0x${"aa".repeat(64)}` }],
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
const TAG = `g${"aa".repeat(8)}`;
const listKey = `TEST_NET_V3_${ACCOUNT.toLowerCase()}_${TAG}_TOKEN_LIST_V3`;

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
  localStorage.setItem("TOKEN_LIST_PER_ACCOUNT_MIGRATED_V1", "1");
  localStorage.setItem(listKey, wrapped([{ address: T1, symbol: "AAA", decimals: 18, amount: "0" }]));
  jest.mocked(fetchBalance).mockResolvedValue(BigInt(0));
});

it("a balance refresh before the first load keeps the saved list", async () => {
  // Home refreshes balances as soon as the active account is known, which on
  // a start is before initialize() has read the saved list.
  const tokens = new TokenStore(makeStore());
  await tokens.refreshTokenBalances();
  expect(localStorage.getItem(listKey)).toContain(T1);
  await tokens.initialize();
  expect(tokens.tokenList.map((t) => t.address)).toEqual([T1]);
  expect(localStorage.getItem(listKey)).toContain(T1);
});

it("a start asks for fresh balances as soon as the saved list has loaded", async () => {
  jest.mocked(fetchBalance).mockResolvedValue(BigInt(2500) * BigInt(10) ** BigInt(18));
  const tokens = new TokenStore(makeStore());
  await tokens.refreshTokenBalances();
  expect(fetchBalance).not.toHaveBeenCalled();
  await tokens.initialize();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(tokens.tokenList.map((t) => t.amount)).toEqual(["2500"]);
});

describe("a list saved more than six hours ago", () => {
  const OTHER = `Q${"2".repeat(128)}`;
  const T2 = `Q${"b".repeat(40)}`;
  const old = (value: unknown) =>
    JSON.stringify({ value, timestamp: Date.now() - 7 * 60 * 60 * 1000, version: "v1" });
  const key = (account: string, identifier: string) =>
    `TEST_NET_V3_${account.toLowerCase()}_${TAG}_${identifier}`;

  it("is loaded at start with its hidden entries", async () => {
    localStorage.setItem(listKey, old([{ address: T1, symbol: "AAA", decimals: 18, amount: "0" }]));
    localStorage.setItem(key(ACCOUNT, "HIDDEN_TOKENS_V3"), old([T2.toLowerCase()]));
    const tokens = new TokenStore(makeStore());
    await tokens.initialize();
    expect(tokens.tokenList.map((t) => t.address)).toEqual([T1]);
    expect(tokens.hiddenTokens).toEqual([T2.toLowerCase()]);
    expect(localStorage.getItem(listKey)).toContain(T1);
    expect(localStorage.getItem(key(ACCOUNT, "HIDDEN_TOKENS_V3"))).toContain(T2.toLowerCase());
  });

  it("is loaded on a switch to that account", async () => {
    const qrl = makeStore();
    const tokens = new TokenStore(qrl);
    await tokens.initialize();
    localStorage.setItem(key(OTHER, "TOKEN_LIST_V3"), old([{ address: T2, symbol: "BBB", decimals: 18, amount: "0" }]));
    qrl.activeAccount.accountAddress = OTHER;
    await tokens.handleActiveAccountChanged(OTHER);
    expect(tokens.tokenList.map((t) => t.address)).toEqual([T2]);
    expect(localStorage.getItem(key(OTHER, "TOKEN_LIST_V3"))).toContain(T2);
  });
});
