/** @jest-environment jsdom */
jest.mock("@/config", () => ({
  QRL_PROVIDER: {
    TEST_NET: { id: "TEST_NET", name: "Testnet", url: "https://legacy.invalid" },
  },
  EXPLORER_BASE: "https://explorer.invalid",
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ deriveHexSeedAsync: jest.fn() }));
jest.mock("@/utils/storage", () => ({
  StorageUtil: jest.requireActual<typeof import("@/utils/storage/storage")>(
    "@/utils/storage/storage",
  ).default,
}));
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => false }));
jest.mock("@/utils/web3", () => ({ getQrlWeb3: jest.fn() }));

import QrlStore from "../qrlStore";
import StorageUtil from "@/utils/storage/storage";

const ACCOUNT = `Q${"1".repeat(128)}`;
const BLOCKCHAIN = "TEST_NET";

beforeEach(() => {
  localStorage.clear();
  jest
    .spyOn(QrlStore.prototype, "initializeBlockchain")
    .mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  return done;
}

describe("first account validation signal", () => {
  // Fails without the code: the signal does not exist.
  it("is open until the first validation completes, then stays settled", async () => {
    const store = new QrlStore();
    store.qrlConnection = { ...store.qrlConnection, blockchain: BLOCKCHAIN };
    expect(store.accountStateEstablished).toBe(false);
    expect(await settled(store.whenAccountStateEstablished())).toBe(false);
    await StorageUtil.setAccountList(BLOCKCHAIN, [{ address: ACCOUNT, source: "seed" }]);
    await StorageUtil.setActiveAccount(BLOCKCHAIN, ACCOUNT);
    await store.validateActiveAccount();
    expect(store.accountStateEstablished).toBe(true);
    expect(await settled(store.whenAccountStateEstablished())).toBe(true);
    // A later validation with no account does not reopen it.
    await StorageUtil.clearActiveAccount(BLOCKCHAIN);
    await store.validateActiveAccount();
    expect(store.activeAccount.accountAddress).toBe("");
    expect(store.accountStateEstablished).toBe(true);
  });

  // Fails without the code: a failed initialization leaves every waiter to the bound.
  it("settles when initialization fails before the validation", async () => {
    jest.restoreAllMocks();
    jest
      .spyOn(StorageUtil, "getBlockChain")
      .mockRejectedValue(new Error("storage unavailable"));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const store = new QrlStore();
    await store.initializeBlockchain();
    expect(store.accountStateEstablished).toBe(true);
    expect(await settled(store.whenAccountStateEstablished())).toBe(true);
    expect(store.activeAccount.accountAddress).toBe("");
  });
});
