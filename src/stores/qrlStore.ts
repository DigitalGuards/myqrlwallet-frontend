import { blockchainKey, type BlockchainSelection } from "@/utils/storage/storage";
import { transactionHistoryStore } from "./transactionHistoryStore";
import { observeHistoryBroadcast } from "@/utils/historyBroadcast";
import { QRL_PROVIDER } from "@/config";
import { deriveHexSeedAsync } from "@/utils/crypto";
import { isDesktop, desktopSigner, qrlWallet } from "@/desktop/bridge";
import { decideActiveAccount, reconcileSignerWallets } from "@/desktop/walletHydration";
import type { AccountListItem, AccountSource } from "@/utils/storage";
import { StorageUtil } from "@/utils/storage";
import { log } from "@/utils";
import { logger } from "@/utils/log";
import { runAsPromise } from "@/utils/runAsPromise";
import { getQrlWeb3 } from "@/utils/web3";
import { getErrorMessage } from "@/utils/errors";
import { isCallable, isRecord } from "@/utils/guards";
import { historyHash } from "@/utils/transactionHistory";
import { approvalRejection, readSendReceipt, revertedTransactionMessage, sendErrorMessage } from "@/utils/sendStatus";
import type { SendDetails, SendReceipt } from "@/utils/sendStatus";
import { receiptExecutionStatus, QRL_TX_POLLING_CONFIG, SEND_TX_POLLING_CONFIG } from "@/utils/web3/txPolling";
import { keepSealedFilesOf } from "@/utils/proof/sealedFiles";
import { normalizeQrlAddress } from "@/utils/web3/address";
import { englishNetworkName } from "@/i18n/networkName";
import { formatUnits, parseUnits } from "@/utils/web3/units";
import {
  assertFeeQuoteWithinPolicy,
  capSuggestedTip,
  assertSignedFeeWithinApproved,
  FEE_NOT_SHOWN,
  type ApprovedFeeInput,
} from "@/utils/web3/feePolicy";
import type { DataFormat, Web3QRLInterface } from "@theqrl/web3";
import { action, computed, makeAutoObservable, observable, runInAction } from "mobx";
import { z } from "zod";
import { walletMutations } from "@/utils/nativeWalletMutation";
import { IS_V3_PROFILE, assertSupportedAccountSource, assertV3BrowserContext, V3_UNSUPPORTED_SIGNER_MESSAGE } from '@/config/runtimeProfile';
import { assertQualifiedV3MobileProvider, assertQualifiedV3Provider, qualifyV3MobileProvider, qualifyV3Provider } from '@/utils/extension/v3Provider';
import { isPinnedMainnet, V3_NETWORK_IDS, verifyNetworkIdentity, type NetworkConfig } from '@/config/deploymentProfile';
import { extensionAuthorizesAccount, restoreExtensionProvider } from '@/utils/extension/extensionConnection';

const PRICE_FETCH_TIMEOUT_MS = 10_000;
const MAX_PRICE_RESPONSE_BYTES = 64 * 1024;
const priceOverviewSchema = z.object({
  currentPrice: z.number().gt(0).lt(1_000_000),
  priceChange24h: z.number().min(-100).max(10_000),
});

type ActiveAccountType = {
  accountAddress: string;
  lastSeen: number; // Unix timestamp
  // Signer that owns `accountAddress`, carried alongside it so the two are
  // always written together. `qrlAccounts.accounts` can be empty or stale
  // while a balance refresh is in flight, and a missing entry there used to
  // degrade the active account to 'seed'.
  source: AccountSource;
};

type QrlAccountType = {
  accountAddress: string;
  accountBalance: unknown;
  source: AccountSource;
};

type QrlAccountsType = {
  accounts: QrlAccountType[];
  isLoading: boolean;
};

// Transaction status type, exported so token/NFT stores can write into
// the shared `transactionStatus` slot on this store.
export type TransactionStatus = {
  // 'timeout' is distinct from 'failed': the tx was broadcast and may still be
  // mined; the poller just stopped waiting. Never render it as a failure.
  state: 'idle' | 'preparing' | 'awaiting-approval' | 'rejected' | 'pending' | 'confirmed' | 'failed' | 'timeout';
  txHash: string | null;
  receipt: SendReceipt | null;
  error: string | null;
  details?: SendDetails;
}

type SendAttempt = {
  id: number;
  details: SendDetails;
  provider: Web3QRLInterface | undefined;
};

export type FeeLevel = 'low' | 'medium' | 'high';

const FEE_MULTIPLIERS: Record<FeeLevel, { maxFee: bigint; priorityFee: bigint }> = {
  low:    { maxFee: BigInt(100), priorityFee: BigInt(100) },  // 1x
  medium: { maxFee: BigInt(150), priorityFee: BigInt(125) },  // 1.5x / 1.25x
  high:   { maxFee: BigInt(200), priorityFee: BigInt(150) },  // 2x / 1.5x
};

// Legacy gasPrice-multiplier math. qrl_gasPrice already includes the base
// fee, so this overprices the tip; it remains only as the fallback in
// quoteFees for nodes/proxies that do not serve qrl_maxPriorityFeePerGas.
// No base fee is known here, so the tip is capped as if it were zero. The
// maximum fee keeps the full gas price: what the base fee does not use of it
// is refunded, while the tip is paid in full.
function applyFeeLevel(baseGasPrice: bigint, level: FeeLevel) {
  const m = FEE_MULTIPLIERS[level];
  return {
    maxFeePerGas: (baseGasPrice * m.maxFee) / BigInt(100),
    maxPriorityFeePerGas:
      (capSuggestedTip(baseGasPrice, BigInt(0)) * m.priorityFee) / BigInt(100),
  };
}

// Multipliers on the node's suggested tip (percent). The highest one is
// MAX_TIP_LEVEL_MULTIPLIER in feePolicy.ts.
const TIP_MULTIPLIERS: Record<FeeLevel, bigint> = {
  low: BigInt(100),
  medium: BigInt(150),
  high: BigInt(200),
};

export interface FeeQuote {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /**
   * The base fee this quote was built on. Absent when the quote came from the
   * legacy `qrl_gasPrice` fallback, which does not report one. The fee policy
   * uses it for its relative checks.
   */
  baseFeePerGas?: bigint | undefined;
  /** What the sender is expected to pay per gas at the current base fee. */
  expectedFeePerGas: bigint;
}

type RpcQuantity = string | number | bigint | boolean;

export type FeeMarketProvider = {
  getGasPrice(): Promise<RpcQuantity>;
  getMaxPriorityFeePerGas?: () => Promise<RpcQuantity>;
  getBlock?: (block: "latest") => Promise<{
    baseFeePerGas?: RpcQuantity | null;
  } | null | undefined>;
};

// EIP-1559 fees for a selector level: the tip scales the node's suggestion,
// and maxFee = 2 * baseFee + tip leaves headroom for several base-fee rises
// (unused headroom is refunded). Shared by native, token and NFT sends so
// every path signs with the policy the fee display quotes.
export async function quoteFees(
  provider: FeeMarketProvider,
  level: FeeLevel,
): Promise<FeeQuote> {
  let quote: FeeQuote;
  try {
    if (!provider.getMaxPriorityFeePerGas || !provider.getBlock) {
      throw new Error("Fee market methods unavailable");
    }
    const [suggestedTip, block] = await Promise.all([
      provider.getMaxPriorityFeePerGas(),
      provider.getBlock("latest"),
    ]);
    const baseFee = block?.baseFeePerGas;
    if (baseFee === undefined || baseFee === null) {
      throw new Error("Latest block has no base fee");
    }
    const baseFeePerGas = BigInt(baseFee);
    const maxPriorityFeePerGas =
      (capSuggestedTip(BigInt(suggestedTip), baseFeePerGas) *
        TIP_MULTIPLIERS[level]) /
      BigInt(100);
    quote = {
      maxFeePerGas: BigInt(2) * baseFeePerGas + maxPriorityFeePerGas,
      maxPriorityFeePerGas,
      baseFeePerGas,
      expectedFeePerGas: baseFeePerGas + maxPriorityFeePerGas,
    };
  } catch (error) {
    log(`Fee market quote unavailable, falling back to gasPrice: ${getErrorMessage(error)}`);
    const legacy = applyFeeLevel(BigInt(await provider.getGasPrice()), level);
    quote = { ...legacy, expectedFeePerGas: legacy.maxFeePerGas };
  }

  // Outside the try on purpose. Every number above came from the node behind
  // the RPC proxy, and the fallback is just as server-controlled as the fee
  // market, so an out-of-policy quote must fail rather than slip into the
  // fallback and be signed anyway.
  assertFeeQuoteWithinPolicy(quote);
  return quote;
}

// Provider responses cross a wire boundary and require runtime validation.
export interface ExtensionProvider {
  request: (args: {
    method: string;
    params?: unknown[] | object;
  }) => Promise<unknown>;
  // Add other methods if needed, e.g., for event handling
}

export type AccountPendingState = "loading" | "unreachable";

class QrlStore {
  qrlInstance?: Web3QRLInterface;
  qrlConnection: { isConnected: boolean; isLoading: boolean; qrlNetworkName: string; blockchain: BlockchainSelection } = {
    isConnected: false,
    // The first connection attempt starts together with the store.
    isLoading: true,
    qrlNetworkName: "",
    blockchain: "",
  };
  qrlAccounts: QrlAccountsType = { accounts: [], isLoading: false };
  activeAccount: ActiveAccountType = { accountAddress: "", lastSeen: 0, source: 'seed' };
  // Updated initial state
  transactionStatus: TransactionStatus = { state: 'idle', txHash: null, receipt: null, error: null };
  extensionProvider: ExtensionProvider | null = null; // NEW: Store the extension provider
  // Remote signer for accounts paired with the mobile app over the QRL
  // Connect relay (source 'mobile'). Same request() surface as the extension
  // provider; the live QRLConnect instance is owned by utils/mobileConnect.
  mobileProvider: ExtensionProvider | null = null;
  qrlPrice: number = 0; // USD price from Explorer
  qrlPriceChange24h: number = 0; // 24h price change percentage
  _priceFetchInFlight = false;

  // Cached reference to @theqrl/web3 utils, set during initializeBlockchain.
  // Stored on the instance so we don't re-import on every action call.
  _utils: Awaited<ReturnType<typeof getQrlWeb3>>["utils"] | undefined = undefined;
  _Web3: Awaited<ReturnType<typeof getQrlWeb3>>["default"] | undefined = undefined;

  // Handle for the pollForReceipt setInterval. Stored on the instance so any
  // disposal path (resetTransactionStatus, store re-init) can clear it.
  // Previously this lived in a function-local variable so a navigation or
  // store re-create left the interval ticking, leaking RPC calls and
  // potentially racing a stale receipt into the current transactionStatus.
  // Excluded from mobx via `_receiptPollerIntervalId: false` in
  // makeAutoObservable below; it's a non-observable runtime handle.
  _receiptPollerIntervalId: ReturnType<typeof setInterval> | null = null;
  _balanceRequestId = 0;
  _initializationRequestId = 0;
  /**
   * False until the first `validateActiveAccount()` since construction has
   * finished. Until then an empty `activeAccount` means "not known yet". A
   * failed initialization does not settle it. Settles once; later network
   * switches do not reopen it.
   */
  accountStateEstablished = false;
  _accountStateReady: Promise<void>;
  _resolveAccountState: () => void = () => undefined;
  _sendAttemptId = 0;
  _extensionProviderVersion = 0;
  _extensionRecovery: { address: string; version: number; promise: Promise<ExtensionProvider> } | null = null;

  // Desktop only: guards one-time registration of the signer lock-state
  // listener that re-hydrates the wallet list on unlock. Non-observable.
  _desktopUnlockListenerBound = false;

  // Callbacks wired by Store after construction so token/NFT init can run
  // *after* QrlStore has a live qrlInstance and network selection, and
  // without QrlStore taking a direct dependency on the other stores.
  onBlockchainReady?: () => Promise<void>;
  onActiveAccountChanged?: (newActiveAccount?: string) => Promise<void>;

  // NEW: Computed properties
  // 1) active account balance
  get activeAccountBalance(): unknown {
    if (!this.activeAccount.accountAddress) {
      return "0";
    }
    return (
      this.qrlAccounts.accounts.find(
        (account) => account.accountAddress === this.activeAccount.accountAddress,
      )?.accountBalance ?? "0"
    );
  }

  // 2) Source of the currently active account ('seed' by default if not found)
  //
  // The balance list is the first choice because `fetchAccounts` keeps it in
  // step with the persisted list. It can legitimately be EMPTY though: a
  // superseded `fetchAccounts` returns without writing it, which is the state
  // right after an import or an unlock re-hydration. Falling straight through
  // to 'seed' there would route an extension- or mobile-owned account down the
  // local-seed signing path for the width of that window, so the source that
  // `setActiveAccount`/`validateActiveAccount` recorded next to the address is
  // used instead.
  get activeAccountSource(): AccountSource {
    const currentAddr = this.activeAccount.accountAddress.toLowerCase();
    if (!currentAddr) return 'seed';
    return (
      this.qrlAccounts.accounts.find(
        (account) => account.accountAddress.toLowerCase() === currentAddr,
      )?.source ?? this.activeAccount.source
    );
  }

  // Why there is no active account yet, for pages that would otherwise say that
  // there is none. The stored accounts are read only after the network has
  // answered, so an empty `activeAccount` proves nothing before that.
  // "loading": the connection or the accounts are still being read.
  // "unreachable": the network did not answer, with or without a stored wallet.
  // null: there is an account, or the network answered and none is stored.
  get accountPending(): AccountPendingState | null {
    if (this.activeAccount.accountAddress) return null;
    const { isConnected, isLoading } = this.qrlConnection;
    if (isConnected) return this.accountStateEstablished ? null : "loading";
    return isLoading ? "loading" : "unreachable";
  }

  // Remote-signer provider for the ACTIVE account, or null for seed accounts.
  // Extension and mobile accounts share one request() surface; only the
  // transaction param shape differs (see sendTransactionViaProvider).
  get remoteProvider(): ExtensionProvider | null {
    const source = this.activeAccountSource;
    if (source === 'extension') return this.extensionProvider;
    if (source === 'mobile') return this.mobileProvider;
    return null;
  }

  // 3) Active account balance in USD. Zero wherever fiat is not shown.
  get activeAccountBalanceUsd(): number {
    if (!this.showsFiatValue) return 0;
    const balance = parseFloat(String(this.activeAccountBalance)) || 0;
    return balance * this.qrlPrice;
  }

  // 4) The configuration of the network this store is connected to. Every
  // network-scoped value (chain id, identity pins, explorer, token factory)
  // is read from here.
  get activeNetwork(): NetworkConfig | undefined {
    const blockchain = this.qrlConnection.blockchain;
    return Object.entries(QRL_PROVIDER).find(([id]) => id === blockchain)?.[1];
  }

  // 5) Fiat values belong to the pinned QRL 2.0 mainnet alone, and only while
  // its identity is verified (a v3 connection is marked connected only after
  // the chain id and genesis checks pass). Never on any testnet.
  get showsFiatValue(): boolean {
    return this.qrlConnection.isConnected && isPinnedMainnet(this.activeNetwork);
  }

  /** The chain id a v3 transaction is signed for: the active network's pin. */
  signingChainId(): string {
    const chainId = this.activeNetwork?.expectedChainId;
    if (!chainId) throw new Error('Network identity has not been verified');
    return chainId;
  }

  /**
   * Why a dApp session set up on `sessionChainId` may not sign on the active
   * network, or null when it may. Only the v3 networks pin a chain. A session
   * stored before the wallet recorded its chain was set up on the v3 testnet,
   * the only v3 network any earlier build listed.
   */
  dappSessionNetworkError(sessionChainId: string | null): string | null {
    const active = this.activeNetwork;
    if (!IS_V3_PROFILE || !active?.expectedChainId) return null;
    const chainId = sessionChainId ?? QRL_PROVIDER.TEST_NET_V3.expectedChainId;
    if (chainId === active.expectedChainId) return null;
    const sessionNetwork = englishNetworkName(
      Object.values(QRL_PROVIDER).find(
        (network) => !!network.expectedChainId && network.expectedChainId === chainId,
      )?.name ?? `chain ${chainId}`,
    );
    return `This dApp was connected on ${sessionNetwork}, and the wallet is now on ${englishNetworkName(active.name)}. Switch the wallet back to ${sessionNetwork} or reconnect the dApp.`;
  }

  constructor() {
    this._accountStateReady = new Promise<void>((resolve) => {
      this._resolveAccountState = resolve;
    });
    makeAutoObservable(this, {
      qrlInstance: observable.struct,
      qrlConnection: observable.struct,
      qrlAccounts: observable.struct,
      activeAccount: observable.struct,
      transactionStatus: observable.struct,
      extensionProvider: observable.ref, // Use ref for complex objects like providers
      mobileProvider: observable.ref,
      qrlPrice: observable,
      qrlPriceChange24h: observable,
      // Runtime handles + their cleanup helper are non-observable.
      _priceFetchInFlight: false,
      _utils: false,
      _Web3: false,
      _receiptPollerIntervalId: false,
      _balanceRequestId: false,
      _initializationRequestId: false,
      _accountStateReady: false,
      _resolveAccountState: false,
      _sendAttemptId: false,
      _extensionProviderVersion: false,
      _extensionRecovery: false,
      _desktopUnlockListenerBound: false,
      cancelReceiptPoller: false,
      hydrateDesktopWalletsFromSigner: false,
      // Callback hooks injected by Store are non-observable.
      onBlockchainReady: false,
      onActiveAccountChanged: false,
      activeAccountBalance: computed,
      activeAccountSource: computed,
      accountPending: computed,
      remoteProvider: computed,
      activeAccountBalanceUsd: computed,
      activeNetwork: computed,
      showsFiatValue: computed,
      fetchQrlPrice: action.bound,
      selectBlockchain: action.bound,
      setActiveAccount: action.bound,
      fetchQrlConnection: action.bound,
      fetchAccounts: action.bound,
      getAccountBalance: action.bound,
      signAndSendTransaction: action.bound,
      resetTransactionStatus: action.bound,
      setExtensionProvider: action.bound,
      ensureExtensionProvider: action.bound,
      setMobileProvider: action.bound,
      adoptMobileAccount: action.bound,
      removeMobileAccounts: action.bound,
      sendTransactionViaProvider: action.bound,
      estimateNativeTransferFee: action.bound,
    });

    // Log initialization
    log("QrlStore initialized");

    // Initialize blockchain asynchronously to avoid blocking constructor
    setTimeout(() => {
      void this.initializeBlockchain();
    }, 0);
  }

  /** Resolves when the account state has been established for the first time. */
  whenAccountStateEstablished(): Promise<void> {
    return this._accountStateReady;
  }

  private markAccountStateEstablished(): void {
    if (this.accountStateEstablished) return;
    runInAction(() => {
      this.accountStateEstablished = true;
    });
    this._resolveAccountState();
  }

  async fetchQrlPrice() {
    // No price lookup off the pinned mainnet, or when it has no explorer.
    const explorer = this.showsFiatValue ? this.activeNetwork?.explorer : "";
    if (!explorer || this._priceFetchInFlight) return;
    this._priceFetchInFlight = true;
    let controller: AbortController | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      // Created inside the try so a throw here still releases the in-flight guard.
      const requestController = new AbortController();
      controller = requestController;
      timeout = setTimeout(() => { requestController.abort(); }, PRICE_FETCH_TIMEOUT_MS);
      const res = await fetch(`${explorer}/api/overview`, {
        signal: requestController.signal,
      });
      if (!res.ok) return;
      const contentLength = res.headers.get("content-length");
      if (contentLength !== null && Number(contentLength) > MAX_PRICE_RESPONSE_BYTES) return;
      reader = res.body?.getReader();
      if (!reader) return;

      const decoder = new TextDecoder();
      let body = "";
      let bytesRead = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytesRead += value.byteLength;
        if (bytesRead > MAX_PRICE_RESPONSE_BYTES) return;
        body += decoder.decode(value, { stream: true });
      }
      const data: unknown = JSON.parse(body + decoder.decode());
      const parsed = priceOverviewSchema.safeParse(data);
      if (!parsed.success || requestController.signal.aborted) return;
      runInAction(() => {
        this.qrlPrice = parsed.data.currentPrice;
        this.qrlPriceChange24h = parsed.data.priceChange24h;
      });
    } catch (e) {
      log("Failed to fetch QRL price: " + getErrorMessage(e));
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      // Stop unread bodies after an HTTP or size rejection as well as a timeout.
      controller?.abort();
      if (reader) {
        void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      this._priceFetchInFlight = false;
    }
  }

  // Updated reset action. Method body runs inside an action automatically
  // because makeAutoObservable annotates this as `action.bound`, no
  // explicit runInAction needed for the synchronous state write.
  resetTransactionStatus() {
    // Always cancel any in-flight poller first so it can't race a stale
    // receipt into the freshly-reset transactionStatus.
    this.cancelReceiptPoller();
    this._sendAttemptId += 1;
    this.transactionStatus = { state: 'idle', txHash: null, receipt: null, error: null };
  }

  beginSend(details: Omit<SendDetails, 'blockchain'>): SendAttempt {
    this.resetTransactionStatus();
    const snapshot = { ...details, blockchain: this.qrlConnection.blockchain };
    this.transactionStatus = { ...this.transactionStatus, state: 'preparing', details: snapshot };
    return { id: this._sendAttemptId, details: snapshot, provider: this.qrlInstance };
  }

  isSendCurrent(attempt: SendAttempt): boolean {
    return attempt.id === this._sendAttemptId
      && attempt.provider === this.qrlInstance
      && attempt.details.blockchain === this.qrlConnection.blockchain;
  }

  awaitSendApproval(attempt: SendAttempt) {
    if (this.isSendCurrent(attempt) && attempt.details.signer !== 'seed') {
      this.transactionStatus = { ...this.transactionStatus, state: 'awaiting-approval' };
    }
  }

  recordSendBroadcast(attempt: SendAttempt, value: unknown, options: { poll?: boolean; onReceipt?: () => void } = {}) {
    const hash = historyHash(value);
    if (hash === null) throw new Error('The signer did not return a valid transaction hash. Check your signer and History before retrying.');
    transactionHistoryStore.record({ ...attempt.details, hash });
    if (!this.isSendCurrent(attempt)) return;
    if (this.transactionStatus.state === 'confirmed' || this.transactionStatus.receipt !== null) return;
    this.transactionStatus = { ...this.transactionStatus, state: 'pending', txHash: hash, error: null };
    if (options.poll !== false) void this.pollForReceipt(hash, options.onReceipt);
  }

  receiveSendReceipt(attempt: SendAttempt, value: unknown, reason?: string): boolean {
    const receipt = readSendReceipt(value);
    if (receipt === null) return false;
    const hash = historyHash(receipt.transactionHash);
    if (hash === null) return false;
    if (!this.isSendCurrent(attempt)) return false;
    if (this.transactionStatus.txHash !== null && this.transactionStatus.txHash !== hash) return false;
    if (this.transactionStatus.receipt !== null) return false;
    transactionHistoryStore.record({ ...attempt.details, hash });
    transactionHistoryStore.settle(attempt.details.blockchain, attempt.details.from, hash, value);
    this.cancelReceiptPoller();
    const succeeded = receiptExecutionStatus(receipt.status) === true;
    this.transactionStatus = {
      ...this.transactionStatus, state: succeeded ? 'confirmed' : 'failed',
      txHash: hash, receipt,
      error: succeeded ? null : reason ?? revertedTransactionMessage(value),
    };
    void this.fetchAccounts();
    return true;
  }

  failSend(attempt: SendAttempt, error: unknown) {
    if (attempt.id !== this._sendAttemptId) return;
    const message = sendErrorMessage(error);
    if (isRecord(error) && this.receiveSendReceipt(attempt, error['receipt'], message)) return;
    if (this.transactionStatus.receipt !== null) return;
    if (this.transactionStatus.txHash !== null) {
      // A broadcast hash remains pending in History when receipt observation stops.
      this.transactionStatus = {
        ...this.transactionStatus, state: 'timeout',
        error: `Confirmation is unavailable: ${message} Check History or the explorer before sending again.`,
      };
      this.cancelReceiptPoller();
      return;
    }
    const rejection = this.transactionStatus.state === 'awaiting-approval' ? approvalRejection(error) : null;
    this.transactionStatus = {
      ...this.transactionStatus, state: rejection === null ? 'failed' : 'rejected',
      error: rejection ?? message,
    };
  }

  observeSend(attempt: SendAttempt, source: unknown, onReceipt?: () => void, nonce?: unknown) {
    if (!isRecord(source) || !isCallable(source['on'])) throw new Error('Transaction broadcast is unavailable.');
    observeHistoryBroadcast(source, { ...attempt.details, nonce });
    source['on']('transactionHash', (hash: unknown) => {
      try { this.recordSendBroadcast(attempt, hash, { poll: false }); }
      catch (error) { this.failSend(attempt, error); }
    });
    const receive = (value: unknown) => {
      if (this.receiveSendReceipt(attempt, value)) onReceipt?.();
    };
    const fail = (error: unknown) => { this.failSend(attempt, error); };
    source['on']('receipt', receive);
    source['on']('error', fail);
    // PromiEvents also reject their promise when they emit an error.
    if (isCallable(source['then'])) void source['then'](receive, fail);
  }

  // Cancels the pollForReceipt setInterval (if any) and clears the handle.
  // Safe to call when no poller is running. Exposed so any external
  // teardown (page unmount, dapp disconnect, store re-init) can stop the
  // up-to-5-minute RPC loop instead of leaking it.
  cancelReceiptPoller() {
    if (this._receiptPollerIntervalId !== null) {
      clearInterval(this._receiptPollerIntervalId);
      this._receiptPollerIntervalId = null;
    }
  }

  async initializeBlockchain() {
    const initialization = ++this._initializationRequestId;
    this._balanceRequestId++;
    // Re-initializing the blockchain (e.g. network switch) invalidates any
    // in-flight receipt poller bound to the previous provider's RPC; cancel
    // it before bringing up the new connection.
    this.cancelReceiptPoller();
    try {
      assertV3BrowserContext();
      if (IS_V3_PROFILE) {
        runInAction(() => {
          this.qrlInstance = undefined;
          this.qrlConnection = { ...this.qrlConnection, isConnected: false, isLoading: true };
        });
      }
      const selectedBlockChain = await StorageUtil.getBlockChain();
      if (IS_V3_PROFILE && (typeof selectedBlockChain !== 'string' || !V3_NETWORK_IDS.includes(selectedBlockChain))) {
        throw new Error('This network is not available in this build');
      }
      const network = QRL_PROVIDER[blockchainKey(selectedBlockChain)];
      const { name, url } = network;

      runInAction(() => {
        this.qrlConnection = {
          ...this.qrlConnection,
          qrlNetworkName: name,
          blockchain: selectedBlockChain,
        };
      });

      if (!this._Web3) {
        const mod = await getQrlWeb3();
        this._Web3 = mod.default;
        this._utils = mod.utils;
      }
      const Web3 = this._Web3;
      const httpProvider = new Web3.providers.HttpProvider(url);
      // QRL blocks are ~60s; web3's default 1s receipt polling + 24-confirmation
      // watch fires ~100 RPC calls per tx. QRL_TX_POLLING_CONFIG slows it to ~10.
      const { qrl } = new Web3({ provider: httpProvider, config: QRL_TX_POLLING_CONFIG });
      if (IS_V3_PROFILE) {
        await verifyNetworkIdentity({ request: (args) => qrl.requestManager.send(args) }, network);
      }
      if (initialization !== this._initializationRequestId) return;

      runInAction(() => {
        this.qrlInstance = qrl;
      });

      await this.fetchQrlConnection();
      if (IS_V3_PROFILE && !this.qrlConnection.isConnected) throw new Error('The network connection could not be verified');
      // Desktop: reconcile the account list against the signer (source of
      // truth for which wallets exist) BEFORE fetchAccounts reads the list,
      // so a wallet the signer can unlock is never shown as "0 wallets".
      if (isDesktop) await this.hydrateDesktopWalletsFromSigner();
      await this.fetchAccounts();
      void this.fetchQrlPrice(); // Fire-and-forget, non-blocking
      await this.validateActiveAccount();

      // Hand off to TokenStore (and any other domain store wired by Store)
      // for its post-connection bootstrap. Token state used to be loaded
      // inline here; it's now owned by tokenStore.initialize().
      await this.onBlockchainReady?.();

      // Log successful initialization
      log("Blockchain initialized successfully");
    } catch (error) {
      if (initialization === this._initializationRequestId) {
        runInAction(() => {
          if (IS_V3_PROFILE) {
            this.qrlInstance = undefined;
            this.qrlConnection = { ...this.qrlConnection, isConnected: false };
          }
          this.qrlConnection = { ...this.qrlConnection, isLoading: false };
        });
      }
      logger.error('Failed to initialize blockchain:', error);
      log("Error initializing blockchain: " + String(error));
    }
  }

  async selectBlockchain(selectedBlockchain: string) {
    if (IS_V3_PROFILE && !V3_NETWORK_IDS.includes(selectedBlockchain)) throw new Error('This network is not available in this build');
    await StorageUtil.setBlockChain(selectedBlockchain);
    await this.initializeBlockchain();
  }

  async setActiveAccount(newActiveAccount?: string, source: AccountSource = 'seed') {
    assertSupportedAccountSource(source);
    if (source === 'extension' && newActiveAccount) await this.ensureExtensionProvider(newActiveAccount);
    if (source === 'mobile') assertQualifiedV3MobileProvider(this.mobileProvider);
    const currentBlockchain = this.qrlConnection.blockchain;
    const normalizedActiveAccount = newActiveAccount
      ? normalizeQrlAddress(newActiveAccount) ?? undefined
      : undefined;
    if (newActiveAccount && !normalizedActiveAccount) {
      throw new Error('Active account must be a valid QIP-55 address');
    }

    // Desktop: keep the signer's active wallet in step with the UI selection.
    // Best-effort: a watch-only address is not a desktop wallet ("no such
    // wallet on this device"), and switching to a NON-session wallet makes the
    // desktop lock and raise its native unlock window, which is the intended
    // per-account password UX. Never block the renderer-side switch on it.
    if (isDesktop && normalizedActiveAccount) {
      try {
        const signer: {
          listWallets(): Promise<Awaited<ReturnType<typeof desktopSigner.listWallets>> | null | undefined>;
        } = desktopSigner;
        const list = await signer.listWallets();
        const wallets = Array.isArray(list?.wallets) ? list.wallets : [];
        if (wallets.some((w) => w.address.toLowerCase() === normalizedActiveAccount.toLowerCase())) {
          await desktopSigner.setActiveWallet(normalizedActiveAccount);
        }
      } catch (error) {
        logger.error('Desktop setActiveWallet failed (continuing with UI switch):', error);
      }
    }

    await StorageUtil.setActiveAccount(
      currentBlockchain,
      normalizedActiveAccount,
    );

    runInAction(() => {
      this.activeAccount = {
        ...this.activeAccount,
        accountAddress: normalizedActiveAccount ?? "",
        // Carry the caller's source with the address: `fetchAccounts` below
        // has not run yet, so `qrlAccounts.accounts` still describes the
        // previous selection.
        source: normalizedActiveAccount ? source : 'seed',
      };
    });

    let storedAccountList: AccountListItem[] = [];
    try {
      const accountListFromStorage = await StorageUtil.getAccountList(
        currentBlockchain,
      );
      storedAccountList = [...accountListFromStorage];

      if (normalizedActiveAccount) {
        const existingIndex = storedAccountList.findIndex(item => item.address.toLowerCase() === normalizedActiveAccount.toLowerCase());
        if (existingIndex >= 0) {
          // Update source if needed
          storedAccountList[existingIndex] = { address: normalizedActiveAccount, source };
        } else {
          // Add new account
          storedAccountList.push({ address: normalizedActiveAccount, source });
        }
      }
    } finally {
      await StorageUtil.setAccountList(
        currentBlockchain,
        storedAccountList,
      );

      // Explicitly trigger refreshes after setting active account
      await this.fetchAccounts(); // Refresh the full list and balances
      // Token-side bookkeeping (clear+re-seed, discover, refresh balances)
      // is now owned by tokenStore.handleActiveAccountChanged.
      await this.onActiveAccountChanged?.(normalizedActiveAccount);
    }
  }

  async fetchQrlConnection(): Promise<void> {
    const provider = this.qrlInstance;
    // Without an instance the start itself failed, so start again.
    if (!provider) return this.initializeBlockchain();
    this.qrlConnection = { ...this.qrlConnection, isLoading: true };
    try {
      if (IS_V3_PROFILE) {
        assertV3BrowserContext();
        const blockchain = this.qrlConnection.blockchain;
        const network = this.activeNetwork;
        if (!network || typeof blockchain !== 'string' || !V3_NETWORK_IDS.includes(blockchain)) {
          throw new Error('The v3 network is unavailable');
        }
        await verifyNetworkIdentity({ request: (args) => provider.requestManager.send(args) }, network);
      }
      // Add timeout to prevent hanging on unreachable networks
      const connectionCheckPromise = this.qrlInstance?.net.isListening();
      const timeoutPromise = new Promise<boolean>((_, reject) =>
        setTimeout(() => { reject(new Error('Connection timeout')); }, 5000)
      );

      const isListening = await Promise.race([
        connectionCheckPromise,
        timeoutPromise
      ]).then(result => result ?? false).catch(() => false);
      if (IS_V3_PROFILE && provider !== this.qrlInstance) return;

      runInAction(() => {
        this.qrlConnection = {
          ...this.qrlConnection,
          isConnected: isListening,
        };
      });
    } catch (error) {
      logger.error('Failed to fetch qrl connection:', error);
      runInAction(() => {
        this.qrlConnection = { ...this.qrlConnection, isConnected: false };
      });
    } finally {
      runInAction(() => {
        this.qrlConnection = { ...this.qrlConnection, isLoading: false };
      });
    }
  }

  /**
   * Desktop: reconcile the renderer's account list with the signer's wallets.
   *
   * The signer (encrypted seed files on disk) is the source of truth for which
   * wallets exist; the renderer's localStorage list is only written during the
   * in-renderer import/create flow, so the two can diverge (localStorage
   * cleared, a wallet provisioned in another session, a per-network list
   * mismatch), which would strand a real wallet behind the empty "Let's start"
   * screen even though the native unlock window can open it.
   *
   * listWallets returns addresses only (no decryption), so this works even
   * while the signer is locked at startup. Also registers, once, a lock-state
   * listener that re-runs on unlock (covering wallets added/removed in-session
   * and any main that gates listWallets behind an open session). Best-effort:
   * any bridge failure leaves the localStorage list untouched.
   */
  async hydrateDesktopWalletsFromSigner(): Promise<void> {
    if (!isDesktop) return;

    if (!this._desktopUnlockListenerBound) {
      this._desktopUnlockListenerBound = true;
      try {
        desktopSigner.onLockStateChanged((locked) => {
          if (locked) return;
          // Re-run the FULL init sequence for the list: hydrate, refetch, then
          // validateActiveAccount, which is the only thing that copies the
          // stored active account into the activeAccount observable the Home
          // screen gates on. Without it, a first hydration that found nothing
          // (signer mid-restart at boot) would populate the list on unlock but
          // still show the "Let's start" onboarding card until an app restart.
          void this.hydrateDesktopWalletsFromSigner()
            .then(() => this.fetchAccounts())
            .then(async () => {
              const before = this.activeAccount.accountAddress;
              await this.validateActiveAccount();
              const after = this.activeAccount.accountAddress;
              // Adoption on this path changes the active account outside
              // setActiveAccount, and TokenStore/NftStore are purely
              // hook-driven: fire the same hook so token/NFT state re-scopes
              // to the adopted account instead of staying on the boot-time
              // (possibly empty) scope.
              if (after && after !== before) await this.onActiveAccountChanged?.(after);
            })
            .catch((error: unknown) => {
              logger.error('Desktop unlock re-hydration failed:', error);
            });
        });
      } catch (error) {
        // A shell predating onLockStateChanged must not abort blockchain init;
        // the one-shot hydration below still runs.
        logger.error('Desktop lock-state listener unavailable:', error);
      }
    }

    let signerAddresses: string[] = [];
    let signerActive: string | null = null;
    // listWallets reads the seed files on disk, so its answer is authoritative
    // even when empty (every wallet removed). The getStatus fallback is not:
    // an empty result there may just be a locked/mid-restart signer, so it
    // must never trigger the removal side of the reconcile.
    let authoritative = false;
    // A damaged wallet file is left out of an authoritative list. The account
    // comes back with its file, so only a complete list may erase for good.
    let complete = false;
    try {
      const signer: {
        listWallets(): Promise<{
          wallets?: Awaited<ReturnType<typeof desktopSigner.listWallets>>['wallets'] | null;
          active: string | null;
          complete?: boolean;
        }>;
      } = desktopSigner;
      const listed = await signer.listWallets();
      signerAddresses = (listed.wallets ?? []).map((w) => w.address);
      signerActive = listed.active;
      authoritative = true;
      complete = listed.complete === true;
    } catch {
      // Older mains may not implement listWallets: fall back to the single
      // active address from getStatus.
      try {
        const signer: {
          getStatus(): Promise<{ address?: string | null; activeAddress?: string | null }>;
        } = desktopSigner;
        const status = await signer.getStatus();
        if (status.address) signerAddresses = [status.address];
        signerActive = status.activeAddress ?? status.address ?? null;
      } catch (error) {
        logger.error('Desktop wallet hydration failed:', error);
        return;
      }
    }
    if (signerAddresses.length === 0 && !authoritative) return;

    // Storage reconcile is best-effort and MUST NOT throw: this method runs
    // inside initializeBlockchain's try, so an uncaught throw here (e.g. a
    // corrupt stored account list entry, or a localStorage quota error) would
    // skip fetchAccounts, validateActiveAccount, and token/NFT init. Contain
    // it so a hydration failure only loses the reconcile, never the rest of
    // blockchain init.
    try {
      const blockchain = this.qrlConnection.blockchain;
      const stored = await StorageUtil.getAccountList(blockchain);
      // The drop side of the reconcile runs ONLY off an authoritative list;
      // the getStatus fallback reports at most one address and must never
      // erase the others.
      const { list, changed } = reconcileSignerWallets(stored, signerAddresses, authoritative);
      if (changed) await StorageUtil.setAccountList(blockchain, list);
      // The names of sealed files are private and go with their wallet.
      if (complete) keepSealedFilesOf(signerAddresses);

      // Decide the renderer's active account. On desktop it MUST mirror the
      // signer's unlocked/selected account (see decideActiveAccount): a send
      // builds `from` from the renderer active, so a stale one that differs
      // from the unlocked session is rejected by the signer ("signing account
      // mismatch"). The decision is a pure, unit-tested helper.
      const storage: {
        getActiveAccount(blockchain: BlockchainSelection): Promise<string | null | undefined>;
      } = StorageUtil;
      const storedActive = await storage.getActiveAccount(blockchain);
      const decision = decideActiveAccount({
        list,
        storedActive,
        signerActive,
        signerAddresses,
        authoritative,
      });
      if (decision.action !== 'none') {
        // Re-read immediately before applying: if a concurrent setActiveAccount
        // (a user switch) landed during the awaits above, the stored pointer no
        // longer equals what we based the decision on. The live user selection
        // wins, so skip this write rather than clobbering it back to the
        // (now stale) signer snapshot. The next lock/unlock re-hydration
        // reconciles from a fresh snapshot.
        const freshActive = await storage.getActiveAccount(blockchain);
        if ((freshActive ?? '') !== (storedActive ?? '')) {
          log('Desktop hydration: active account changed mid-reconcile; skipping adopt.');
        } else if (decision.action === 'set') {
          await StorageUtil.setActiveAccount(blockchain, decision.address);
        } else {
          await StorageUtil.clearActiveAccount(blockchain);
        }
      }
    } catch (error) {
      logger.error('Desktop wallet hydration: storage reconcile failed:', error);
    }
  }

  async fetchAccounts() {
    const requestId = ++this._balanceRequestId;
    const blockchain = this.qrlConnection.blockchain;
    const provider = this.qrlInstance;
    const isCurrent = () => requestId === this._balanceRequestId
      && blockchain === this.qrlConnection.blockchain && provider === this.qrlInstance;
    this.qrlAccounts = { ...this.qrlAccounts, isLoading: true };

    let storedAccountsList: AccountListItem[] = [];
    const accountListFromStorage = await StorageUtil.getAccountList(
      blockchain,
    );
    storedAccountsList = accountListFromStorage;
    try {
      const accountsWithBalance: QrlAccountsType["accounts"] =
        await Promise.all(
          storedAccountsList.map(async ({ address, source }) => {
            const accountBalance =
              (await provider?.getBalance(address)) ?? BigInt(0);
            const utils = this._utils ?? (await getQrlWeb3()).utils;
            const convertedAccountBalance = utils.fromPlanck(accountBalance, "quanta");
            return {
              accountAddress: address,
              accountBalance: convertedAccountBalance,
              source,
            };
          }),
        );
      const balanceMap: Record<string, unknown> = {};
      accountsWithBalance.forEach(a => { balanceMap[a.accountAddress] = a.accountBalance; });
      if (!isCurrent()) return;
      await StorageUtil.setBalanceCache(blockchain, balanceMap);
      if (!isCurrent()) return;
      runInAction(() => {
        this.qrlAccounts = {
          ...this.qrlAccounts,
          accounts: accountsWithBalance,
        };
      });
    } catch (_error) {
      const cachedBalances = await StorageUtil.getBalanceCache(blockchain);
      if (!isCurrent()) return;
      runInAction(() => {
        this.qrlAccounts = {
          ...this.qrlAccounts,
          accounts: storedAccountsList.map(({ address, source }) => ({
            accountAddress: address,
            accountBalance: cachedBalances[address] ?? "0",
            source,
          })),
        };
      });
    } finally {
      runInAction(() => {
        if (isCurrent()) this.qrlAccounts = { ...this.qrlAccounts, isLoading: false };
      });
    }
  }

  /**
   * Confirm the stored active account still names a known account, and mirror
   * it into the `activeAccount` observable the Home screen gates on.
   *
   * The check runs against the PERSISTED account list, which is the same
   * source `fetchAccounts` reads. It deliberately does NOT use
   * `qrlAccounts.accounts`: that observable is only written by the winner of
   * `fetchAccounts`' `_balanceRequestId` race, so a superseded call resolves
   * without refreshing it. Two refresh paths run concurrently right after a
   * desktop import (the explicit `setActiveAccount`, and the re-hydration the
   * signer's unlock event fires), so the loser's early return used to leave an
   * empty `accounts` array here, the lookup missed, and this method cleared
   * the freshly imported account: the wallet was on disk and in the stored
   * list, yet the app fell back to the empty "Let's start" screen.
   *
   * Address comparison is case-insensitive and adopts the list's canonical
   * casing, so a casing drift between the two keys cannot clear a live
   * account either.
   */
  async validateActiveAccount() {
    try {
      const storedActiveAccount = await StorageUtil.getActiveAccount(
        this.qrlConnection.blockchain,
      );

      const storedAccountList = await StorageUtil.getAccountList(
        this.qrlConnection.blockchain,
      );
      const storedActiveKey = storedActiveAccount.toLowerCase();
      const confirmedEntry = storedActiveKey
        ? storedAccountList.find(
            (item: AccountListItem | null | undefined) =>
              typeof item?.address === "string" &&
              item.address.toLowerCase() === storedActiveKey,
          )
        : undefined;
      const confirmedExistingActiveAccount = confirmedEntry?.address ?? "";

      if (!confirmedExistingActiveAccount) {
        await StorageUtil.clearActiveAccount(this.qrlConnection.blockchain);
      }

      this.activeAccount = {
        ...this.activeAccount,
        accountAddress: confirmedExistingActiveAccount,
        // Adopt the source from the SAME list entry that confirmed the
        // address. Without it the account would read as 'seed' until the next
        // `fetchAccounts` lands, and an extension- or mobile-owned account
        // would briefly offer the local PIN + seed signing path.
        source: confirmedEntry?.source ?? 'seed',
      };

      // Only log if we actually have an active account
      if (confirmedExistingActiveAccount) {
        log("Active account validated: " + confirmedExistingActiveAccount);
      }
    } catch (error) {
      logger.error('Failed to validate active account:', error);
      log("Error validating active account: " + String(error));
    } finally {
      // The only place that settles the signal. On the desktop wallet the first
      // validation can find no account while the signer is locked: the state
      // then counts as known and requests are refused until unlock, as before.
      this.markAccountStateEstablished();
    }
  }

  getAccountBalance(accountAddress: string): unknown {
    return (
      this.qrlAccounts.accounts.find(
        (account) => account.accountAddress === accountAddress,
      )?.accountBalance ?? "0"
    );
  }

  // Quote the complete transfer with the same gas and fee policy as its signer.
  async estimateNativeTransferFee(
    feeLevel: FeeLevel,
    transfer: { from: string; to: string; value: string },
  ): Promise<string> {
    if (IS_V3_PROFILE) await this.assertNetworkReady();
    const value = parseUnits(transfer.value, 18);
    if (value < 0n) throw new Error("Transfer value must be nonnegative");
    let gas: bigint;
    let maxFeePerGas: bigint;
    if (isDesktop) {
      const quote = await qrlWallet().buildTransaction({
        from: transfer.from, to: transfer.to, value: value.toString(), feeLevel,
      });
      if (quote.gas === undefined || quote.maxFeePerGas === undefined) {
        throw new Error("Desktop fee quote is unavailable");
      }
      gas = BigInt(quote.gas);
      maxFeePerGas = BigInt(quote.maxFeePerGas);
    } else {
      if (this.activeAccountSource === 'mobile') {
        throw new Error("The paired phone determines its own fee reserve");
      }
      const provider = this.qrlInstance;
      if (!provider) throw new Error("Wallet not connected. Please try again.");
      const fees = await quoteFees(provider, feeLevel);
      gas = BigInt(await provider.estimateGas<DataFormat>({
        from: transfer.from, to: transfer.to, value: value.toString(), type: '0x2',
        maxFeePerGas: `0x${fees.maxFeePerGas.toString(16)}`,
        maxPriorityFeePerGas: `0x${fees.maxPriorityFeePerGas.toString(16)}`,
      }));
      maxFeePerGas = fees.maxFeePerGas;
    }
    if (gas <= 0n || maxFeePerGas < 0n) throw new Error("Invalid transfer fee quote");
    return formatUnits(gas * maxFeePerGas, 18);
  }

  /**
   * Refuse to sign locally for an address the persisted account list attributes
   * to a remote signer.
   *
   * The UI branches on `activeAccountSource`, which is derived from in-memory
   * state that can lag a storage write. This check reads the list itself, so it
   * holds even inside a refresh window, and it runs before any seed material is
   * derived or sent.
   */
  async assertLocalSeedAccount(address: string): Promise<void> {
    const storedAccountList = await StorageUtil.getAccountList(
      this.qrlConnection.blockchain,
    );
    const key = address.toLowerCase();
    const entry = storedAccountList.find(
      (item: AccountListItem | null | undefined) =>
        typeof item?.address === "string" && item.address.toLowerCase() === key,
    );
    if (!entry || entry.source === 'seed') return;
    throw new Error(
      entry.source === 'mobile'
        ? "This account is signed by the paired mobile app. Confirm the transfer there."
        : "This account is signed by the extension wallet. Confirm the transfer there.",
    );
  }

  // Refactored signAndSendTransaction
  async signAndSendTransaction(
    from: string,
    to: string,
    value: string,
    mnemonicPhrases: string,
    feeLevel: FeeLevel = 'medium',
    /**
     * What the user was shown: the quote and the gas limit the figure on
     * screen was computed from. Signing holds to that total, so neither a
     * dearer re-quote nor a larger gas re-estimate can produce a fee nobody
     * agreed to. A screen that displays no fee must say so with FEE_NOT_SHOWN.
     */
    approvedFee: ApprovedFeeInput | undefined,
  ) {
    const attempt = this.beginSend({ from, to, amount: value, asset: 'Quanta', signer: isDesktop ? 'desktop' : 'seed' });
    const signingGeneration = walletMutations.captureGeneration();
    const signingProvider = this.qrlInstance;
    const signingBlockchain = this.qrlConnection.blockchain;
    const currentProvider = (): Web3QRLInterface | undefined => this.qrlInstance;
    const assertSigningCurrent = (): void => {
      if (!walletMutations.isCurrent(signingGeneration)
        || !this.isSendCurrent(attempt)
        || signingProvider !== this.qrlInstance
        || signingBlockchain !== this.qrlConnection.blockchain) {
        throw new Error("Wallet changed while preparing the transaction");
      }
    };
    if (IS_V3_PROFILE) {
      try {
        await this.assertNetworkReady();
        assertSigningCurrent();
      }
      catch (error) {
        this.failSend(attempt, error);
        return;
      }
    }

    // Desktop: build calldata-free native transfer in main, confirm + sign in
    // the signer, and broadcast, all without any seed material in the renderer.
    // `mnemonicPhrases` is intentionally unused here (the renderer never holds
    // it on desktop). The bridge wants the value in smallest units.
    if (isDesktop) {
      try {
        await this.assertLocalSeedAccount(from);
        const utils = this._utils ?? (await getQrlWeb3()).utils;
        const valuePlanck = BigInt(utils.toPlanck(value, "quanta")).toString();
        this.awaitSendApproval(attempt);
        assertSigningCurrent();
        const result: unknown = await desktopSigner.signAndSendTransaction({
          from,
          to,
          value: valuePlanck,
          feeLevel,
        });
        if (!isRecord(result)) throw new Error('The desktop signer returned an invalid response.');
        this.recordSendBroadcast(attempt, result['transactionHash']);
      } catch (error) {
        this.failSend(attempt, error);
      }
      return;
    }

    try {
      // Last line of defence before local seed signing: the stored list, not
      // the possibly-stale in-memory account list, decides who owns `from`.
      await this.assertLocalSeedAccount(from);

      // Fetch the next available nonce, including pending transactions
      const nonce = await this.qrlInstance?.getTransactionCount(from, "pending");

      if (!this.qrlInstance) throw new Error("Wallet not connected. Please try again.");
      const signingQuote = await quoteFees(this.qrlInstance, feeLevel);
      const { maxFeePerGas, maxPriorityFeePerGas } = signingQuote;
      const utils = this._utils ?? (await getQrlWeb3()).utils;

      const transactionObject = {
        from,
        to,
        ...(IS_V3_PROFILE ? { chainId: this.signingChainId() } : {}),
        value: utils.toPlanck(value, "quanta"),
        type: '0x2',
        maxFeePerGas: utils.toHex(maxFeePerGas),
        maxPriorityFeePerGas: utils.toHex(maxPriorityFeePerGas),
        nonce: nonce,
      };
      const gas = await currentProvider()?.estimateGas<DataFormat>(transactionObject);
      if (gas === undefined) throw new Error("Wallet not connected. Please try again.");
      // Sign the fee the user saw, as a total, or stop and let them look at
      // the new figure. Checked after the gas estimate, because the displayed
      // maximum is gas times price and a guard on the price alone leaves the
      // gas side free to grow.
      if (approvedFee !== FEE_NOT_SHOWN) {
        assertSignedFeeWithinApproved(
          { quote: signingQuote, gasLimit: BigInt(gas) },
          approvedFee,
        );
      }
      // Run the MLDSA87 derivation in the crypto worker so the 50–300 ms
      // expansion doesn't freeze the main thread mid-Send animation.
      // Subsequent signTransaction call is comparatively cheap.
      assertSigningCurrent();
      const privateKey = await deriveHexSeedAsync(mnemonicPhrases);

      // Sign the transaction first to ensure validity before proceeding
      if (IS_V3_PROFILE) await this.assertNetworkReady();
      assertSigningCurrent();
      const seedSigningProvider: {
        accounts: {
          signTransaction(...args: Parameters<Web3QRLInterface['accounts']['signTransaction']>):
            Promise<Awaited<ReturnType<Web3QRLInterface['accounts']['signTransaction']>> | null | undefined>;
        };
      } | undefined = currentProvider();
      const signedTransaction =
        await seedSigningProvider?.accounts.signTransaction(
          { ...transactionObject, gas },
          privateKey
        );

      if (!signedTransaction || !signedTransaction.rawTransaction) {
        throw new Error("Transaction could not be signed");
      }

      // Keep the seed polling window scoped to this send.
      const Web3 = this._Web3 ?? (await getQrlWeb3()).default;
      if (IS_V3_PROFILE) await this.assertNetworkReady();
      assertSigningCurrent();
      const { qrl } = new Web3({
        provider: this.qrlInstance.currentProvider,
        config: SEND_TX_POLLING_CONFIG,
      });
      const promiEvent = qrl.sendSignedTransaction(
        signedTransaction.rawTransaction
      );

      this.observeSend(attempt, promiEvent, undefined, nonce);
    } catch (error) {
      this.failSend(attempt, error);
    }
  }

  // NEW: Action to set or clear the extension provider
  setExtensionProvider(provider: ExtensionProvider | null) {
    if (provider) assertSupportedAccountSource('extension');
    if (provider) assertQualifiedV3Provider(provider);
    this._extensionProviderVersion += 1;
    runInAction(() => {
      this.extensionProvider = provider;
      if (provider) {
        log("Extension provider set.");
      } else {
        log("Extension provider cleared.");
        // Optional: Consider if clearing the provider should also clear the active account
        // if the active account *was* from the extension.
        // if (this.activeAccount?.isFromExtension) { // Need a way to track this
        //   this.setActiveAccount(undefined);
        // }
      }
    });
  }

  // Account metadata survives reloads; the live provider is reacquired on use.
  async ensureExtensionProvider(address = this.activeAccount.accountAddress): Promise<ExtensionProvider> {
    assertSupportedAccountSource('extension');
    if (this.extensionProvider) assertQualifiedV3Provider(this.extensionProvider);
    const version = this._extensionProviderVersion;
    const pending = this._extensionRecovery;
    if (pending?.address === address && pending.version === version) return pending.promise;

    const activeAddress = this.activeAccount.accountAddress;
    const source = this.activeAccountSource;
    const blockchain = this.qrlConnection.blockchain;
    const rpc = this.qrlInstance;
    const current = this.extensionProvider;
    const promise = (async () => {
      const provider = await restoreExtensionProvider(address, current, this.activeNetwork);
      if (version !== this._extensionProviderVersion || current !== this.extensionProvider
        || activeAddress !== this.activeAccount.accountAddress || source !== this.activeAccountSource
        || blockchain !== this.qrlConnection.blockchain || rpc !== this.qrlInstance) {
        throw new Error('Wallet changed while reconnecting the extension.');
      }
      if (!provider) throw new Error('Extension not connected.');
      if (provider !== current) this.setExtensionProvider(provider);
      return provider;
    })();
    const recovery = { address, version, promise };
    this._extensionRecovery = recovery;
    try {
      return await promise;
    } finally {
      if (this._extensionRecovery === recovery) this._extensionRecovery = null;
    }
  }

  // Set or clear the mobile-app relay provider (owned by utils/mobileConnect).
  setMobileProvider(provider: ExtensionProvider | null) {
    if (provider) {
      assertSupportedAccountSource('mobile');
      assertQualifiedV3MobileProvider(provider);
    }
    runInAction(() => {
      this.mobileProvider = provider;
      log(provider ? "Mobile provider set." : "Mobile provider cleared.");
    });
  }

  // Make `address` the single mobile-sourced account: a pairing represents
  // exactly one phone account, so an accountsChanged to a new address
  // replaces the old entry rather than accumulating stale ones.
  async adoptMobileAccount(address: string) {
    const blockchain = this.qrlConnection.blockchain;
    try {
      const list = await StorageUtil.getAccountList(blockchain);
      const filtered = list.filter(
        (item) =>
          item.source !== 'mobile' ||
          item.address.toLowerCase() === address.toLowerCase(),
      );
      if (filtered.length !== list.length) {
        await StorageUtil.setAccountList(blockchain, filtered);
      }
    } catch (error) {
      logger.error('Failed to prune stale mobile accounts:', error);
    }
    await this.setActiveAccount(address, 'mobile');
  }

  // Remove every mobile-sourced account (pairing ended, from either side).
  async removeMobileAccounts() {
    const blockchain = this.qrlConnection.blockchain;
    const activeWasMobile = this.activeAccountSource === 'mobile';
    try {
      const list = await StorageUtil.getAccountList(blockchain);
      const filtered = list.filter((item) => item.source !== 'mobile');
      if (filtered.length !== list.length) {
        await StorageUtil.setAccountList(blockchain, filtered);
      }
    } catch (error) {
      logger.error('Failed to remove mobile accounts:', error);
    }
    if (activeWasMobile) {
      await this.setActiveAccount(undefined);
    } else {
      await this.fetchAccounts();
    }
  }

  pollForReceipt(txHash: string, onReceipt?: () => void): Promise<void> {
    return runAsPromise(() => {
      if (!txHash || !this.qrlInstance) return;
      const provider = this.qrlInstance;
      const blockchain = this.qrlConnection.blockchain;
      const from = this.transactionStatus.details?.from ?? this.activeAccount.accountAddress;
      const attemptId = this._sendAttemptId;
      let attempts = 0;
      const { transactionPollingInterval, transactionPollingTimeout } = SEND_TX_POLLING_CONFIG;
      const maxAttempts = transactionPollingTimeout / transactionPollingInterval;
      let polling = false;
      this.cancelReceiptPoller();
      const stillCurrent = () => attemptId === this._sendAttemptId
        && provider === this.qrlInstance && blockchain === this.qrlConnection.blockchain
        && this.transactionStatus.state === 'pending' && this.transactionStatus.txHash === txHash;
      const interval = setInterval(() => {
        void (async () => {
          if (!stillCurrent()) { clearInterval(interval); return; }
          if (polling) return;
          polling = true;
          attempts += 1;
          let wireReceipt: unknown;
          try {
            wireReceipt = await provider.getTransactionReceipt(txHash);
          } catch {
            // Nodes can report an unmined transaction through an RPC error.
          } finally {
            polling = false;
          }
          if (!stillCurrent()) return;
          const receipt = readSendReceipt(wireReceipt);
          if (receipt && historyHash(receipt.transactionHash) === txHash.toLowerCase()) {
            transactionHistoryStore.settle(blockchain, from, txHash, wireReceipt);
            this.cancelReceiptPoller();
            const succeeded = receiptExecutionStatus(receipt.status) === true;
            runInAction(() => {
              this.transactionStatus = {
                ...this.transactionStatus, state: succeeded ? 'confirmed' : 'failed',
                txHash, receipt,
                error: succeeded ? null : revertedTransactionMessage(wireReceipt),
              };
            });
            void this.fetchAccounts();
            onReceipt?.();
          } else if (attempts >= maxAttempts) {
            this.cancelReceiptPoller();
            runInAction(() => {
              this.transactionStatus = {
                ...this.transactionStatus, state: 'timeout',
                error: 'Still waiting for confirmation after 5 minutes. Check History or the explorer before sending again.',
              };
            });
          }
        })();
      }, transactionPollingInterval);
      this._receiptPollerIntervalId = interval;
    });
  }

  // Native and QRC20 sends share the remote approval and broadcast lifecycle.
  async sendTransactionViaProvider(
    to: string,
    valueEther: string,
    feeLevel: FeeLevel = 'medium',
    tokenCall?: { data: string; recipient: string; amount: string; asset: unknown; onReceipt?: () => void },
  ): Promise<boolean> {
    const source = this.activeAccountSource;
    const from = this.activeAccount.accountAddress;
    const blockchain = this.qrlConnection.blockchain;
    const rpcProvider = this.qrlInstance;
    const attempt = this.beginSend({
      from, to: tokenCall?.recipient ?? to, amount: tokenCall?.amount ?? valueEther,
      asset: tokenCall?.asset ?? 'Quanta', signer: source,
    });
    const generation = walletMutations.captureGeneration();
    try {
      if (source !== 'extension' && source !== 'mobile') throw new Error(V3_UNSUPPORTED_SIGNER_MESSAGE);
      if (!from) throw new Error('No active account selected.');
      const provider = source === 'extension' ? await this.ensureExtensionProvider(from) : this.remoteProvider;
      if (!provider) throw new Error(source === 'mobile' ? 'Mobile app wallet not connected.' : 'Extension not connected.');
      if (IS_V3_PROFILE) await this.assertNetworkReady();
      const valueHex = `0x${parseUnits(valueEther, 18).toString(16)}`;
      const transaction = {
        from, to,
        ...(tokenCall ? { data: tokenCall.data } : { value: valueHex }),
        ...(IS_V3_PROFILE ? { chainId: this.signingChainId() } : {}),
      };
      let params: object[] = [transaction];
      if (source === 'extension') {
        if (!rpcProvider) throw new Error('Wallet not connected. Please try again.');
        const { maxFeePerGas, maxPriorityFeePerGas } = await quoteFees(rpcProvider, feeLevel);
        const pricedTransaction = {
          ...transaction, type: '0x2',
          maxFeePerGas: `0x${maxFeePerGas.toString(16)}`,
          maxPriorityFeePerGas: `0x${maxPriorityFeePerGas.toString(16)}`,
        };
        const gas = await rpcProvider.estimateGas(pricedTransaction);
        params = [{ ...pricedTransaction, gas: `0x${gas.toString(16)}` }];
      }
      if (IS_V3_PROFILE) await this.assertNetworkReady();
      if (source === 'extension' && !await extensionAuthorizesAccount(provider, from)) {
        throw new Error('Extension not connected.');
      }
      if (!walletMutations.isCurrent(generation) || !this.isSendCurrent(attempt)
        || from !== this.activeAccount.accountAddress || source !== this.activeAccountSource
        || blockchain !== this.qrlConnection.blockchain || rpcProvider !== this.qrlInstance
        || provider !== this.remoteProvider) {
        throw new Error('Wallet changed while preparing the transaction');
      }
      this.awaitSendApproval(attempt);
      const hash = await provider.request({ method: 'qrl_sendTransaction', params });
      this.recordSendBroadcast(attempt, hash, { onReceipt: tokenCall?.onReceipt });
      return true;
    } catch (error) {
      this.failSend(attempt, error);
      return false;
    }
  }
  async assertNetworkReady(provider = this.qrlInstance): Promise<void> {
    if (!IS_V3_PROFILE) return;
    assertSupportedAccountSource(this.activeAccountSource);
    const current = this.qrlInstance;
    const account = this.activeAccount.accountAddress;
    const source = this.activeAccountSource;
    if (source === 'extension' && this.extensionProvider === null) await this.ensureExtensionProvider(account);
    if (source === 'extension') assertQualifiedV3Provider(this.extensionProvider);
    if (source === 'mobile') assertQualifiedV3MobileProvider(this.mobileProvider);
    const blockchain = this.qrlConnection.blockchain;
    const network = this.activeNetwork;
    if (!provider || !current || !network || typeof blockchain !== 'string' || !V3_NETWORK_IDS.includes(blockchain)
      || !this.qrlConnection.isConnected) {
      throw new Error('Network identity has not been verified');
    }
    try {
      if (source === 'mobile') {
        const mobile = this.mobileProvider;
        if (!mobile) throw new Error('Mobile app wallet is disconnected');
        await qualifyV3MobileProvider(mobile, network);
        if (mobile !== this.mobileProvider) throw new Error('Mobile app wallet changed during identity verification');
      }
      if (source === 'extension') {
        assertQualifiedV3Provider(this.extensionProvider);
        const extension = this.extensionProvider;
        if (!extension) throw new Error('Extension is disconnected');
        await qualifyV3Provider(extension, network);
        if (extension !== this.extensionProvider) throw new Error('Extension changed during identity verification');
      }
      await verifyNetworkIdentity({ request: (args) => provider.requestManager.send(args) }, network);
      if (current !== this.qrlInstance || !Object.is(this.qrlConnection.blockchain, blockchain)) throw new Error('Network changed during identity verification');
      if (account !== this.activeAccount.accountAddress || source !== this.activeAccountSource) throw new Error('Account changed during identity verification');
      assertSupportedAccountSource(this.activeAccountSource);
    } catch (error) {
      runInAction(() => { this.qrlConnection = { ...this.qrlConnection, isConnected: false }; });
      throw error;
    }
  }
}

export default QrlStore;
