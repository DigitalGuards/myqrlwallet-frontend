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

const ACCOUNT = `Q${"1".repeat(128)}`;
const T1 = `Q${"a".repeat(40)}`;
const T2 = `Q${"b".repeat(40)}`;
const listKey = `TEST_NET_V3_${ACCOUNT.toLowerCase()}_TOKEN_LIST_V3`;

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
  localStorage.setItem(
    listKey,
    wrapped([
      { address: T1, symbol: "AAA", decimals: 18, amount: "0" },
      { address: T2, symbol: "BBB", decimals: 18, amount: "0" },
    ]),
  );
  jest.mocked(fetchBalance).mockResolvedValue(BigInt(2500) * BigInt(10) ** BigInt(18));
});

it("a balance refresh before the first load keeps the saved list", async () => {
  // Home refreshes balances as soon as the active account is known, which on
  // a start is before initialize() has read the saved list.
  const tokens = new TokenStore(makeStore());
  await tokens.refreshTokenBalances();
  expect(fetchBalance).not.toHaveBeenCalled();
  expect(localStorage.getItem(listKey)).toContain(T1);
  await tokens.initialize();
  expect(tokens.tokenList.map((t) => t.address)).toEqual([T1, T2]);
  expect(localStorage.getItem(listKey)).toContain(T1);
  expect(localStorage.getItem(listKey)).toContain(T2);
});

it("a start asks for fresh balances as soon as the saved list has loaded", async () => {
  const tokens = new TokenStore(makeStore());
  await tokens.refreshTokenBalances();
  expect(fetchBalance).not.toHaveBeenCalled();
  await tokens.initialize();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(tokens.tokenList.map((t) => t.amount)).toEqual(["2500", "2500"]);
  expect(localStorage.getItem(listKey)).toContain('"amount":"2500"');
});

it("a switch to another account loads its list and refreshes that one", async () => {
  const other = `Q${"2".repeat(128)}`;
  const otherKey = `TEST_NET_V3_${other.toLowerCase()}_TOKEN_LIST_V3`;
  localStorage.setItem(otherKey, wrapped([{ address: T2, symbol: "BBB", decimals: 18, amount: "0" }]));
  const qrl = makeStore();
  const tokens = new TokenStore(qrl);
  await tokens.initialize();
  // The account changes before its list is there: nothing may be saved yet.
  qrl.activeAccount.accountAddress = other;
  await tokens.refreshTokenBalances();
  expect(localStorage.getItem(otherKey)).not.toContain(T1);
  await tokens.handleActiveAccountChanged(other);
  await tokens.refreshTokenBalances();
  expect(tokens.tokenList).toEqual([expect.objectContaining({ address: T2, amount: "2500" })]);
  expect(localStorage.getItem(otherKey)).toContain('"amount":"2500"');
  expect(localStorage.getItem(listKey)).toContain(T1);
});
