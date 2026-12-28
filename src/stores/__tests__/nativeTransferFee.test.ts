/** @jest-environment jsdom */
import { configure } from "mobx";
import QrlStore, { quoteFees } from "../qrlStore";
import type { FeeLevel, FeeMarketProvider } from "../qrlStore";
import { blockWithBaseFee, createQrlRpc } from "@/test-utils/web3";
import { malformed } from "@/test-utils/malformed";
import { FeeQuoteOutOfPolicyError, MAX_TIP_LEVEL_MULTIPLIER } from "@/utils/web3/feePolicy";

let mockDesktop = false;
const mockBuildTransaction = jest.fn();
jest.mock("@/config", () => ({ QRL_PROVIDER: {}, EXPLORER_BASE: "" }));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ deriveHexSeedAsync: jest.fn() }));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  desktopSigner: {},
  qrlWallet: () => ({ buildTransaction: mockBuildTransaction }),
}));
jest.mock("@/desktop/walletHydration", () => ({}));
jest.mock("@/utils/storage", () => ({ StorageUtil: {} }));
jest.mock("@/utils/web3", () => ({ getQrlWeb3: jest.fn() }));
jest.mock("@/utils/nativeWalletMutation", () => ({ walletMutations: {} }));

const from = `Q${"1".repeat(128)}`;
const to = `Q${"2".repeat(128)}`;
const transfer = { from, to, value: "0.123456789012345678" };

beforeEach(() => {
  configure({ enforceActions: "never" });
  mockDesktop = false;
  mockBuildTransaction.mockReset();
  jest
    .spyOn(QrlStore.prototype, "initializeBlockchain")
    .mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

it("quotes empty-calldata contract execution using the exact transfer value", async () => {
  const store = new QrlStore();
  const rpc = createQrlRpc();
  const estimateGas = jest.spyOn(rpc, "estimateGas").mockResolvedValue(150000n);
  jest.spyOn(rpc, "getGasPrice").mockResolvedValue(1000000000n);
  store.qrlInstance = rpc;
  expect(await store.estimateNativeTransferFee("medium", transfer)).toBe(
    "0.000225",
  );
  expect(estimateGas).toHaveBeenCalledWith({
    from,
    to,
    value: "123456789012345678",
    type: "0x2",
    maxFeePerGas: "0x59682f00",
    maxPriorityFeePerGas: "0x4a817c80",
  });
});

it("uses the desktop builder gas buffer and desktop fee cap for Max", async () => {
  mockDesktop = true;
  const store = new QrlStore();
  mockBuildTransaction.mockResolvedValue({
    gas: "25200",
    maxFeePerGas: "1000000000",
  });
  expect(await store.estimateNativeTransferFee("low", transfer)).toBe(
    "0.0000252",
  );
  expect(mockBuildTransaction).toHaveBeenCalledWith({
    from,
    to,
    value: "123456789012345678",
    feeLevel: "low",
  });
});

it("retains zero-priced node quotes", async () => {
  const store = new QrlStore();
  const rpc = createQrlRpc();
  jest.spyOn(rpc, "estimateGas").mockResolvedValue(21000n);
  jest.spyOn(rpc, "getGasPrice").mockResolvedValue(0n);
  store.qrlInstance = rpc;
  expect(await store.estimateNativeTransferFee("low", transfer)).toBe("0.0");
});

it("propagates quote failure and refuses incomplete desktop quotes", async () => {
  const store = new QrlStore();
  await expect(
    store.estimateNativeTransferFee("low", transfer),
  ).rejects.toThrow("not connected");
  mockDesktop = true;
  mockBuildTransaction.mockResolvedValue({ gas: "25200" });
  await expect(
    store.estimateNativeTransferFee("low", transfer),
  ).rejects.toThrow("unavailable");
});

it("leaves fee authority with a paired phone", async () => {
  const store = new QrlStore();
  store.activeAccount.accountAddress = from;
  store.qrlAccounts.accounts = [
    { accountAddress: from, accountBalance: "1", source: "mobile" },
  ];
  await expect(
    store.estimateNativeTransferFee("low", transfer),
  ).rejects.toThrow("paired phone");
});

describe("quoteFees", () => {
  const gwei = 1000000000n;
  const market = (tip: bigint, baseFeePerGas: bigint | undefined) => {
    const rpc = createQrlRpc();
    const block = blockWithBaseFee(baseFeePerGas ?? 0n);
    const getGasPrice = jest
      .spyOn(rpc, "getGasPrice")
      .mockResolvedValue(99n * gwei);
    const getMaxPriorityFeePerGas = jest
      .spyOn(rpc, "getMaxPriorityFeePerGas")
      .mockResolvedValue(tip);
    const getBlock = jest
      .spyOn(rpc, "getBlock")
      .mockResolvedValue(
        baseFeePerGas === undefined
          ? malformed<typeof block>({ ...block, baseFeePerGas: undefined })
          : block,
      );
    return { rpc, getGasPrice, getMaxPriorityFeePerGas, getBlock };
  };

  it.each<[FeeLevel, bigint]>([
    ["low", 2n * gwei],
    ["medium", 3n * gwei],
    ["high", 4n * gwei],
  ])("scales the suggested tip for %s", async (level, tip) => {
    const provider = market(2n * gwei, 10n * gwei);
    expect(await quoteFees(provider.rpc, level)).toEqual({
      maxPriorityFeePerGas: tip,
      maxFeePerGas: 20n * gwei + tip,
      // Carried so the fee policy can bound the tip against real network
      // conditions (src/utils/web3/feePolicy.ts).
      baseFeePerGas: 10n * gwei,
      expectedFeePerGas: 10n * gwei + tip,
    });
    expect(provider.getBlock).toHaveBeenCalledWith("latest");
    expect(provider.getGasPrice).not.toHaveBeenCalled();
  });

  it("falls back to gasPrice multipliers when the tip method is refused", async () => {
    const provider = market(0n, 10n * gwei);
    provider.getMaxPriorityFeePerGas.mockRejectedValue(
      new Error("Method not allowed"),
    );
    provider.getGasPrice.mockResolvedValue(gwei);
    expect(await quoteFees(provider.rpc, "medium")).toEqual({
      maxFeePerGas: 1500000000n,
      maxPriorityFeePerGas: 1250000000n,
      expectedFeePerGas: 1500000000n,
    });
  });

  it.each<[FeeLevel, bigint]>([
    ["low", 25n * gwei],
    ["medium", 37_500_000_000n],
    ["high", 50n * gwei],
  ])("lowers a suggestion far above the network for %s", async (level, tip) => {
    // 22 Dec 2026: one sender's 100 Gplanck tips on a 7 planck base fee.
    const provider = market(100n * gwei, 7n);
    expect(await quoteFees(provider.rpc, level)).toEqual({
      maxPriorityFeePerGas: tip,
      maxFeePerGas: 14n + tip,
      baseFeePerGas: 7n,
      expectedFeePerGas: 7n + tip,
    });
    expect(provider.getGasPrice).not.toHaveBeenCalled();
  });

  it("prices the highest level at the multiplier the cap is built on", async () => {
    const quote = await quoteFees(market(gwei, 7n).rpc, "high");
    expect(quote.maxPriorityFeePerGas).toBe(MAX_TIP_LEVEL_MULTIPLIER * gwei);
  });

  it.each<[FeeLevel, bigint, bigint]>([
    ["low", 100n * gwei, 25n * gwei],
    ["medium", 150n * gwei, 31_250_000_000n],
    ["high", 200n * gwei, 37_500_000_000n],
  ])("caps the tip of the gasPrice fallback for %s", async (level, maxFee, tip) => {
    const provider = market(0n, 7n);
    provider.getMaxPriorityFeePerGas.mockRejectedValue(new Error("Method not allowed"));
    provider.getGasPrice.mockResolvedValue(100n * gwei);
    expect(await quoteFees(provider.rpc, level)).toEqual({
      maxFeePerGas: maxFee,
      maxPriorityFeePerGas: tip,
      expectedFeePerGas: maxFee,
    });
  });

  it("still refuses a base fee beyond the absolute ceiling", async () => {
    await expect(
      quoteFees(market(gwei, 6_000n * gwei).rpc, "low"),
    ).rejects.toThrow(FeeQuoteOutOfPolicyError);
  });

  it("falls back when the latest block carries no base fee", async () => {
    const provider = market(gwei, undefined);
    provider.getGasPrice.mockResolvedValue(gwei);
    expect((await quoteFees(provider.rpc, "low")).maxFeePerGas).toBe(gwei);
  });

  it.each<[unknown, unknown]>([
    [3n, 10n],
    [3, 10],
    ["3", "10"],
    ["0x3", "0xa"],
    [Object(3n), Object(10n)],
    [[3], [10]],
  ])("converts wire quantities %p and %p with the same rounding", async (tip, baseFeePerGas) => {
    const provider = malformed<FeeMarketProvider>({
      getMaxPriorityFeePerGas: () => Promise.resolve(tip),
      getBlock: () => Promise.resolve({ baseFeePerGas, extra: "preserved" }),
      getGasPrice: jest.fn(() => Promise.reject(new Error("Unexpected fallback"))),
    });
    expect(await quoteFees(provider, "medium")).toEqual({
      maxFeePerGas: 24n,
      maxPriorityFeePerGas: 4n,
      baseFeePerGas: 10n,
      expectedFeePerGas: 14n,
    });
  });

  it.each([null, undefined, {}, { baseFeePerGas: null }, { baseFeePerGas: undefined }])(
    "uses the legacy quote for a latest block of %p",
    async (block) => {
      const provider: FeeMarketProvider = {
        getMaxPriorityFeePerGas: () => Promise.resolve(1n),
        getBlock: () => Promise.resolve(block),
        getGasPrice: () => Promise.resolve("0x3"),
      };
      expect(await quoteFees(provider, "medium")).toEqual({
        maxFeePerGas: 4n,
        maxPriorityFeePerGas: 3n,
        expectedFeePerGas: 4n,
      });
    },
  );

  it("reserves the fee ceiling for Max sends", async () => {
    const store = new QrlStore();
    const { rpc } = market(gwei, 10n * gwei);
    const estimateGas = jest
      .spyOn(rpc, "estimateGas")
      .mockResolvedValue(21000n);
    store.qrlInstance = rpc;
    // 21000 * (2 * 10 gwei + 1.5 gwei)
    expect(await store.estimateNativeTransferFee("medium", transfer)).toBe(
      "0.0004515",
    );
    expect(estimateGas).toHaveBeenCalledWith(
      expect.objectContaining({
        maxFeePerGas: `0x${21500000000n.toString(16)}`,
        maxPriorityFeePerGas: `0x${1500000000n.toString(16)}`,
      }),
    );
  });
});

it.each([21000n, 21000, "21000", "0x5208"])(
  "converts the RPC gas estimate %p when reserving fees",
  async (gas) => {
    const store = new QrlStore();
    const rpc = createQrlRpc();
    jest.spyOn(rpc, "estimateGas").mockResolvedValue(malformed<bigint>(gas));
    jest.spyOn(rpc, "getGasPrice").mockResolvedValue(1000000000n);
    store.qrlInstance = rpc;
    expect(await store.estimateNativeTransferFee("medium", transfer)).toBe("0.0000315");
  },
);
