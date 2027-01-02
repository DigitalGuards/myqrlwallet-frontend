/** @jest-environment jsdom */
import { configure } from "mobx";
import QrlStore from "../qrlStore";
import TokenStore from "../tokenStore";
import NftStore from "../nftStore";
import { transactionHistoryStore } from "../transactionHistoryStore";
import { parseUnits } from "@/utils/web3/units";
import { FEE_NOT_SHOWN } from "@/utils/web3/feePolicy";
import type { NFTInterface, TokenInterface } from "@/constants";

const from = `Q${"a".repeat(128)}`;
const to = `Q${"b".repeat(128)}`;
const hash = `0x${"c".repeat(128)}`;
const contract = `Q${"d".repeat(128)}`;
const mockParseUnits = parseUnits;
let mockDesktop = false;
const mockDesktopSend = jest.fn<Promise<unknown>, unknown[]>();
class Events {
  listeners = new Map<string, ((value: unknown) => void)[]>();
  on(event: string, listener: (value: unknown) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  emit(event: string, value: unknown) {
    for (const listener of this.listeners.get(event) ?? []) listener(value);
  }
}
let mockEvents = new Events();
const mockRpc = {
  getTransactionCount: () => Promise.resolve(7n),
  getGasPrice: () => Promise.resolve(1000000000n),
  estimateGas: () => Promise.resolve(21000n),
  accounts: {
    signTransaction: () =>
      Promise.resolve({
        rawTransaction: "0x01",
        transactionHash: hash,
      }),
    seedToAccount: () => ({ address: from }),
  },
  wallet: { add: () => undefined },
  sendSignedTransaction: () => mockEvents,
  sendTransaction: () => mockEvents,
  Contract: class {
    methods = {
      transfer: () => ({
        encodeABI: () => "0x1234",
        estimateGas: () => Promise.resolve(21000n),
      }),
    };
  },
};

jest.mock("@/config", () => ({
  QRL_PROVIDER: { TEST_NET: { url: "https://rpc.example" } },
  EXPLORER_BASE: "",
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/crypto", () => ({
  deriveHexSeedAsync: () => Promise.resolve("test-seed"),
}));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  desktopSigner: {
    signAndSendTransaction: (...args: unknown[]) => mockDesktopSend(...args),
  },
}));
jest.mock("@/desktop/walletHydration", () => ({}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: { getBlockChain: () => Promise.resolve("TEST_NET") },
}));
jest.mock("@/utils/web3", () => ({
  getQrlWeb3: () =>
    Promise.resolve({
      default: class {
        static providers: { HttpProvider: new (url: string) => object } = {
          HttpProvider: jest.fn<object, [string]>(() => ({})),
        };
        qrl = mockRpc;
      },
      utils: {
        toPlanck: (value: string) => mockParseUnits(value).toString(),
        toHex: (value: bigint) => `0x${value.toString(16)}`,
        bytesToHex: (value: unknown) => value,
      },
    }),
}));
jest.mock("@/utils/nativeWalletMutation", () => ({
  walletMutations: { captureGeneration: () => 0, isCurrent: () => true },
}));
jest.mock("@/utils/web3/contractFactory", () => ({
  contractMethods: () => ({
    safeTransferFrom: () => ({ encodeABI: () => "0x5678" }),
  }),
}));
jest.mock("@/utils/web3/nft", () => ({}));
jest.mock("@/utils/formatting", () => ({}));

function store() {
  const wallet = new QrlStore();
  wallet.qrlConnection.blockchain = "TEST_NET";
  wallet.activeAccount.accountAddress = from;
  Object.assign(wallet, { qrlInstance: mockRpc });
  return wallet;
}

beforeEach(() => {
  configure({ enforceActions: "never" });
  jest.useFakeTimers();
  localStorage.clear();
  transactionHistoryStore.reload();
  mockEvents = new Events();
  mockDesktop = false;
  mockDesktopSend.mockReset().mockResolvedValue({ transactionHash: hash });
  jest
    .spyOn(QrlStore.prototype, "initializeBlockchain")
    .mockResolvedValue(undefined);
  jest
    .spyOn(QrlStore.prototype, "assertLocalSeedAccount")
    .mockResolvedValue(undefined);
  jest.spyOn(QrlStore.prototype, "fetchAccounts").mockResolvedValue(undefined);
  jest.spyOn(QrlStore.prototype, "pollForReceipt").mockResolvedValue(undefined);
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("records a native seed send at broadcast and persists the receipt", async () => {
  const wallet = store();
  await wallet.signAndSendTransaction(
    from,
    to,
    "1.123456789012345678",
    "test-seed",
    "medium",
    FEE_NOT_SHOWN,
  );
  expect(transactionHistoryStore.getSnapshot().entries).toHaveLength(0);
  mockEvents.emit("transactionHash", hash);
  expect(transactionHistoryStore.getSnapshot().entries[0]).toMatchObject({
    from,
    to,
    hash,
    amount: "1.123456789012345678",
    nonce: "7",
    state: "pending",
  });
  mockEvents.emit("receipt", {
    transactionHash: hash,
    status: 0n,
    blockNumber: 8n,
  });
  expect(transactionHistoryStore.getSnapshot().entries[0]?.state).toBe(
    "failed",
  );
});

it("records desktop native broadcasts", async () => {
  mockDesktop = true;
  await store().signAndSendTransaction(
    from,
    to,
    "2",
    "",
    "medium",
    FEE_NOT_SHOWN,
  );
  expect(transactionHistoryStore.getSnapshot().entries[0]).toMatchObject({
    from,
    to,
    amount: "2",
    state: "pending",
  });
});

it.each(["extension", "mobile"] as const)(
  "records %s broadcasts under the captured account and network",
  async (source) => {
    const wallet = store();
    wallet.activeAccount.source = source;
    const provider = {
      request: jest.fn(({ method }: { method: string }) => {
        if (method === "qrl_accounts") return Promise.resolve([from]);
        wallet.activeAccount.accountAddress = to;
        wallet.qrlConnection.blockchain = "MAIN_NET";
        return Promise.resolve(hash);
      }),
    };
    Object.assign(
      wallet,
      source === "extension"
        ? { extensionProvider: provider }
        : { mobileProvider: provider },
    );
    await wallet.sendTransactionViaProvider(to, "2");
    if (source === "extension") {
      expect(provider.request).toHaveBeenCalledWith(
        expect.objectContaining({ method: "qrl_accounts" }),
      );
    }
    expect(provider.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "qrl_sendTransaction" }),
    );
    expect(transactionHistoryStore.getSnapshot().entries[0]).toMatchObject({
      blockchain: "TEST_NET",
      from,
      to,
      hash,
      amount: "2",
    });
  },
);

it("does not record a rejected remote send", async () => {
  const wallet = store();
  wallet.activeAccount.source = "mobile";
  Object.assign(wallet, {
    mobileProvider: {
      request: () => {
        return Promise.reject(new Error("rejected"));
      },
    },
  });
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  await wallet.sendTransactionViaProvider(to, "2");
  expect(transactionHistoryStore.getSnapshot().entries).toHaveLength(0);
});

it("records token sends using the reviewed token amount and recipient", async () => {
  const wallet = store();
  const tokens = new TokenStore(wallet);
  const token: TokenInterface = {
    address: contract,
    name: "Token",
    symbol: "TKN",
    amount: "100",
    decimals: 6,
  };
  await tokens.sendToken(
    token,
    "1234567",
    "test-seed",
    to,
    "medium",
    FEE_NOT_SHOWN,
  );
  mockEvents.emit("transactionHash", hash);
  expect(transactionHistoryStore.getSnapshot().entries[0]).toMatchObject({
    from,
    to,
    hash,
    amount: "1.234567",
    asset: "TKN",
    state: "pending",
  });
});

it("records NFT sends using the recipient and token identifier", async () => {
  const wallet = store();
  const nfts = new NftStore(wallet, new TokenStore(wallet));
  const nft = {
    contractAddress: contract,
    tokenId: "7",
    standard: "ERC721",
  } satisfies NFTInterface;
  await nfts.transferNft(nft, to, "test-seed", 1n, "medium", FEE_NOT_SHOWN);
  mockEvents.emit("transactionHash", hash);
  expect(transactionHistoryStore.getSnapshot().entries[0]).toMatchObject({
    from,
    to,
    hash,
    amount: "1",
    asset: "NFT #7",
    state: "pending",
  });
});

describe("the status a collectible transfer shares with payments", () => {
  const nft = {
    contractAddress: contract,
    tokenId: "7",
    standard: "ERC721",
  } satisfies NFTInterface;
  const paymentHash = `0x${"e".repeat(128)}`;
  const receipt = { transactionHash: hash, status: 1n, blockNumber: 8n };

  function setup() {
    // Kept from before the stores exist: MobX wraps the methods of an instance.
    const refreshNfts = jest
      .spyOn(NftStore.prototype, "refreshNftBalances")
      .mockResolvedValue(undefined);
    const fetchAccounts = jest.spyOn(QrlStore.prototype, "fetchAccounts");
    const pollForReceipt = jest.spyOn(QrlStore.prototype, "pollForReceipt");
    const ownsSeed = jest.spyOn(QrlStore.prototype, "assertLocalSeedAccount");
    const wallet = store();
    const nfts = new NftStore(wallet, new TokenStore(wallet));
    const transfer = () =>
      nfts.transferNft(nft, to, "test-seed", 1n, "medium", FEE_NOT_SHOWN);
    const pay = () =>
      wallet.beginSend({
        from,
        to,
        amount: "2",
        asset: "Quanta",
        signer: "seed",
      });
    return {
      wallet,
      transfer,
      pay,
      refreshNfts,
      fetchAccounts,
      pollForReceipt,
      ownsSeed,
    };
  }

  it("follows the transfer while it is the newest send", async () => {
    const { wallet, transfer } = setup();
    expect(await transfer()).toBe(true);
    mockEvents.emit("transactionHash", hash);
    expect(wallet.transactionStatus).toMatchObject({
      state: "pending",
      txHash: hash,
    });
    mockEvents.emit("receipt", receipt);
    expect(wallet.transactionStatus).toMatchObject({
      state: "confirmed",
      txHash: hash,
      receipt,
    });
  });

  it("shows a failure of the newest send", async () => {
    const { wallet, transfer } = setup();
    await transfer();
    mockEvents.emit("transactionHash", hash);
    mockEvents.emit("error", new Error("reverted"));
    expect(wallet.transactionStatus).toMatchObject({
      state: "failed",
      txHash: hash,
      error: "reverted",
    });
  });

  it("stays idle after the collectible's page is left, and the lists refresh", async () => {
    const { wallet, transfer, refreshNfts, fetchAccounts } = setup();
    await transfer();
    mockEvents.emit("transactionHash", hash);
    wallet.resetTransactionStatus(); // What leaving the page does.
    mockEvents.emit("receipt", receipt);
    expect(wallet.transactionStatus).toEqual({
      state: "idle",
      txHash: null,
      receipt: null,
      error: null,
    });
    expect(refreshNfts).toHaveBeenCalledTimes(1);
    expect(fetchAccounts).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["hash", "transactionHash", hash],
    ["receipt", "receipt", receipt],
    ["error", "error", new Error("late")],
  ])(
    "leaves a payment alone when its %s comes late",
    async (_name, event, value) => {
      const { wallet, transfer, pay } = setup();
      await transfer();
      const payment = pay();
      mockEvents.emit(event, value);
      expect(wallet.transactionStatus).toMatchObject({
        state: "preparing",
        txHash: null,
        receipt: null,
        error: null,
        details: { amount: "2" },
      });
      wallet.recordSendBroadcast(payment, paymentHash);
      expect(wallet.transactionStatus).toMatchObject({
        state: "pending",
        txHash: paymentHash,
        details: { amount: "2" },
      });
    },
  );

  it("leaves a payment alone when the transfer fails before its broadcast", async () => {
    const { wallet, transfer, pay, ownsSeed } = setup();
    let refuse: (reason: Error) => void = () => undefined;
    ownsSeed.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    const transferring = transfer();
    pay();
    refuse(new Error("not stored here"));
    expect(await transferring).toBe(false);
    expect(wallet.transactionStatus).toMatchObject({
      state: "preparing",
      error: null,
      details: { amount: "2" },
    });
  });

  describe("on the desktop", () => {
    beforeEach(() => {
      mockDesktop = true;
    });

    it("follows the transfer while it is the newest send", async () => {
      const { wallet, transfer, pollForReceipt } = setup();
      expect(await transfer()).toBe(true);
      expect(wallet.transactionStatus).toMatchObject({
        state: "pending",
        txHash: hash,
      });
      expect(pollForReceipt).toHaveBeenCalledWith(hash);
    });

    it("leaves a payment and its wait alone when the signer answers late", async () => {
      const { wallet, transfer, pay, pollForReceipt } = setup();
      let answer: (value: unknown) => void = () => undefined;
      mockDesktopSend.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const transferring = transfer();
      await jest.advanceTimersByTimeAsync(0);
      pay();
      answer({ transactionHash: hash });
      expect(await transferring).toBe(true);
      expect(wallet.transactionStatus).toMatchObject({
        state: "preparing",
        txHash: null,
        details: { amount: "2" },
      });
      // A new wait would end the one of the payment.
      expect(pollForReceipt).not.toHaveBeenCalled();
      expect(transactionHistoryStore.getSnapshot().entries[0]).toMatchObject({
        hash,
        asset: "NFT #7",
        state: "pending",
      });
    });

    it("leaves a payment alone when the signer refuses late", async () => {
      const { wallet, transfer, pay } = setup();
      let refuse: (reason: Error) => void = () => undefined;
      mockDesktopSend.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
      );
      const transferring = transfer();
      await jest.advanceTimersByTimeAsync(0);
      pay();
      refuse(new Error("refused"));
      expect(await transferring).toBe(false);
      expect(wallet.transactionStatus).toMatchObject({
        state: "preparing",
        error: null,
        details: { amount: "2" },
      });
    });
  });
});
