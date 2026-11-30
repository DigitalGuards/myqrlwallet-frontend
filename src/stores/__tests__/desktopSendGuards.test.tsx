/** @jest-environment jsdom */
/**
 * Regression tests for desktop seam safety:
 *   - QrlStore, TokenStore, and NftStore check persisted account ownership via
 *     assertLocalSeedAccount before invoking desktopSigner.
 *   - When an approved fee is present, desktop send paths validate the built
 *     desktop transaction before confirmation/signing.
 *   - GasFeeNotice quotes via qrlWallet().buildTransaction on desktop so the
 *     displayed fee matches desktop's buffered gas and fee policy.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { configure } from "mobx";
import QrlStore from "../qrlStore";
import TokenStore from "../tokenStore";
import NftStore from "../nftStore";
import { GasFeeNotice } from "@/components/Core/Body/Transfer/GasFeeNotice/GasFeeNotice";
import { StorageUtil } from "@/utils/storage";
import {
  FEE_NOT_SHOWN,
  FeeCeilingExceededError,
  type ApprovedFee,
} from "@/utils/web3/feePolicy";
import type { UnsignedTransaction } from "@/desktop/bridge";
import type { NFTInterface } from "@/constants";

const ACCOUNT = `Q${"1".repeat(128)}`;
const RECIPIENT = `Q${"2".repeat(128)}`;
const CONTRACT = `Q${"3".repeat(128)}`;

let mockDesktop = true;
const mockBuildTransaction = jest.fn<Promise<UnsignedTransaction>, [unknown]>();
const mockRequestSignature = jest.fn<Promise<unknown>, [unknown]>();
const mockSendRawTransaction = jest.fn<Promise<{ transactionHash: string }>, [unknown]>();

jest.mock("@/config/runtimeProfile", () => ({
  IS_V3_PROFILE: true,
  profileStorageKey: (key: string) => `qrlwallet:v3:${key}`,
  assertV3BrowserContext: jest.fn(),
  assertSupportedAccountSource: jest.fn(),
}));
jest.mock("@/config", () => ({
  QRL_PROVIDER: {
    TEST_NET_V3: {
      id: "TEST_NET_V3",
      url: "https://v3.example/rpc",
      explorer: "https://explorer.example",
      expectedChainId: "0x301825",
    },
  },
  TOKEN_FACTORY_ADDRESS: `Q${"4".repeat(128)}`,
  EXPLORER_BASE: "https://explorer.example",
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/crypto", () => ({
  deriveHexSeedAsync: jest.fn(),
}));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  qrlWallet: () => ({
    buildTransaction: mockBuildTransaction,
    requestSignature: mockRequestSignature,
    sendRawTransaction: mockSendRawTransaction,
  }),
  desktopSigner: {
    signAndSendTransaction: async (
      args: unknown,
      _origin?: unknown,
      options?: { validateBuiltTransaction?: (tx: UnsignedTransaction) => void },
    ) => {
      const tx = await mockBuildTransaction(args);
      options?.validateBuiltTransaction?.(tx);
      await mockRequestSignature({ kind: "transaction", tx });
      return mockSendRawTransaction({ rawTx: "0x02" });
    },
  },
}));
jest.mock("@/desktop/walletHydration", () => ({}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: {
    setCreatedToken: jest.fn(() => Promise.resolve(undefined)),
    getBlockChain: jest.fn(() => Promise.resolve("TEST_NET_V3")),
    getAccountList: jest.fn(() =>
      Promise.resolve([{ address: `Q${"1".repeat(128)}`, source: "seed" }]),
    ),
    getBalanceCache: jest.fn(() => Promise.resolve({})),
    setBalanceCache: jest.fn(() => Promise.resolve(undefined)),
  },
}));
jest.mock("@/utils/web3", () => ({
  fetchTokenInfo: jest.fn(() =>
    Promise.resolve({ name: "Tkn", symbol: "TKN", decimals: 18n }),
  ),
  getQrlWeb3: jest.fn(() =>
    Promise.resolve({
      default: class {
        static providers: { HttpProvider: new (url: string) => object } = {
          HttpProvider: jest.fn<object, [string]>(() => ({})),
        };
        qrl = {
          getCode: jest.fn(() => Promise.resolve("0x01")),
          getTransactionReceipt: jest.fn(() => Promise.resolve(null)),
          Contract: class {
            methods = {
              transfer: () => ({ encodeABI: () => "0x1234" }),
              createToken: () => ({ encodeABI: () => "0x5678" }),
            };
          },
        };
      },
      utils: {
        toPlanck: () => "1000000000000000000",
        bytesToHex: (value: string) => value,
      },
    }),
  ),
}));
jest.mock("@/utils/web3/contractFactory", () => ({
  contractMethods: () => ({
    safeTransferFrom: () => ({ encodeABI: () => "0x9abc" }),
  }),
}));
jest.mock("@/utils/web3/nft", () => ({}));
jest.mock("@/utils/nativeWalletMutation", () => ({
  walletMutations: { captureGeneration: () => 1, isCurrent: () => true },
}));
jest.mock("@/stores/store", () => ({
  useStore: () => ({ qrlStore: { qrlInstance: undefined } }),
}));

const BUILT_TX: UnsignedTransaction = {
  from: ACCOUNT,
  to: RECIPIENT,
  value: "1000000000000000000",
  gas: "25200",
  maxFeePerGas: "2000000000",
  maxPriorityFeePerGas: "1000000000",
  nonce: 1,
  chainId: 3151909,
  type: "0x2",
};

const APPROVED_LOWER: ApprovedFee = {
  quote: { maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 500_000_000n },
  gasLimit: 25_200n,
};

function makeStores() {
  const qrlStore = new QrlStore();
  qrlStore.qrlConnection.blockchain = "TEST_NET_V3";
  qrlStore.activeAccount.accountAddress = ACCOUNT;
  qrlStore.activeAccount.source = "seed";
  jest.spyOn(qrlStore, "assertNetworkReady").mockResolvedValue(undefined);
  jest.spyOn(qrlStore, "pollForReceipt").mockResolvedValue(undefined);
  const tokenStore = new TokenStore(qrlStore);
  const nftStore = new NftStore(qrlStore, tokenStore);
  return { qrlStore, tokenStore, nftStore };
}

beforeEach(() => {
  configure({ enforceActions: "never" });
  jest.clearAllMocks();
  mockDesktop = true;
  jest.spyOn(QrlStore.prototype, "initializeBlockchain").mockResolvedValue(undefined);
  jest
    .spyOn(StorageUtil, "getAccountList")
    .mockResolvedValue([{ address: ACCOUNT, source: "seed" }]);
  mockBuildTransaction.mockResolvedValue(BUILT_TX);
  mockRequestSignature.mockResolvedValue({
    kind: "transaction",
    signature: "0x02",
    rawTransaction: "0x02",
    signer: ACCOUNT,
  });
  mockSendRawTransaction.mockResolvedValue({
    transactionHash: `0x${"a".repeat(64)}`,
  });
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("desktop send path guards", () => {
  it("refuses desktop native, token, createToken, and NFT sends for remote-signed accounts", async () => {
    jest
      .spyOn(StorageUtil, "getAccountList")
      .mockResolvedValue([{ address: ACCOUNT, source: "mobile" }]);
    const { qrlStore, tokenStore, nftStore } = makeStores();

    await qrlStore.signAndSendTransaction(
      ACCOUNT,
      RECIPIENT,
      "1",
      "",
      "medium",
      FEE_NOT_SHOWN,
    );
    expect(qrlStore.transactionStatus.state).toBe("failed");
    expect(qrlStore.transactionStatus.error).toMatch(/paired mobile app/i);

    const tokenSent = await tokenStore.sendToken(
      {
        address: CONTRACT,
        name: "Tkn",
        symbol: "TKN",
        decimals: 18,
        amount: "100",
      },
      "1",
      "",
      RECIPIENT,
      "medium",
      FEE_NOT_SHOWN,
    );
    expect(tokenSent).toBe(false);

    await expect(
      tokenStore.createToken(
        "Tkn",
        "TKN",
        "1000",
        18,
        "1000",
        ACCOUNT,
        "1000",
        "1000",
        "",
      ),
    ).rejects.toThrow(/paired mobile app/i);
    expect(tokenStore.creatingToken.error).toMatch(/paired mobile app/i);

    const nft: NFTInterface & { contractAddress: string } = {
      contractAddress: CONTRACT,
      tokenId: "1",
      standard: "ERC721",
    };
    const nftSent = await nftStore.transferNft(
      nft,
      RECIPIENT,
      "",
      1n,
      "medium",
      FEE_NOT_SHOWN,
    );
    expect(nftSent).toBe(false);
    expect(mockBuildTransaction).not.toHaveBeenCalled();
    expect(mockRequestSignature).not.toHaveBeenCalled();
  });

  it("enforces approvedFee ceiling before desktop signature confirmation on native, token, and NFT sends", async () => {
    const { qrlStore, tokenStore, nftStore } = makeStores();

    await qrlStore.signAndSendTransaction(
      ACCOUNT,
      RECIPIENT,
      "1",
      "",
      "medium",
      APPROVED_LOWER,
    );
    expect(qrlStore.transactionStatus.state).toBe("failed");
    expect(qrlStore.transactionStatus.error).toMatch(/network fee rose/i);

    const tokenSent = await tokenStore.sendToken(
      {
        address: CONTRACT,
        name: "Tkn",
        symbol: "TKN",
        decimals: 18,
        amount: "100",
      },
      "1",
      "",
      RECIPIENT,
      "medium",
      APPROVED_LOWER,
    );
    expect(tokenSent).toBe(false);

    const nft: NFTInterface & { contractAddress: string } = {
      contractAddress: CONTRACT,
      tokenId: "1",
      standard: "ERC721",
    };
    const nftSent = await nftStore.transferNft(
      nft,
      RECIPIENT,
      "",
      1n,
      "medium",
      APPROVED_LOWER,
    );
    expect(nftSent).toBe(false);
    expect(mockRequestSignature).not.toHaveBeenCalled();

    // When the approved ceiling matches the built tx, signing proceeds cleanly.
    const approvedExact: ApprovedFee = {
      quote: { maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n },
      gasLimit: 25_200n,
    };
    await qrlStore.signAndSendTransaction(
      ACCOUNT,
      RECIPIENT,
      "1",
      "",
      "medium",
      approvedExact,
    );
    expect(mockRequestSignature).toHaveBeenCalledTimes(1);
    expect(FeeCeilingExceededError).toBeDefined();
  });

  it("quotes desktop transfer fees via qrlWallet().buildTransaction in GasFeeNotice", async () => {
    jest.useFakeTimers();
    const onQuote = jest.fn();
    render(
      <GasFeeNotice
        from={ACCOUNT}
        to={RECIPIENT}
        value="1"
        isSubmitting={false}
        feeLevel="medium"
        onFeeLevelChange={jest.fn()}
        onQuote={onQuote}
      />,
    );
    await act(() => jest.advanceTimersByTimeAsync(500));
    expect(mockBuildTransaction).toHaveBeenCalledWith({
      from: ACCOUNT,
      to: RECIPIENT,
      value: "1000000000000000000",
      feeLevel: "medium",
    });
    expect(onQuote).toHaveBeenLastCalledWith({
      quote: {
        maxFeePerGas: 2_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_000n,
      },
      gasLimit: 25_200n,
    });
    expect(screen.queryByText(/Error:/i)).toBeNull();
  });
});
