import type { BlockchainSelection } from "@/utils/storage/storage";
import { blockchainKey } from "@/utils/storage/storage";
import { tokenListValue } from "@/constants/tokens";
import { arrayValue, iterableValue, propertyValue, stringValue } from "@/utils/guards";
import { QRL_PROVIDER, TOKEN_FACTORY_ADDRESS } from "@/config";
import { IS_V3_PROFILE, profileStorageKey } from '@/config/runtimeProfile';
import { deriveHexSeedAsync } from "@/utils/crypto";
import { isDesktop, desktopSigner } from "@/desktop/bridge";
import { StorageUtil } from "@/utils/storage";
import { migrateLegacyTokenLists } from "@/utils/storage/chainScopedMigration";
import { log } from "@/utils";
import { logger } from "@/utils/log";
import { encodeTokenTransfer } from "@/utils/web3/tokenTransfer";
import { SEND_TX_POLLING_CONFIG } from "@/utils/web3/txPolling";
import { isRecord, toBigInt, toNumber, toTemplateString } from "@/utils/guards";
import { runAsPromise } from "@/utils/runAsPromise";
import type { TransactionReceipt } from "@theqrl/web3";
import { getQrlWeb3 } from "@/utils/web3";
import { action, computed, makeAutoObservable, observable, runInAction } from "mobx";
import { customERC20FactoryABI } from "@/abi/CustomERC20FactoryABI";
import { fetchTokenInfo, fetchBalance, discoverTokens, mergeTokenLists } from "@/utils/web3";
import type { TokenInterface} from "@/constants";
import { KNOWN_TOKEN_LIST } from "@/constants";
import { customERC20ABI as CustomERC20ABI } from "@/abi/CustomERC20ABI";
import {
  assertSignedFeeWithinApproved,
  FEE_NOT_SHOWN,
  type ApprovedFeeInput,
} from "@/utils/web3/feePolicy";
const formatUnits = (value: unknown, decimals: unknown): string => {
  let v = toBigInt(value);
  const isNegative = v < 0n;
  if (isNegative) v = -v;
  const divisor = BigInt(10) ** toBigInt(decimals);
  const intPart = v / divisor;
  const fracPart = v % divisor;
  const prefix = isNegative ? '-' : '';
  if (fracPart === 0n) return `${prefix}${intPart}`;
  return `${prefix}${intPart}.${fracPart.toString().padStart(toNumber(decimals), '0').replace(/0+$/, '')}`;
};
import { getOptimalTokenBalance } from "@/utils/formatting";
import type QrlStore from "./qrlStore";
import type { FeeLevel } from "./qrlStore";
import { quoteFees } from "./qrlStore";
import { walletMutations } from "@/utils/nativeWalletMutation";
import { captureSigningContext } from "@/utils/signing/signingContext";
import {
  normalizeQrlVm64Topic,
  qrlAddressFromIndexedTopic,
} from "@/utils/web3/address";
import { normalizeChainHash } from "@/utils/web3/chainHash";
import {
  findQrlVm64Log,
  requestQrlVm64Logs,
} from "@/utils/web3/vm64Logs";

declare const __QRL_DIAGNOSTICS__: boolean | undefined;

type CreatingTokenType = {
  name: string;
  creating: boolean;
  error?: string;
  /** Broadcast hash and its explorer link; kept when the creation fails. */
  txHash?: string;
  txUrl?: string;
};

type CreatedTokenType = {
  name: string;
  symbol: string;
  decimals: number;
  address: string;
  tx: string;
  blockNumber: number;
  gasUsed: number;
  effectiveGasPrice: number;
  blockHash: string;
};

class TokenStore {
  creatingToken: CreatingTokenType = { name: "", creating: false };
  createdToken: CreatedTokenType = {
    name: "",
    symbol: "",
    decimals: 0,
    address: "",
    tx: "",
    blockNumber: 0,
    gasUsed: 0,
    effectiveGasPrice: 0,
    blockHash: "",
  };
  tokenList: TokenInterface[] = [];
  hiddenTokens: unknown = [];
  // Phase 3b opt-in: the explorer's view of what this address holds.
  // Populated by discoverTokensForReview(); never auto-merged into
  // tokenList. The UI surfaces these as picker rows ("Explorer
  // recognized N tokens, add?") so spam-airdropped tokens can't sneak
  // onto the dashboard without an explicit user pick.
  discoveredTokens: TokenInterface[] = [];
  // Drives the slot-machine cascade on the Amount column while
  // refreshTokenBalances is running. Kept on for ~1.2s after the
  // fetch resolves so the digits settle visibly.
  isRefreshingBalances = false;
  _balanceRequestId = 0;
  _creationRequestId = 0;
  // Scope the current tokenList was loaded for, or null while the next one is
  // being prepared. activeAccount flips before handleActiveAccountChanged swaps
  // the list, so a balance refresh compares both (as nftStore does): a list may
  // only be saved under the account and network it belongs to.
  private tokenListScope: { blockchain: BlockchainSelection; account: string } | null = null;

  constructor(private qrlStore: QrlStore) {
    makeAutoObservable<this, "tokenListScope">(this, {
      tokenListScope: false,
      creatingToken: observable.struct,
      createdToken: observable.struct,
      tokenList: observable.struct,
      hiddenTokens: observable,
      discoveredTokens: observable.struct,
      isRefreshingBalances: observable,
      _balanceRequestId: false,
      _creationRequestId: false,
      visibleTokenList: computed,
      pendingDiscoveredTokens: computed,
      setCreatingToken: action.bound,
      setCreatingTokenHash: action.bound,
      setCreatedToken: action.bound,
      addToken: action.bound,
      removeToken: action.bound,
      updateToken: action.bound,
      setTokenList: action.bound,
      sendToken: action.bound,
      createToken: action.bound,
      refreshTokenBalances: action.bound,
      setRefreshingBalances: action.bound,
      discoverAndAddTokens: action.bound,
      discoverTokensForReview: action.bound,
      addDiscoveredTokens: action.bound,
      clearDiscoveredTokens: action.bound,
      loadHiddenTokens: action.bound,
      hideToken: action.bound,
      unhideToken: action.bound,
      initialize: action.bound,
      handleActiveAccountChanged: action.bound,
    });

    log("TokenStore initialized");
  }

  get visibleTokenList(): TokenInterface[] {
    return this.tokenList.filter(
      (token) =>
        !arrayValue(this.hiddenTokens).some(
          (hidden) => stringValue(hidden).toLowerCase() === token.address.toLowerCase(),
        ),
    );
  }

  // Discovered tokens minus the ones the user has already added.
  // The "Add token" picker renders this filtered list so previously-added
  // entries don't reappear as suggestions, but hidden ones do: a hidden
  // token should be re-discoverable so the user can pick it again to
  // unhide. Lowercased comparison because the explorer normalises to
  // Q-prefix lowercase and a user's manual entries might be mixed case.
  get pendingDiscoveredTokens(): TokenInterface[] {
    const visible = new Set(
      this.visibleTokenList.map((t) => t.address.toLowerCase()),
    );
    return this.discoveredTokens.filter(
      (t) => !visible.has(t.address.toLowerCase()),
    );
  }

  // Token storage is now keyed by `${toTemplateString(blockchain)}_${account}` (see
  // StorageUtil), mirroring the NFT list. Reads from the wrong scope are
  // impossible, but we still need the scope to write. Pulls live values
  // from qrlStore at the call site.
  private get scope(): { blockchain: BlockchainSelection; account: string } {
    return {
      blockchain: this.qrlStore.qrlConnection.blockchain,
      account: this.qrlStore.activeAccount.accountAddress,
    };
  }

  // Called by Store after QrlStore.initializeBlockchain finishes (via the
  // qrlStore.onBlockchainReady hook). Restores the persisted token list and
  // hidden-token list, then seeds known tokens.
  async initialize() {
    await this.migrateLegacyAutoAddedTokens();
    await this.migrateGlobalTokenListToAccount();
    const { blockchain, account } = this.scope;
    if (!(await this.migrateUntaggedLists(blockchain, account))) return;
    const persistedList = await StorageUtil.getTokenList(blockchain, account);
    
    // Seed KNOWN_TOKEN_LIST into the persisted list if not already present.
    // Use a local copy to avoid multiple re-renders and potential races
    // during the loop.
    const initialList = tokenListValue([...iterableValue(persistedList)]);
    const seen = new Set(initialList.map((t) => t.address.toLowerCase()));
    for (const token of KNOWN_TOKEN_LIST) {
      if (!seen.has(token.address.toLowerCase())) {
        initialList.push(token);
        seen.add(token.address.toLowerCase());
      }
    }

    runInAction(() => {
      this.tokenList = initialList;
      this.tokenListScope = { blockchain, account };
    });

    // Also persist the merged list so KNOWN_TOKEN_LIST entries land in storage
    await StorageUtil.updateTokenList(blockchain, account, initialList);
    await this.loadHiddenTokens();

    // Home asks for balances the moment the account is known, which on a start
    // is before this list has loaded, so that request finds nothing to do.
    void this.refreshTokenBalances();
  }

  /** True when tokenList was loaded for the account and network in use now. */
  private tokenListSettled(): boolean {
    const { blockchain, account } = this.scope;
    return (
      this.tokenListScope !== null &&
      this.tokenListScope.blockchain === blockchain &&
      this.tokenListScope.account.toLowerCase() === account.toLowerCase()
    );
  }

  // Moves lists saved before they carried a chain tag into the current
  // chain's keys, keeping only entries the current chain still confirms.
  // Pending while the old key exists; an RPC failure defers it to the next
  // load and never throws.
  // Returns false when the active scope changed during the wait, so the
  // caller stops and leaves the load to the newer account change.
  private async migrateUntaggedLists(
    blockchain: BlockchainSelection,
    account: string,
  ): Promise<boolean> {
    if (!blockchain || !account) return true;
    if (
      !StorageUtil.hasLegacyScopedList("token", blockchain, account) &&
      !StorageUtil.hasLegacyScopedList("hiddenToken", blockchain, account)
    )
      return true;
    // The check takes seconds. The previous list must not show, or be saved,
    // under this account in the meantime, so show what this account already
    // has. A null scope holds balance refreshes back until the load is done.
    const saved = tokenListValue(await StorageUtil.getTokenList(blockchain, account));
    runInAction(() => {
      this.tokenList = saved;
      this.tokenListScope = null;
    });
    const rpcUrl = QRL_PROVIDER[blockchainKey(blockchain)].url;
    await migrateLegacyTokenLists(blockchain, account, rpcUrl);
    const now = this.scope;
    return (
      now.blockchain === blockchain &&
      now.account.toLowerCase() === account.toLowerCase()
    );
  }

  // One-shot migration: pre-gate (before PR #142), the wallet auto-merged
  // every token the explorer attributed to the active account into
  // tokenList, and persisted that to localStorage. After the gate, those
  // legacy entries can't be distinguished from user-curated picks, so we
  // wipe the legacy global TOKEN_LIST once on first load post-migration.
  // The discovery picker (PR #143) repopulates legitimate holdings on the
  // user's explicit say-so.
  private migrateLegacyAutoAddedTokens(): Promise<void> {
    return runAsPromise(() => {
      const FLAG = profileStorageKey("TOKEN_LIST_GATE_MIGRATED_V1");
      if (localStorage.getItem(FLAG)) return;
      StorageUtil.clearLegacyGlobalTokenData();
      localStorage.setItem(FLAG, "1");
      log("Migration: wiped pre-gate tokenList; flag set");
    });
  }

  // One-shot migration: the token list used to live under a single global
  // key shared across every account/chain. It is now scoped per
  // `${toTemplateString(blockchain)}_${account}` like the NFT list. Move whatever the user
  // currently has under the global key into the active account's scope,
  // then drop the global key. Deferred (flag not set) until an account is
  // active so we never discard the legacy list before we can re-home it.
  private async migrateGlobalTokenListToAccount() {
    const FLAG = profileStorageKey("TOKEN_LIST_PER_ACCOUNT_MIGRATED_V1");
    if (localStorage.getItem(FLAG)) return;
    const { blockchain, account } = this.scope;
    if (!blockchain || !account) return;

    const legacyTokens = StorageUtil.getLegacyGlobalTokenList();
    if (Number(propertyValue(legacyTokens, "length")) > 0 && StorageUtil.hasChainTag(blockchain)) {
      // A tagged network cannot tell which chain the global list came from.
      // Park it in the account's untagged legacy key: the chain check that
      // runs next keeps only what the current chain still confirms.
      StorageUtil.mergeIntoLegacyTokenList(blockchain, account, tokenListValue(legacyTokens));
    } else if (Number(propertyValue(legacyTokens, "length")) > 0) {
      const existing = await StorageUtil.getTokenList(blockchain, account);
      const seen = new Set(tokenListValue(existing).map((t) => t.address.toLowerCase()));
      const merged = [
        ...tokenListValue(existing),
        ...tokenListValue(legacyTokens).filter((t) => !seen.has(t.address.toLowerCase())),
      ];
      await StorageUtil.updateTokenList(blockchain, account, merged);
    }

    const legacyHidden = StorageUtil.getLegacyGlobalHiddenTokens();
    for (const addr of iterableValue(legacyHidden)) {
      await StorageUtil.hideToken(blockchain, account, stringValue(addr));
    }

    StorageUtil.clearLegacyGlobalTokenData();
    localStorage.setItem(FLAG, "1");
    log(
      `Migration: moved ${toTemplateString(propertyValue(legacyTokens, "length"))} global tokens to ${toTemplateString(blockchain)}_${account}; flag set`,
    );
  }

  // Called by Store after QrlStore.setActiveAccount finishes (via the
  // qrlStore.onActiveAccountChanged hook).
  //
  // Anti-spam gate: this method intentionally does NOT call the explorer
  // to discover and auto-merge tokens. A silent merge would let any
  // airdropped token (or compromised explorer response) land on the
  // user's dashboard the moment they switched accounts, and renders the
  // attacker-supplied name/symbol verbatim. Discovery is now strictly
  // opt-in via discoverTokensForReview + the picker UI; KNOWN_TOKEN_LIST
  // stays as the curated allowlist bypass.
  async handleActiveAccountChanged(newActiveAccount?: string) {
    if (!newActiveAccount) {
      log("Active account cleared, skipping token refresh.");
      return;
    }

    log(`Switching token list to account: ${newActiveAccount}`);
    // Token storage is per-account-scoped, so an account switch just
    // means reloading from the new scope's key. No cross-account
    // clearing needed: the old account's list stays under its own key
    // for when the user switches back.
    const blockchain = this.qrlStore.qrlConnection.blockchain;
    if (!(await this.migrateUntaggedLists(blockchain, newActiveAccount))) return;
    const persisted = await StorageUtil.getTokenList(blockchain, newActiveAccount);
    const hidden = await StorageUtil.getHiddenTokens(blockchain, newActiveAccount);

    // Sync KNOWN_TOKEN_LIST into the persisted list for the new account.
    const initialList = tokenListValue([...iterableValue(persisted)]);
    const seen = new Set(initialList.map((t) => t.address.toLowerCase()));
    for (const token of KNOWN_TOKEN_LIST) {
      if (!seen.has(token.address.toLowerCase())) {
        initialList.push(token);
        seen.add(token.address.toLowerCase());
      }
    }

    runInAction(() => {
      this.tokenList = initialList;
      this.tokenListScope = { blockchain, account: newActiveAccount };
      this.hiddenTokens = hidden;
      // Discovered list is per-address; drop it so a picker opened
      // after the switch can't leak the prior account's results.
      this.discoveredTokens = [];
    });

    // Persist the merged list for the new account scope
    await StorageUtil.updateTokenList(blockchain, newActiveAccount, initialList);

    // Refresh balances on whatever is in the list now (persisted picks +
    // KNOWN_TOKEN_LIST entries). No explorer call.
    void this.refreshTokenBalances();
  }

  setCreatingToken(name: string, creating: boolean, error?: string): Promise<void> {
    return runAsPromise(() => {
      // A failure after broadcast keeps the explorer link: a timed-out
      // creation may still be mined.
      const { txHash, txUrl } = this.creatingToken;
      this.creatingToken =
        error && txHash && txUrl
          ? { name, creating, error, txHash, txUrl }
          : { name, creating, error };
    });
  }

  /** Records the broadcast hash so the status screen can link to the explorer. */
  setCreatingTokenHash(request: number, txHash: string, explorer: string): void {
    if (request !== this._creationRequestId || !this.creatingToken.creating) return;
    if (normalizeChainHash(txHash) === null) return;
    this.creatingToken = explorer
      ? { ...this.creatingToken, txHash, txUrl: `${explorer}/tx/${txHash}` }
      : { ...this.creatingToken, txHash };
  }

  async setCreatedToken(
    name: string,
    symbol: string,
    decimals: number,
    address: string,
    tx: string,
    blockNumber: number,
    gasUsed: number,
    effectiveGasPrice: number,
    blockHash: string,
  ) {
    await StorageUtil.setCreatedToken(
      name,
      symbol,
      decimals,
      address,
      tx,
      blockNumber,
      gasUsed,
      effectiveGasPrice,
      blockHash,
    );
    this.createdToken = {
      name,
      symbol,
      decimals,
      address,
      tx,
      blockNumber,
      gasUsed,
      effectiveGasPrice,
      blockHash,
    };
  }

  async addToken(token: TokenInterface) {
    const existingToken = this.tokenList.find(
      (t) => t.address.toLowerCase() === token.address.toLowerCase(),
    );

    if (!existingToken) {
      await this.setTokenList([...this.tokenList, token]);
      return token;
    }

    const isHidden = arrayValue(this.hiddenTokens).some(
      (addr) => stringValue(addr).toLowerCase() === token.address.toLowerCase(),
    );
    if (isHidden) {
      await this.unhideToken(token.address);
      return existingToken;
    }

    return null;
  }

  async removeToken(token: TokenInterface) {
    await this.setTokenList(
      this.tokenList.filter(
        (t) => t.address.toLowerCase() !== token.address.toLowerCase(),
      ),
    );
  }

  async updateToken(token: TokenInterface) {
    await this.setTokenList(
      this.tokenList.map((t) =>
        t.address.toLocaleLowerCase() === token.address.toLocaleLowerCase()
          ? token
          : t,
      ),
    );
  }

  async setTokenList(tokenList: TokenInterface[]) {
    const { blockchain, account } = this.scope;
    if (!blockchain || !account) return;

    // Update the observable immediately so concurrent calls see the new state.
    // Wrap in runInAction because we are in an async method.
    runInAction(() => {
      this.tokenList = tokenList;
    });

    // Persist to storage.
    await StorageUtil.updateTokenList(blockchain, account, tokenList);
  }

  async sendToken(
    token: TokenInterface,
    amount: string,
    mnemonicPhrases: string,
    toAddress: string,
    feeLevel: FeeLevel = "medium",
    /**
     * What the user was shown: the quote and the gas limit behind the figure
     * on screen. Signing holds to that total. The token send screen shows no
     * network fee yet, so it passes FEE_NOT_SHOWN and says so out loud.
     */
    approvedFee: ApprovedFeeInput,
  ) {
    const from = this.qrlStore.activeAccount.accountAddress;
    const source = this.qrlStore.activeAccountSource;
    const provider = this.qrlStore.qrlInstance;
    const blockchain = this.qrlStore.qrlConnection.blockchain;
    const attempt = this.qrlStore.beginSend({
      from, to: toAddress, amount: formatUnits(amount, token.decimals),
      asset: token.symbol || 'Token', signer: isDesktop ? 'desktop' : source,
    });
    const refreshBalances = () => { void this.refreshTokenBalances(); };
    const signingGeneration = walletMutations.captureGeneration();
    const assertSigningCurrent = (): void => {
      if (!walletMutations.isCurrent(signingGeneration)
        || !this.qrlStore.isSendCurrent(attempt)
        || from !== this.qrlStore.activeAccount.accountAddress
        || source !== this.qrlStore.activeAccountSource
        || provider !== this.qrlStore.qrlInstance
        || blockchain !== this.qrlStore.qrlConnection.blockchain) {
        throw new Error('Wallet changed while preparing the token transfer');
      }
    };
    try {
      if (IS_V3_PROFILE) await this.qrlStore.assertNetworkReady();
      assertSigningCurrent();
      const selectedBlockChain = await StorageUtil.getBlockChain();
      const { url } = QRL_PROVIDER[blockchainKey(selectedBlockChain)];
      const { default: Web3 } = await getQrlWeb3();
      const web3 = new Web3(new Web3.providers.HttpProvider(url));
      const contract = new web3.qrl.Contract(CustomERC20ABI, token.address);
      const data = encodeTokenTransfer(contract.methods, toAddress, amount);
      assertSigningCurrent();

      if (isDesktop) {
        await this.qrlStore.assertLocalSeedAccount(from);
        assertSigningCurrent();
        this.qrlStore.awaitSendApproval(attempt);
        const result: unknown = await desktopSigner.signAndSendTransaction({
          from, to: token.address, value: '0', data, feeLevel,
        });
        if (!isRecord(result)) throw new Error('The desktop signer returned an invalid response.');
        this.qrlStore.recordSendBroadcast(attempt, result['transactionHash'], { onReceipt: refreshBalances });
        refreshBalances();
        return true;
      }
      if (source === 'extension' || source === 'mobile') {
        const sent = await this.qrlStore.sendTransactionViaProvider(token.address, '0', feeLevel, {
          data, recipient: toAddress, amount: attempt.details.amount, asset: attempt.details.asset,
          onReceipt: refreshBalances,
        });
        if (sent) refreshBalances();
        return sent;
      }

      await this.qrlStore.assertLocalSeedAccount(from);
      assertSigningCurrent();
      const seed = await deriveHexSeedAsync(mnemonicPhrases);
      if (IS_V3_PROFILE) await this.qrlStore.assertNetworkReady(web3.qrl);
      assertSigningCurrent();
      const acc = web3.qrl.accounts.seedToAccount(seed);
      if (acc.address !== from) throw new Error('The signing seed does not match the active account');
      web3.qrl.wallet?.add(seed);
      Object.assign(web3.qrl, SEND_TX_POLLING_CONFIG);
      const signingQuote = await quoteFees(web3.qrl, feeLevel);
      const { maxFeePerGas, maxPriorityFeePerGas } = signingQuote;
      const estimateGas = await web3.qrl.estimateGas({ from, to: token.address, data });
      if (approvedFee !== FEE_NOT_SHOWN) {
        assertSignedFeeWithinApproved({ quote: signingQuote, gasLimit: toBigInt(estimateGas) }, approvedFee);
      }
      assertSigningCurrent();
      if (IS_V3_PROFILE) await this.qrlStore.assertNetworkReady(web3.qrl);
      assertSigningCurrent();
      const promiEvent = web3.qrl.sendTransaction({
        type: '0x2', gas: estimateGas, from, data, to: token.address,
        maxFeePerGas, maxPriorityFeePerGas,
        ...(IS_V3_PROFILE ? { chainId: this.qrlStore.signingChainId() } : {}),
      }, undefined, { checkRevertBeforeSending: true });
      this.qrlStore.observeSend(attempt, promiEvent, () => { void this.refreshTokenBalances(); });
      return true;
    } catch (error) {
      this.qrlStore.failSend(attempt, error);
      return false;
    }
  }

  async createToken(
    tokenName: string,
    tokenSymbol: string,
    initialSupply: string,
    decimals: number,
    maxSupply: string,
    receipt: string,
    maxWalletAmount: string,
    maxTxLimit: string,
    mnemonicPhrases: string,
  ) {
    // Captured before the first await: the account, source, network and
    // provider this creation started on.
    const walletChanged = "Wallet changed while preparing token creation";
    const signingContext = captureSigningContext(this.qrlStore, {
      message: walletChanged,
    });
    this.qrlStore.resetTransactionStatus();
    const creationRequest = ++this._creationRequestId;
    const signingGeneration = isDesktop
      ? null
      : walletMutations.captureGeneration();
    const assertSigningCurrent = (): void => {
      if (
        signingGeneration &&
        !walletMutations.isCurrent(signingGeneration)
      ) {
        throw new Error(walletChanged);
      }
      signingContext.assertUnchanged();
    };
    try {
      void this.setCreatingToken(tokenName, true);
      if (IS_V3_PROFILE) await this.qrlStore.assertNetworkReady();
      const selectedBlockChain = await StorageUtil.getBlockChain();
      signingContext.assertNetwork(selectedBlockChain);
      const { url, explorer, tokenFactory } = QRL_PROVIDER[blockchainKey(selectedBlockChain)];
      const { default: Web3, utils } = await getQrlWeb3();
      const web3 = new Web3(new Web3.providers.HttpProvider(url));

      // Each v3 network carries its own factory (empty when creation is off);
      // the legacy networks share the build-wide one.
      const contractAddress = tokenFactory ?? TOKEN_FACTORY_ADDRESS;

      if (!contractAddress) {
        throw new Error(
          "Factory contract address not configured. Please set VITE_CUSTOMERC20FACTORY_ADDRESS.",
        );
      }

      const factoryCode = await web3.qrl.getCode(contractAddress);
      if (!factoryCode || factoryCode === "0x" || factoryCode === "0x0") {
        throw new Error(
          `Factory contract not deployed at address: ${contractAddress}`,
        );
      }

      // From address: on desktop the active account; on web/native the seed
      // is derived to obtain the address. The createToken() calldata itself is
      // pure (no key) either way.
      let fromAddress: string;
      if (isDesktop) {
        fromAddress = this.qrlStore.activeAccount.accountAddress;
      } else {
        assertSigningCurrent();
        const seed = await deriveHexSeedAsync(mnemonicPhrases);
        assertSigningCurrent();
        const acc = web3.qrl.accounts.seedToAccount(seed);
        if (acc.address !== this.qrlStore.activeAccount.accountAddress) {
          throw new Error("The signing seed does not match the active account");
        }
        web3.qrl.wallet?.add(seed);
        web3.qrl.transactionConfirmationBlocks = 1;
        fromAddress = acc.address;
      }

      const confirmationHandler = () => {
        // Don't set creating to false here - confirmation can fire before tx is final.
        // Let receiptHandler and errorHandler manage the final state.
      };

      const receiptHandler = async (data: TransactionReceipt) => {
        // Topic 0 is the whole 64-byte Keccak-512 hash of the event signature.
        const tokenCreatedEventSignature = normalizeQrlVm64Topic(
          web3.qrl.abi.encodeEventSignature("TokenCreated(address,address)"),
        );
        if (!tokenCreatedEventSignature) {
          throw new Error("TokenCreated event signature is not a 64-byte hash");
        }

        const tokenCreatedLog = data.logs.find(
          (logEntry) =>
            normalizeQrlVm64Topic(logEntry.topics?.[0]) ===
              tokenCreatedEventSignature &&
            logEntry.address?.toLowerCase() === contractAddress.toLowerCase(),
        );
        let tokenAddressTopic: unknown = tokenCreatedLog?.topics?.[1];

        if (
          !tokenAddressTopic &&
          data.blockHash &&
          data.transactionHash
        ) {
          try {
            const blockHash = web3.utils.bytesToHex(data.blockHash);
            const txHash = web3.utils
              .bytesToHex(data.transactionHash)
              .toLowerCase();
            const logs = await requestQrlVm64Logs(web3, {
              blockHash,
              address: contractAddress,
              topic: tokenCreatedEventSignature,
            });
            const matchingLog = findQrlVm64Log(logs, {
              transactionHash: txHash,
              address: contractAddress,
              topic: tokenCreatedEventSignature,
            });
            if (matchingLog) {
              tokenAddressTopic = matchingLog.topics[1];
            }
          } catch (err) {
            logger.error("Failed to fetch logs via qrl_getLogs:", err);
          }
        }

        if (!tokenAddressTopic) {
          logger.error("Token address not found in transaction receipt or logs");
          void this.setCreatingToken(
            "",
            false,
            "Token address not found in transaction receipt",
          );
          return;
        }
        const erc20TokenAddress = qrlAddressFromIndexedTopic(tokenAddressTopic);
        if (!erc20TokenAddress) {
          void this.setCreatingToken(
            "",
            false,
            "Token receipt contains an invalid QIP-55 address topic",
          );
          return;
        }
        const tx = data.transactionHash;
        const blockNumber = Number(data.blockNumber);
        const gasUsed = Number(data.gasUsed);
        const effectiveGasPrice = Number(data.effectiveGasPrice);
        const blockHash = data.blockHash;
        const { name, symbol, decimals: tokenDecimals } = await fetchTokenInfo(
          erc20TokenAddress,
          url,
        );
        void this.setCreatedToken(
          name,
          symbol,
          parseInt(tokenDecimals.toString()),
          erc20TokenAddress,
          utils.bytesToHex(tx),
          blockNumber,
          gasUsed,
          effectiveGasPrice,
          utils.bytesToHex(blockHash),
        );
        void this.setCreatingToken("", false);
      };

      const errorHandler = (error: Error) => {
        logger.error("Token creation error:", error);
        void this.setCreatingToken("", false, error.message || "Transaction failed");
      };

      const transactionHashHandler = (hash: unknown) => {
        if (typeof hash === "string") this.setCreatingTokenHash(creationRequest, hash, explorer);
        else if (hash instanceof Uint8Array) {
          this.setCreatingTokenHash(creationRequest, utils.bytesToHex(hash), explorer);
        }
      };

      const customERC20Factorycontract = new web3.qrl.Contract(
        customERC20FactoryABI,
        contractAddress,
      );

      const contractCreateToken =
        customERC20Factorycontract.methods.createToken(
          tokenName,
          tokenSymbol,
          initialSupply,
          decimals,
          maxSupply,
          receipt,
          maxWalletAmount,
          maxTxLimit,
        );

      const data = contractCreateToken.encodeABI();

      // Desktop: build/sign/broadcast through the signer, then poll for the
      // receipt and run the same receiptHandler to extract the token address.
      if (isDesktop) {
        await this.qrlStore.assertLocalSeedAccount(fromAddress);
        assertSigningCurrent();
        const { transactionHash } = await desktopSigner.signAndSendTransaction({
          from: fromAddress,
          to: contractAddress,
          value: "0",
          data,
        });
        log(`Desktop token creation broadcast with hash: ${transactionHash}`);
        this.setCreatingTokenHash(creationRequest, transactionHash, explorer);
        // Poll for the receipt (the signer/main already broadcast it).
        const maxAttempts = 60;
        const pollInterval = 5000;
        let receiptFound = false;
        for (let attempt = 0; attempt < maxAttempts && !receiptFound; attempt++) {
          const rcpt = await web3.qrl.getTransactionReceipt(transactionHash).catch(() => null);
          if (rcpt) {
            receiptFound = true;
            await receiptHandler(rcpt);
          } else {
            await new Promise((resolve) => setTimeout(resolve, pollInterval));
          }
        }
        if (!receiptFound) {
          errorHandler(new Error("Token creation confirmation timed out."));
        }
        return;
      }

      const estimatedGas = await contractCreateToken.estimateGas({
        from: fromAddress,
      });
      const gas = (estimatedGas * 12n) / 10n;

      // No fee fields: web3 fills the EIP-1559 pair from the latest block,
      // with its default 2.5 gwei tip and a cap of 2 * baseFee + tip. Token
      // creation has always signed exactly that. This object used to carry a
      // legacy gasPrice, which @theqrl/web3 1.0.3 dropped without a word and
      // 2.0.0 refuses with InvalidPropertiesForTransactionTypeError.
      const txObj = {
        type: "0x2",
        gas,
        from: fromAddress,
        data,
        to: contractAddress,
      };

      assertSigningCurrent();
      if (IS_V3_PROFILE) await this.qrlStore.assertNetworkReady(web3.qrl);
      assertSigningCurrent();
      await web3.qrl
        .sendTransaction({ ...txObj,
          ...(IS_V3_PROFILE ? { chainId: this.qrlStore.signingChainId() } : {}),
        }, undefined, {
          checkRevertBeforeSending: true,
        })
        .on("transactionHash", transactionHashHandler)
        .on("confirmation", confirmationHandler)
        .on("receipt", receiptHandler)
        .on("error", errorHandler);
    } catch (error) {
      logger.error("Failed to create token:", error);
      const errorMessage =
        error instanceof Error ? error.message : "Token creation failed";
      void this.setCreatingToken("", false, errorMessage);
      throw error;
    }
  }

  // The slot-cascade animation flag (isRefreshingBalances) is set by
  // callers, not here. Background invocations (account-switch auto-
  // refresh, etc.) refresh silently; only the user-pressed Refresh
  // button toggles the flag, so the digits don't spin on page load.
  async refreshTokenBalances() {
    try {
      const requestId = ++this._balanceRequestId;
      const startBlockchain = this.qrlStore.qrlConnection.blockchain;
      const provider = this.qrlStore.qrlInstance;
      const startAccount = this.qrlStore.activeAccount.accountAddress;
      if (!startAccount) return;
      // Still the previous account's list: the switch refreshes when it is done.
      if (!this.tokenListSettled()) return;

      // Freeze the list at entry and iterate the snapshot, not the
      // observable. If the user switches accounts mid-fetch, the
      // observable list will be wiped under us; the snapshot still
      // reflects what we set out to refresh.
      const startList = this.tokenList;
      const snapshot = [...startList];
      const providers: Readonly<Record<string, { url: string }>> = QRL_PROVIDER;
      const providerConfig = providers[toTemplateString(startBlockchain)];
      if (providerConfig === undefined) {
        throw new TypeError("Cannot read properties of undefined (reading 'url')");
      }
      const rpcUrl = providerConfig.url;

      const updatedTokenList = await Promise.all(
        snapshot.map(async (token) => {
          try {
            const balance = await fetchBalance(token.address, startAccount, rpcUrl);
            const balanceStr = formatUnits(balance, token.decimals);
            return {
              ...token,
              amount: getOptimalTokenBalance(balanceStr, token.symbol, false),
            };
          } catch (err) {
            // Production removes diagnostics and their argument evaluation.
            if (typeof __QRL_DIAGNOSTICS__ === "undefined" || __QRL_DIAGNOSTICS__) {
              logger.error(`Error fetching balance for token ${toTemplateString(token.symbol)}:`, err);
            }
            return { ...token, amount: "Error" };
          }
        })
      );

      // Stale-write guard: if the active account changed under us,
      // abandon the result. setTokenList writes to the current scope, so
      // a stale write would land balances computed for the old account
      // under the new account's key.
      if (requestId !== this._balanceRequestId
        || this.qrlStore.activeAccount.accountAddress !== startAccount
        || this.qrlStore.qrlConnection.blockchain !== startBlockchain
        || this.qrlStore.qrlInstance !== provider
        || this.tokenList !== startList
        || !this.tokenListSettled()) {
        log(
          "refreshTokenBalances: active account changed mid-refresh, abandoning stale results",
        );
        return;
      }

      await this.setTokenList(updatedTokenList);
    } catch (error) {
      logger.error("Error refreshing token balances:", error);
    }
  }

  // UI-owned setter for the slot-cascade animation flag. TokenForm
  // turns it on when the user clicks Refresh, off after the animation
  // tail. The fetch itself doesn't manage this flag; see
  // refreshTokenBalances comment.
  setRefreshingBalances(value: boolean) {
    this.isRefreshingBalances = value;
  }

  // Legacy auto-merge flow. Still wired into the Tokens-page refresh
  // button which intentionally rebuilds the list from chain state. New
  // UI flows should prefer discoverTokensForReview + addDiscoveredTokens
  // for an opt-in picker. The discovery URL now scopes to
  // standard=ERC-20, so this no longer auto-merges NFT rows, but it
  // still doesn't gate against spam-airdrop tokens.
  async discoverAndAddTokens(address: string) {
    try {
      const blockchain = this.qrlStore.qrlConnection.blockchain;
      if (!blockchain) {
        log("Cannot discover tokens: no blockchain selected");
        return;
      }

      log(`Starting token discovery for ${address}`);
      const discoveredTokens = await discoverTokens(address, blockchain);

      if (discoveredTokens.length === 0) {
        log("No new tokens discovered");
        return;
      }

      const mergedTokens = mergeTokenLists(this.tokenList, discoveredTokens);

      if (mergedTokens.length > this.tokenList.length) {
        const newCount = mergedTokens.length - this.tokenList.length;
        log(`Adding ${newCount} newly discovered tokens`);
        await this.setTokenList(mergedTokens);
      }
    } catch (error) {
      logger.error("Error discovering tokens:", error);
      log(`Token discovery failed: ${toTemplateString(error)}`);
    }
  }

  // Phase 3b opt-in discovery: populate `discoveredTokens` with whatever
  // the explorer can see on this address, without auto-merging. The UI
  // reads pendingDiscoveredTokens to render an "Add token" picker; the
  // user then calls addDiscoveredTokens(picks) with the ones they want.
  // Returns the discovered list so callers can render counts inline.
  async discoverTokensForReview(address: string): Promise<TokenInterface[]> {
    const blockchain = this.qrlStore.qrlConnection.blockchain;
    if (!blockchain) {
      log("Cannot discover tokens: no blockchain selected");
      return [];
    }
    // Synchronously reset before the await so any picker that observes
    // pendingDiscoveredTokens while the fetch is in flight sees an
    // empty list, not a stale one from a prior account or connection.
    runInAction(() => {
      this.discoveredTokens = [];
    });
    try {
      const discovered = await discoverTokens(address, blockchain);
      runInAction(() => {
        this.discoveredTokens = discovered;
      });
      log(
        `Token discovery for review: ${discovered.length} fungibles on ${address}`,
      );
      return discovered;
    } catch (error) {
      logger.error("discoverTokensForReview:", error);
      log(`discoverTokensForReview failed: ${toTemplateString(error)}`);
      runInAction(() => {
        this.discoveredTokens = [];
      });
      return [];
    }
  }

  // Explicit opt-in: merge the user-selected subset of discoveredTokens
  // into the persistent tokenList. For picks already in the list-but-
  // hidden, this unhides them; for picks not in the list, this appends
  // them. Picks already visible are a no-op.
  async addDiscoveredTokens(picks: TokenInterface[]) {
    if (picks.length === 0) return;
    const startAccount = this.qrlStore.activeAccount.accountAddress;
    
    // Capture state once to ensure consistency during the loop
    const currentTokenList = [...this.tokenList];
    const currentHiddenTokens = [...iterableValue(this.hiddenTokens)];
    
    const owned = new Set(currentTokenList.map((t) => t.address.toLowerCase()));
    const hidden = new Set(currentHiddenTokens.map((a) => stringValue(a).toLowerCase()));
    
    const additions: TokenInterface[] = [];
    const unhides: string[] = [];
    
    for (const pick of picks) {
      const lower = pick.address.toLowerCase();
      if (!owned.has(lower)) {
        additions.push(pick);
        owned.add(lower); // Prevent duplicate additions within the same batch
      } else if (hidden.has(lower)) {
        unhides.push(pick.address);
      }
    }
    
    if (additions.length === 0 && unhides.length === 0) return;
    
    if (this.qrlStore.activeAccount.accountAddress !== startAccount) {
      log("addDiscoveredTokens: active account changed before write, abandoning picks");
      return;
    }
    
    const { blockchain, account } = this.scope;
    
    // 1. Handle additions (new tokens)
    if (additions.length > 0) {
      await this.setTokenList([...this.tokenList, ...additions]);
    }
    
    // 2. Handle unhides (existing but hidden tokens)
    if (unhides.length > 0) {
      // Persist unhides in storage
      for (const addr of unhides) {
        await StorageUtil.unhideToken(blockchain, account, addr);
      }
      
      // Stale-write guard: if the account changed while we were awaiting
      // storage writes, don't prune the current account's hiddenTokens.
      if (this.qrlStore.activeAccount.accountAddress !== startAccount) {
        log("addDiscoveredTokens: active account changed before unhide write, abandoning memory prune");
        return;
      }

      const drop = new Set(unhides.map((a) => stringValue(a).toLowerCase()));
      runInAction(() => {
        this.hiddenTokens = arrayValue(this.hiddenTokens).filter(
          (addr) => !drop.has(stringValue(addr).toLowerCase()),
        );
      });
    }
    
    log(`addDiscoveredTokens: added ${additions.length}, unhid ${unhides.length}`);
  }

  clearDiscoveredTokens() {
    runInAction(() => {
      this.discoveredTokens = [];
    });
  }

  async loadHiddenTokens() {
    const { blockchain, account } = this.scope;
    const hiddenTokens = await StorageUtil.getHiddenTokens(blockchain, account);
    runInAction(() => {
      this.hiddenTokens = hiddenTokens;
    });
  }

  async hideToken(tokenAddress: string) {
    const { blockchain, account } = this.scope;
    await StorageUtil.hideToken(blockchain, account, tokenAddress);
    runInAction(() => {
      const lowerCaseAddress = tokenAddress.toLowerCase();
      if (
        !arrayValue(this.hiddenTokens).some(
          (addr) => stringValue(addr).toLowerCase() === lowerCaseAddress,
        )
      ) {
        this.hiddenTokens = [...iterableValue(this.hiddenTokens), lowerCaseAddress];
      }
    });
    log(`Token hidden: ${tokenAddress}`);
  }

  async unhideToken(tokenAddress: string) {
    const { blockchain, account } = this.scope;
    await StorageUtil.unhideToken(blockchain, account, tokenAddress);
    runInAction(() => {
      this.hiddenTokens = arrayValue(this.hiddenTokens).filter(
        (addr) => stringValue(addr).toLowerCase() !== tokenAddress.toLowerCase(),
      );
    });
    log(`Token unhidden: ${tokenAddress}`);
  }
}

export default TokenStore;
