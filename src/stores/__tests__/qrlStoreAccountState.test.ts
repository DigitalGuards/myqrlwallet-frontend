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

  // Fails without the code: a failed initialization settles the signal although
  // the account was never read.
  it("stays open when initialization fails, and a later validation settles it", async () => {
    jest.restoreAllMocks();
    jest
      .spyOn(StorageUtil, "getBlockChain")
      .mockRejectedValue(new Error("storage unavailable"));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const store = new QrlStore();
    await store.initializeBlockchain();
    expect(store.accountStateEstablished).toBe(false);
    expect(await settled(store.whenAccountStateEstablished())).toBe(false);
    await store.validateActiveAccount();
    expect(store.accountStateEstablished).toBe(true);
  });

  // Fails without the code: an outdated initialization that fails settles it
  // while the newer one is still running.
  it("is not settled by an outdated initialization that fails", async () => {
    jest.restoreAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    let failFirst: (error: Error) => void = () => undefined;
    const first = new Promise<string>((_resolve, reject) => {
      failFirst = reject;
    });
    jest
      .spyOn(StorageUtil, "getBlockChain")
      .mockReturnValueOnce(first)
      .mockReturnValue(new Promise<string>(() => undefined));
    const store = new QrlStore();
    const outdated = store.initializeBlockchain();
    void store.initializeBlockchain();
    failFirst(new Error("outdated failure"));
    await outdated;
    expect(store.accountStateEstablished).toBe(false);
  });
});

describe("accountPending", () => {
  function connection(
    store: QrlStore,
    state: { isConnected: boolean; isLoading: boolean },
  ): void {
    store.qrlConnection = {
      ...store.qrlConnection,
      blockchain: BLOCKCHAIN,
      ...state,
    };
  }

  // Fails without the code: a page that rendered before the first attempt
  // started would have reported a failed connection.
  it("is loading from the first moment on", () => {
    const store = new QrlStore();
    expect(store.qrlConnection.isLoading).toBe(true);
    expect(store.accountPending).toBe("loading");
  });

  // Fails without the code: Retry looked for an answer from an instance that
  // did not exist, so it could never succeed.
  it("is unreachable when the start failed, and Retry starts again", async () => {
    jest.restoreAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest
      .spyOn(StorageUtil, "getBlockChain")
      .mockRejectedValue(new Error("storage unavailable"));
    const store = new QrlStore();
    await store.initializeBlockchain();
    expect(store.accountPending).toBe("unreachable");
    const start = jest
      .spyOn(store, "initializeBlockchain")
      .mockResolvedValue(undefined);
    await store.fetchQrlConnection();
    expect(start).toHaveBeenCalledTimes(1);
  });

  // Fails without the code: an empty `activeAccount` was all a page could see
  // while the stored account was still being read.
  it("is loading until the stored account was read", async () => {
    await StorageUtil.setAccountList(BLOCKCHAIN, [{ address: ACCOUNT, source: "seed" }]);
    await StorageUtil.setActiveAccount(BLOCKCHAIN, ACCOUNT);
    const store = new QrlStore();
    connection(store, { isConnected: false, isLoading: true });
    expect(store.accountPending).toBe("loading");
    // Connected, but the balances are still on their way.
    connection(store, { isConnected: true, isLoading: false });
    expect(store.accountPending).toBe("loading");
    await store.validateActiveAccount();
    expect(store.activeAccount.accountAddress).toBe(ACCOUNT);
    expect(store.accountPending).toBeNull();
  });

  it("never replaces an account that is on screen", async () => {
    await StorageUtil.setAccountList(BLOCKCHAIN, [{ address: ACCOUNT, source: "seed" }]);
    await StorageUtil.setActiveAccount(BLOCKCHAIN, ACCOUNT);
    const store = new QrlStore();
    connection(store, { isConnected: true, isLoading: false });
    await store.validateActiveAccount();
    for (const isConnected of [true, false]) {
      for (const isLoading of [true, false]) {
        connection(store, { isConnected, isLoading });
        expect(store.accountPending).toBeNull();
      }
    }
  });

  it("is unreachable when the network did not answer, and loading on Retry", () => {
    const store = new QrlStore();
    connection(store, { isConnected: false, isLoading: false });
    expect(store.accountPending).toBe("unreachable");
    connection(store, { isConnected: false, isLoading: true });
    expect(store.accountPending).toBe("loading");
  });

  it("is over once the network answered and no account is stored", async () => {
    const store = new QrlStore();
    connection(store, { isConnected: true, isLoading: false });
    await store.validateActiveAccount();
    expect(store.activeAccount.accountAddress).toBe("");
    expect(store.accountPending).toBeNull();
    // Checking the connection again leaves the setup buttons on screen.
    connection(store, { isConnected: true, isLoading: true });
    expect(store.accountPending).toBeNull();
  });
});
