/**
 * A seal is quoted and signed through the real @theqrl/web3 client against a
 * fake node. The signed bytes are read back, so what the user saw, what was
 * signed and what the contract receives are compared as they are.
 */
import { configure } from "mobx";
import { utils } from "@theqrl/web3";
import type { JsonRpcId } from "@theqrl/web3";
import { TransactionFactory, create } from "@theqrl/web3-qrl-accounts";
import { CONTRACT, FP } from "@/test-utils/proof";
import { deferred } from "@/test-utils/deferred";
import { isRecord } from "@/utils/guards";
import { captureSigningContext } from "@/utils/signing/signingContext";
import { StorageUtil } from "@/utils/storage";
import { getQrlWeb3 } from "@/utils/web3";
import { quoteSeal, SealPinError, sendSeal, unlockForSeal } from "../proofSeal";
import QrlStore from "../qrlStore";

const GWEI = 1_000_000_000n;
/** The node suggests 10, and a medium fee takes half as much again. */
const TIP = 15n * GWEI;
const HASH = `0x${"7".repeat(128)}`;
const DATA = `0xbbf8f8fe${FP}`;
const CALL = { contract: CONTRACT, fingerprint: FP };

const mockAccount = create();
const mockOther = create();
const NODE = {
  gas: 96_000n,
  baseFee: 40n * GWEI,
  balance: 10n ** 18n,
  mined: false,
};
const mockNode = { ...NODE };
let mockCalls: { method: string; params: unknown }[] = [];
let mockBroadcast: string[] = [];
let mockSeed = mockAccount.seed;

const read = (raw: string) =>
  TransactionFactory.fromSerializedData(utils.hexToBytes(raw));
/** The client compares the hash that the node returns with its own. */
const hashOf = (raw: string) => utils.bytesToHex(read(raw).hash());

const first = (params: unknown): unknown =>
  Array.isArray(params) ? params[0] : null;
const mockHex = (value: bigint) => `0x${value.toString(16)}`;
function mockAnswer(method: string, params: unknown): object {
  switch (method) {
    case "qrl_chainId":
      return { result: "0x7e7e" };
    case "net_version":
      return { result: "32382" };
    case "qrl_estimateGas":
      return { result: mockHex(mockNode.gas) };
    case "qrl_maxPriorityFeePerGas":
      return { result: mockHex(10n * GWEI) };
    case "qrl_getBalance":
      return { result: mockHex(mockNode.balance) };
    case "qrl_getTransactionCount":
      return { result: "0x5" };
    case "qrl_blockNumber":
      return { result: "0x10" };
    case "qrl_getBlockByNumber":
      return {
        result: {
          number: "0x10",
          hash: `0x${"1".repeat(128)}`,
          baseFeePerGas: mockHex(mockNode.baseFee),
          gasLimit: "0x1c9c380",
          transactions: [],
        },
      };
    case "qrl_call":
      return { result: "0x" };
    case "qrl_getTransactionReceipt":
      if (!mockNode.mined) return { result: null };
      return {
        result: {
          transactionHash: first(params),
          transactionIndex: "0x0",
          blockHash: `0x${"1".repeat(128)}`,
          blockNumber: "0x10",
          from: mockAccount.address,
          to: CONTRACT,
          gasUsed: "0x17700",
          cumulativeGasUsed: "0x17700",
          effectiveGasPrice: "0x1",
          logs: [],
          status: "0x1",
        },
      };
    case "qrl_sendRawTransaction": {
      const raw = first(params);
      if (typeof raw !== "string") throw new Error("Unexpected transaction");
      mockBroadcast.push(raw);
      return { result: hashOf(raw) };
    }
    default:
      return { error: { code: -32601, message: `unexpected ${method}` } };
  }
}

jest.mock("@/config/runtimeProfile", () => ({
  IS_V3_PROFILE: true,
  profileStorageKey: (key: string) => `qrlwallet:v3:${key}`,
  assertV3BrowserContext: jest.fn(),
  assertSupportedAccountSource: jest.fn(),
}));
// Which signers a network accepts has its own tests.
jest.mock("@/utils/extension/v3Provider", () => ({
  assertQualifiedV3Provider: jest.fn(),
  assertQualifiedV3MobileProvider: jest.fn(),
  qualifyV3Provider: () => Promise.resolve(),
  qualifyV3MobileProvider: () => Promise.resolve(),
}));
jest.mock("@/config", () => ({
  QRL_PROVIDER: {
    TEST_NET_V3: {
      id: "TEST_NET_V3",
      url: "https://v3.example/rpc",
      explorer: "",
      expectedChainId: "0x7e7e",
    },
  },
  TOKEN_FACTORY_ADDRESS: "",
  EXPLORER_BASE: "",
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
const mockDecrypt = jest.fn<Promise<{ mnemonic: string }>, unknown[]>();
jest.mock("@/utils/crypto", () => ({
  DeviceCredentialUnavailableError: class extends Error {},
  decryptStoredSeedWithPin: (...args: unknown[]) => mockDecrypt(...args),
  deriveHexSeedAsync: () => Promise.resolve(mockSeed),
  getAddressFromMnemonicAsync: (mnemonic: string) =>
    Promise.resolve(
      mnemonic === "test mnemonic" ? mockAccount.address : mockOther.address,
    ),
}));
let mockDesktop = false;
const mockSigner = jest.fn<Promise<unknown>, [unknown]>();
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  desktopSigner: {
    signAndSendTransaction: (call: unknown) => mockSigner(call),
  },
}));
jest.mock("@/desktop/walletHydration", () => ({}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: {
    getBlockChain: jest.fn(() => Promise.resolve("TEST_NET_V3")),
    getAccountList: jest.fn(() => Promise.resolve([])),
    getEncryptedSeed: jest.fn(() => Promise.resolve("encrypted")),
  },
}));
jest.mock("@/utils/web3", () => {
  const actual = jest.requireActual<typeof import("@theqrl/web3")>("@theqrl/web3");
  class FixtureProvider {
    request({ id, method, params }: { id?: JsonRpcId; method: string; params?: unknown }) {
      mockCalls.push({ method, params });
      return Promise.resolve({ jsonrpc: "2.0", id, ...mockAnswer(method, params) });
    }
    supportsSubscriptions() {
      return false;
    }
  }
  class FixtureWeb3 extends actual.default {}
  Object.defineProperty(FixtureWeb3, "providers", {
    value: { ...actual.default.providers, HttpProvider: FixtureProvider },
  });
  return { getQrlWeb3: () => Promise.resolve({ ...actual, default: FixtureWeb3 }) };
});
// The same watch for a block as in the wallet, only faster.
jest.mock("@/utils/web3/txPolling", () => ({
  ...jest.requireActual<typeof import("@/utils/web3/txPolling")>(
    "@/utils/web3/txPolling",
  ),
  SEND_TX_POLLING_CONFIG: {
    transactionPollingInterval: 5,
    transactionConfirmationBlocks: 1,
    transactionPollingTimeout: 2000,
  },
}));
jest.mock("@/utils/web3/nft", () => ({}));
jest.mock("@/utils/formatting", () => ({}));

async function wallet(): Promise<QrlStore> {
  // Reads the balances again after a receipt.
  jest.spyOn(QrlStore.prototype, "fetchAccounts").mockResolvedValue(undefined);
  // The constructor starts the network on the next tick. Here the test does.
  jest.useFakeTimers();
  const store = new QrlStore();
  jest.clearAllTimers();
  jest.useRealTimers();
  const { default: Web3 } = await getQrlWeb3();
  store.qrlInstance = new Web3(new Web3.providers.HttpProvider("")).qrl;
  store.qrlConnection = {
    ...store.qrlConnection,
    blockchain: "TEST_NET_V3",
    isConnected: true,
    isLoading: false,
  };
  store.activeAccount.accountAddress = mockAccount.address;
  jest.spyOn(store, "assertNetworkReady").mockResolvedValue(undefined);
  return store;
}

const callsOf = (method: string) =>
  mockCalls.filter((call) => call.method === method);

/** Waits until the send is past this state, for two seconds at most. */
async function leaves(state: string): Promise<void> {
  for (let i = 0; i < 400 && store.transactionStatus.state === state; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
}

beforeAll(() => {
  configure({ enforceActions: "never" });
});
let store: QrlStore;
beforeEach(async () => {
  Object.assign(mockNode, NODE);
  mockDesktop = false;
  mockSigner.mockReset().mockResolvedValue({ transactionHash: HASH });
  mockSeed = mockAccount.seed;
  mockDecrypt.mockReset().mockResolvedValue({ mnemonic: "test mnemonic" });
  store = await wallet();
  mockCalls = [];
  mockBroadcast = [];
});
afterEach(() => {
  // Ends the receipt watch of a send that got through.
  store.resetTransactionStatus();
});

it("shows the cost of exactly the call it signs afterwards", async () => {
  const fee = await quoteSeal(store, CALL);
  expect(fee.expected).toBe(96_000n * (40n * GWEI + TIP));
  expect(fee.approved.gasLimit * fee.approved.quote.maxFeePerGas).toBe(
    96_000n * (80n * GWEI + TIP),
  );
  expect(fee.short).toBe(false);

  expect(
    await sendSeal(store, CALL, {
      mnemonic: "test mnemonic",
      approvedFee: fee.approved,
    }),
  ).toBe(true);
  const estimates = callsOf("qrl_estimateGas").map(({ params }) =>
    Array.isArray(params) && isRecord(params[0])
      ? { to: params[0]["to"], data: params[0]["data"] ?? params[0]["input"] }
      : null,
  );
  expect(estimates).toHaveLength(2);
  expect(estimates[1]).toEqual(estimates[0]);

  await leaves("preparing");
  const [raw, ...others] = mockBroadcast;
  if (raw === undefined) throw new Error("Nothing was sent");
  expect(others).toEqual([]);
  expect(read(raw).toJSON()).toMatchObject({
    to: `Q${CONTRACT.slice(1).toLowerCase()}`,
    data: DATA,
    value: "0x0",
    nonce: "0x5",
    chainId: "0x7e7e",
    gasLimit: mockHex(96_000n),
    maxFeePerGas: mockHex(80n * GWEI + TIP),
    maxPriorityFeePerGas: mockHex(TIP),
  });
  expect(read(raw).getSenderAddress().toString().toLowerCase()).toBe(
    mockAccount.address.toLowerCase(),
  );
  expect(store.transactionStatus).toMatchObject({
    state: "pending",
    txHash: hashOf(raw),
    error: null,
    details: { to: CONTRACT, amount: "0", asset: "Quanta", signer: "seed" },
  });
  mockNode.mined = true;
  await leaves("pending");
  expect(store.transactionStatus).toMatchObject({ state: "confirmed", error: null });
});

it("says when the account cannot cover the most it may cost", async () => {
  mockNode.balance = 96_000n * (80n * GWEI + TIP) - 1n;
  expect((await quoteSeal(store, CALL)).short).toBe(true);
  mockNode.balance += 1n;
  expect((await quoteSeal(store, CALL)).short).toBe(false);
});

it.each([
  ["the gas", { gas: 96_001n }],
  ["the price", { baseFee: 41n * GWEI }],
])("signs nothing when %s went up since the user saw it", async (_name, change) => {
  const { approved } = await quoteSeal(store, CALL);
  Object.assign(mockNode, change);
  expect(
    await sendSeal(store, CALL, { mnemonic: "test mnemonic", approvedFee: approved }),
  ).toBe(false);
  expect(store.transactionStatus.state).toBe("failed");
  expect(store.transactionStatus.error).toMatch(/fee/i);
  expect(mockBroadcast).toEqual([]);
});

it("signs nothing without a fee, for another seed, or after a change of account", async () => {
  expect(await sendSeal(store, CALL, null)).toBe(false);
  expect(store.transactionStatus.error).toBe("The fee was not shown");

  const { approved } = await quoteSeal(store, CALL);
  const signing = { mnemonic: "test mnemonic", approvedFee: approved };
  mockSeed = mockOther.seed;
  expect(await sendSeal(store, CALL, signing)).toBe(false);
  expect(store.transactionStatus.error).toContain("does not match");

  mockSeed = mockAccount.seed;
  const running = sendSeal(store, CALL, signing);
  store.activeAccount.accountAddress = mockOther.address;
  expect(await running).toBe(false);
  expect(store.transactionStatus.error).toContain("Wallet changed");
  expect(mockBroadcast).toEqual([]);
});

it("leaves nothing signed when the page is left while it prepares", async () => {
  const { approved } = await quoteSeal(store, CALL);
  const running = sendSeal(store, CALL, {
    mnemonic: "test mnemonic",
    approvedFee: approved,
  });
  store.resetTransactionStatus();
  expect(await running).toBe(false);
  expect(store.transactionStatus.state).toBe("idle");
  expect(mockBroadcast).toEqual([]);
});

it.each([
  ["this page", false],
  ["the desktop app", true],
])("lets %s sign nothing on another network", async (_who, desktop) => {
  const { approved } = await quoteSeal(store, CALL);
  mockDesktop = desktop;
  jest
    .spyOn(store, "assertNetworkReady")
    .mockRejectedValueOnce(new Error("Another network"));
  expect(
    await sendSeal(store, CALL, { mnemonic: "test mnemonic", approvedFee: approved }),
  ).toBe(false);
  expect(store.transactionStatus).toMatchObject({
    state: "failed",
    error: "Another network",
  });
  expect(mockSigner).not.toHaveBeenCalled();
  expect(mockBroadcast).toEqual([]);
});

it("never seals nonsense", async () => {
  const call = { contract: CONTRACT, fingerprint: "0".repeat(128) };
  await expect(quoteSeal(store, call)).rejects.toThrow("Not a fingerprint");
  await expect(sendSeal(store, call, null)).rejects.toThrow("Not a fingerprint");
  expect(mockCalls).toEqual([]);
});

it.each(["extension", "mobile"] as const)(
  "lets the %s sign, and sends it the seal and no money",
  async (source) => {
    const request = jest.fn(({ method }: { method: string }): Promise<unknown> =>
      Promise.resolve(method === "qrl_accounts" ? [mockAccount.address] : HASH),
    );
    if (source === "extension") store.extensionProvider = { request };
    else store.mobileProvider = { request };
    store.activeAccount = {
      accountAddress: mockAccount.address,
      lastSeen: 0,
      source,
    };
    await sendSeal(store, CALL, null);
    expect(store.transactionStatus).toMatchObject({
      state: "pending",
      txHash: HASH,
      error: null,
    });
    const sent = request.mock.calls
      .map(([call]): unknown => call)
      .find((call) => isRecord(call) && call["method"] === "qrl_sendTransaction");
    expect(sent).toMatchObject({
      params: [{ from: mockAccount.address, to: CONTRACT, data: DATA }],
    });
    expect(JSON.stringify(sent)).not.toContain('"value"');
    expect(mockBroadcast).toEqual([]);
  },
);

describe("the desktop app", () => {
  beforeEach(() => {
    mockDesktop = true;
  });

  it("hands the call to its signer, which holds the seed", async () => {
    const approving = deferred<unknown>();
    mockSigner.mockReturnValueOnce(approving.promise);
    const running = sendSeal(store, CALL, null);
    await leaves("preparing");
    expect(store.transactionStatus).toMatchObject({
      state: "awaiting-approval",
      details: { to: CONTRACT, amount: "0", asset: "Quanta", signer: "desktop" },
    });
    approving.resolve({ transactionHash: HASH });
    expect(await running).toBe(true);
    expect(mockSigner.mock.calls).toEqual([
      [
        {
          from: mockAccount.address,
          to: CONTRACT,
          value: "0",
          data: DATA,
          feeLevel: "medium",
        },
      ],
    ]);
    expect(store.transactionStatus).toMatchObject({
      state: "pending",
      txHash: HASH,
      error: null,
    });
    expect(mockDecrypt).not.toHaveBeenCalled();
    expect(mockBroadcast).toEqual([]);
  });

  it("counts the gas that its signer adds when it looks at the balance", async () => {
    mockNode.balance = 115_200n * (80n * GWEI + TIP) - 1n;
    const fee = await quoteSeal(store, CALL);
    expect(fee.short).toBe(true);
    expect(fee.expected).toBe(96_000n * (40n * GWEI + TIP));
    mockNode.balance += 1n;
    expect((await quoteSeal(store, CALL)).short).toBe(false);
  });

  it("calls a Cancel in the signer's window a refusal", async () => {
    mockSigner.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'wallet:requestSignature': Error: user rejected signature",
      ),
    );
    expect(await sendSeal(store, CALL, null)).toBe(false);
    expect(store.transactionStatus).toMatchObject({ state: "rejected", txHash: null });
  });

  it("claims no hash when the signer gives none", async () => {
    mockSigner.mockResolvedValueOnce(undefined);
    expect(await sendSeal(store, CALL, null)).toBe(false);
    expect(store.transactionStatus).toMatchObject({ state: "failed", txHash: null });
  });

  it("asks nothing of the signer after a change, or for the account of another one", async () => {
    const running = sendSeal(store, CALL, null);
    store.activeAccount.accountAddress = mockOther.address;
    expect(await running).toBe(false);
    expect(store.transactionStatus.error).toContain("Wallet changed");

    store.activeAccount = {
      accountAddress: mockAccount.address,
      lastSeen: 0,
      source: "extension",
    };
    jest
      .mocked(StorageUtil)
      .getAccountList.mockResolvedValueOnce([
        { address: mockAccount.address, source: "extension" },
      ]);
    expect(await sendSeal(store, CALL, null)).toBe(false);
    expect(store.transactionStatus.error).toContain("extension wallet");
    expect(mockSigner).not.toHaveBeenCalled();
  });
});

describe("opening the seed", () => {
  const open = () =>
    unlockForSeal(
      store,
      mockAccount.address,
      "1234",
      captureSigningContext(store, { message: "changed" }),
    );
  const shown = async () => {
    const error: unknown = await open().catch((reason: unknown) => reason);
    if (!(error instanceof SealPinError)) throw error;
    return error.shown;
  };

  it("gives the seed of the active account", async () => {
    await expect(open()).resolves.toBe("test mnemonic");
  });

  it("tells a wrong PIN, a missing seed and another seed apart", async () => {
    mockDecrypt.mockRejectedValueOnce(
      Object.assign(new Error("no"), { code: "INCORRECT_PIN" }),
    );
    expect(await shown()).toMatchObject({ key: "settings:incorrectPin" });
    mockDecrypt.mockRejectedValueOnce(new Error("broken"));
    expect(await shown()).toEqual({ key: "transfer:unlockFailed" });
    mockDecrypt.mockResolvedValueOnce({ mnemonic: "another" });
    expect(await shown()).toEqual({ key: "transfer:seedMismatch" });
    jest.mocked(StorageUtil).getEncryptedSeed.mockResolvedValueOnce(null);
    expect(await shown()).toEqual({ key: "transfer:noSeed" });
  });

  it("stops when the account changed meanwhile", async () => {
    const running = open();
    store.activeAccount.accountAddress = mockOther.address;
    await expect(running).rejects.toThrow("changed");
  });
});
