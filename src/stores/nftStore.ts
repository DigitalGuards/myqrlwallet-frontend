import type { BlockchainSelection } from "@/utils/storage/storage";
import { blockchainKey } from "@/utils/storage/storage";
import { nftValue } from "@/constants/nft";
import { arrayValue, iterableValue, propertyValue, stringValue } from "@/utils/guards";
import { incrementStoredNumber, integerArgument, toNumber } from "@/utils/guards";
import { transactionHistoryStore } from "./transactionHistoryStore";
import { observeHistoryBroadcast } from "@/utils/historyBroadcast";
import {
  action,
  computed,
  makeAutoObservable,
  observable,
  runInAction,
} from "mobx";
import type { TransactionReceipt } from "@theqrl/web3";
import { log } from "@/utils";
import { logger } from "@/utils/log";
import { toBigInt, toTemplateString } from "@/utils/guards";
import { getErrorMessage } from "@/utils/errors";
import { getQrlWeb3 } from "@/utils/web3";
import { IS_V3_PROFILE } from '@/config/runtimeProfile';
import { QRL_PROVIDER } from "@/config";
import { StorageUtil } from "@/utils/storage";
import { migrateLegacyNftLists } from "@/utils/storage/chainScopedMigration";
import { deriveHexSeedAsync } from "@/utils/crypto";
import { isDesktop, desktopSigner } from "@/desktop/bridge";
import {
  NFT_METADATA_MAX_PER_RUN,
  NFT_METADATA_RETRY_BASE_MS,
  NFT_METADATA_RETRY_MAX_MS,
  NFT_METADATA_TTL_MS,
  type NFTInterface,
} from "@/constants";
import { erc721ABI } from "@/abi/ERC721ABI";
import { erc1155ABI } from "@/abi/ERC1155ABI";
import {
  fetchCollectionNameSymbol,
  fetchErc1155Balance,
  fetchNftMetadata,
  fetchTokenUri,
  isErc721Owner,
  nftKey,
} from "@/utils/web3/nft";
import {
  collectionsMissingNames,
  groupDiscoveredNftsByCollection,
  groupNftsByCollection,
  type CollectionNameOverride,
  type NftCollectionGroup,
} from "@/utils/web3/nftCollections";
import { contractMethods } from "@/utils/web3/contractFactory";
import { discoverNFTs } from "@/utils/web3";
import { isValidQrlAddress } from "@/utils/web3/address";
import type QrlStore from "./qrlStore";
import type TokenStore from "./tokenStore";
import { quoteFees, type FeeLevel, type TransactionStatus } from "./qrlStore";
import { walletMutations } from "@/utils/nativeWalletMutation";
import { captureSigningContext } from "@/utils/signing/signingContext";
import {
  assertSignedFeeWithinApproved,
  FEE_NOT_SHOWN,
  type ApprovedFeeInput,
} from "@/utils/web3/feePolicy";

class NftStore {
  nftList: unknown = [];
  hiddenNfts: unknown = [];
  // Phase 3b opt-in: the explorer's view of what NFTs this address
  // holds. Populated by discoverNftsForReview(); never auto-merged into
  // nftList. The UI renders pendingDiscoveredNfts as picker rows so a
  // spam-airdropped NFT can't land in the gallery without an explicit
  // user pick.
  discoveredNfts: NFTInterface[] = [];
  // Collection name/symbol read from chain for contracts the explorer
  // indexes without metadata, keyed by lowercased contract address. An
  // empty entry is a negative cache: the contract exposes neither
  // name() nor symbol(), so the lookup is never repeated.
  collectionInfo: Record<string, CollectionNameOverride> = {};

  // Scope that the CURRENT nftList belongs to. Written wherever the list
  // is (re)loaded or persisted. The refresh loops compare it against the
  // live scope before starting AND before writing, so a refresh that
  // straddles an account or network switch can never persist one scope's
  // list under another scope's storage key. (activeAccount flips before
  // handleActiveAccountChanged swaps the list, so comparing the live
  // account alone is not enough.)
  private nftListScope: { blockchain: BlockchainSelection; account: string } | null = null;

  // Network the collectionInfo cache was built against. Contract
  // metadata does not survive a network switch.
  private collectionInfoBlockchain: BlockchainSelection | null = null;

  // Contracts whose name()/symbol() read failed in transport (RPC down,
  // timeout, gateway error), keyed like collectionInfo and holding the
  // failure timestamp. These are NOT negative cache entries: the answer
  // is unknown, so the lookup is retried once the cooldown lapses.
  private collectionNameRetryAt: Record<string, number> = {};

  // Per-run cap on on-chain name()/symbol() lookups: each costs two RPC
  // round trips, and a wallet holding many nameless collections must not
  // turn one discovery pass into a request storm.
  private static readonly MAX_COLLECTION_NAME_LOOKUPS = 8;

  // How long a transport failure suppresses a retry of the same
  // contract. Short enough that a recovered node is picked up on the
  // next picker open, long enough that a dead node is not re-probed on
  // every mount.
  private static readonly COLLECTION_NAME_RETRY_COOLDOWN_MS = 60_000;

  // Single-flight refresh tracking. A call made while a run for the SAME
  // scope is in flight coalesces into it (React StrictMode double-mounts
  // the gallery effect; a second concurrent loop would double RPC/proxy
  // traffic). A call for a DIFFERENT scope (account/network switch) or a
  // forced metadata refresh chains behind the in-flight run instead, so
  // it actually executes against the new state.
  private balancesRefresh: {
    scope: { blockchain: BlockchainSelection; account: string };
    done: Promise<void>;
  } | null = null;
  private metadataRefresh: {
    scope: { blockchain: BlockchainSelection; account: string };
    done: Promise<void>;
  } | null = null;

  // Single-flight for the discovery pass. The gallery and the Add NFT
  // modal both kick it on mount (and React StrictMode double-mounts
  // each), so without this the per-run lookup cap would be multiplied by
  // however many callers happen to be mounted.
  private discoveryRun: {
    scope: { blockchain: BlockchainSelection; account: string };
    done: Promise<NFTInterface[]>;
  } | null = null;

  constructor(
    private qrlStore: QrlStore,
    // Held for future cross-domain hooks (e.g. refresh after transfer
    // shares the transactionStatus surface). Currently unused; lint-
    // silenced by referencing it in the constructor body.
    private tokenStore: TokenStore,
  ) {
    makeAutoObservable<
      this,
      "balancesRefresh" | "metadataRefresh" | "discoveryRun"
    >(this, {
      // The runs in flight stay plain. MobX would store a copy, and a run that
      // compares itself with that copy never clears its own entry.
      balancesRefresh: false,
      metadataRefresh: false,
      discoveryRun: false,
      nftList: observable.struct,
      hiddenNfts: observable,
      discoveredNfts: observable.struct,
      collectionInfo: observable.struct,
      visibleNftList: computed,
      pendingDiscoveredNfts: computed,
      nftCollections: computed,
      pendingDiscoveredNftCollections: computed,
      addDiscoveredCollections: action.bound,
      initialize: action.bound,
      handleActiveAccountChanged: action.bound,
      addNft: action.bound,
      removeNft: action.bound,
      hideNft: action.bound,
      unhideNft: action.bound,
      loadHiddenNfts: action.bound,
      setNftList: action.bound,
      refreshNftBalances: action.bound,
      refreshNftMetadata: action.bound,
      transferNft: action.bound,
      discoverNftsForReview: action.bound,
      addDiscoveredNfts: action.bound,
      clearDiscoveredNfts: action.bound,
    });
    void this.tokenStore;
    log("NftStore initialized");
  }

  get visibleNftList(): unknown[] {
    return arrayValue(this.nftList).filter(
      (nft) =>
        !arrayValue(this.hiddenNfts).some(
          (k) =>
            stringValue(k).toLowerCase() === nftKey(nftValue(nft).contractAddress, nftValue(nft).tokenId),
        ),
    );
  }

  // Discovered NFTs minus the ones already visible in the gallery.
  // Hidden NFTs are still eligible: picking a hidden NFT in the picker
  // unhides it. Previously-visible items stay filtered so they don't
  // reappear as suggestions.
  get pendingDiscoveredNfts(): NFTInterface[] {
    const visible = new Set(
      this.visibleNftList.map((n) =>
        nftKey(nftValue(n).contractAddress, nftValue(n).tokenId).toLowerCase(),
      ),
    );
    return this.discoveredNfts.filter(
      (n) =>
        !visible.has(nftKey(nftValue(n).contractAddress, nftValue(n).tokenId).toLowerCase()),
    );
  }

  // Gallery view: the visible NFTs grouped by collection, so the wallet
  // renders collections first and the tokens one level down, matching
  // the browser extension's NFT collections list.
  get nftCollections(): NftCollectionGroup[] {
    return groupNftsByCollection(this.visibleNftList, {
      overrides: this.collectionInfo,
    });
  }

  // Picker view: the explorer's collections minus what the gallery
  // already shows, capped per collection so one pick can never fan out
  // into an unbounded ownership re-check loop.
  get pendingDiscoveredNftCollections(): NftCollectionGroup[] {
    return groupDiscoveredNftsByCollection(
      this.pendingDiscoveredNfts,
      this.collectionInfo,
    );
  }

  // Storage is now keyed by `${blockchain}_${account}` (see StorageUtil)
  // so reads from the wrong scope are impossible, but we still need the
  // scope to write. Pulls live values from qrlStore at the call site.
  private get scope(): { blockchain: BlockchainSelection; account: string } {
    return {
      blockchain: this.qrlStore.qrlConnection.blockchain,
      account: this.qrlStore.activeAccount.accountAddress,
    };
  }

  private static scopesEqual(
    a: { blockchain: BlockchainSelection; account: string },
    b: { blockchain: BlockchainSelection; account: string },
  ): boolean {
    return a.blockchain === b.blockchain && a.account === b.account;
  }

  // True when the in-memory nftList is settled for `scope`: loaded from
  // that scope's storage key and not superseded since. Refresh loops must
  // check this before iterating AND before persisting.
  private nftListSettledFor(scope: {
    blockchain: BlockchainSelection;
    account: string;
  }): boolean {
    return (
      this.nftListScope !== null &&
      NftStore.scopesEqual(this.nftListScope, scope) &&
      NftStore.scopesEqual(this.scope, scope)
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
      !StorageUtil.hasLegacyScopedList("nft", blockchain, account) &&
      !StorageUtil.hasLegacyScopedList("hiddenNft", blockchain, account)
    )
      return true;
    const rpcUrl = QRL_PROVIDER[blockchainKey(blockchain)].url;
    await migrateLegacyNftLists(blockchain, account, rpcUrl);
    const now = this.scope;
    return (
      now.blockchain === blockchain &&
      now.account.toLowerCase() === account.toLowerCase()
    );
  }

  async initialize() {
    const { blockchain, account } = this.scope;
    if (!(await this.migrateUntaggedLists(blockchain, account))) return;
    const persisted = await StorageUtil.getNftList(blockchain, account);
    runInAction(() => {
      this.nftList = persisted;
      this.nftListScope = { blockchain, account };
    });
    await this.loadHiddenNfts();
    this.refreshInBackground("post-start");
  }

  /**
   * A gallery that is already on screen asked for its refresh before this list
   * had loaded, and its mount effect fires only once. Never awaited: neither a
   * start nor an account switch may wait for per-NFT RPC.
   */
  private refreshInBackground(when: string): void {
    void this.refreshNftBalances()
      .then(() => this.refreshNftMetadata())
      .catch((err: unknown) => {
        logger.error(`${when} NFT refresh failed:`, err);
      });
  }

  async handleActiveAccountChanged(newActiveAccount?: string) {
    if (!newActiveAccount) {
      return;
    }
    // Storage is per-account-scoped, so an account switch just means
    // reloading from the new scope's key. No cross-account clearing
    // needed; the old account's list stays under its own key for when
    // the user switches back.
    const blockchain = this.qrlStore.qrlConnection.blockchain;
    if (!(await this.migrateUntaggedLists(blockchain, newActiveAccount))) return;
    const persisted = await StorageUtil.getNftList(blockchain, newActiveAccount);
    const hidden = await StorageUtil.getHiddenNfts(blockchain, newActiveAccount);
    runInAction(() => {
      this.nftList = persisted;
      this.nftListScope = { blockchain, account: newActiveAccount };
      this.hiddenNfts = hidden;
      // Discovered list is per-address; drop it so a picker opened
      // after the switch can't leak the prior account's results.
      this.discoveredNfts = [];
    });
    // A run still draining for the previous scope is chained behind, and its
    // own write is dropped by the scope guard.
    this.refreshInBackground("post-switch");
  }

  async setNftList(list: unknown) {
    const { blockchain, account } = this.scope;
    await StorageUtil.updateNftList(blockchain, account, list);
    runInAction(() => {
      this.nftList = list;
      this.nftListScope = { blockchain, account };
    });
  }

  async addNft(nft: NFTInterface) {
    const key = nftKey(nft.contractAddress, nft.tokenId);
    const existing = arrayValue(this.nftList).find(
      (n) => nftKey(nftValue(n).contractAddress, nftValue(n).tokenId) === key,
    );
    if (existing) {
      // If hidden, treat add-again as unhide.
      const isHidden = arrayValue(this.hiddenNfts).some(
        (k) => stringValue(k).toLowerCase() === key,
      );
      if (isHidden) {
        await this.unhideNft(key);
      }
      return existing;
    }
    const next = [...iterableValue(this.nftList), nft];
    await this.setNftList(next);
    return nft;
  }

  async removeNft(key: string) {
    const next = arrayValue(this.nftList).filter(
      (n) => nftKey(nftValue(n).contractAddress, nftValue(n).tokenId) !== key.toLowerCase(),
    );
    await this.setNftList(next);
  }

  async loadHiddenNfts() {
    const { blockchain, account } = this.scope;
    const list = await StorageUtil.getHiddenNfts(blockchain, account);
    runInAction(() => {
      this.hiddenNfts = list;
    });
  }

  async hideNft(key: string) {
    const { blockchain, account } = this.scope;
    await StorageUtil.hideNft(blockchain, account, key);
    runInAction(() => {
      const lower = key.toLowerCase();
      if (!arrayValue(this.hiddenNfts).some((k) => stringValue(k).toLowerCase() === lower)) {
        this.hiddenNfts = [...iterableValue(this.hiddenNfts), lower];
      }
    });
  }

  async unhideNft(key: string) {
    const { blockchain, account } = this.scope;
    await StorageUtil.unhideNft(blockchain, account, key);
    runInAction(() => {
      this.hiddenNfts = arrayValue(this.hiddenNfts).filter(
        (k) => stringValue(k).toLowerCase() !== key.toLowerCase(),
      );
    });
  }

  /**
   * For each NFT in the list: confirm 721 ownership / refresh 1155
   * balance. Drops NFTs the wallet no longer owns (e.g. transferred
   * out from another client) so the gallery stays honest.
   *
   * Same-scope calls coalesce into the in-flight run; cross-scope calls
   * (account/network switch) chain behind it. Scope-guarded: bails when
   * the nftList is not settled for the live scope.
   */
  async refreshNftBalances(): Promise<void> {
    const scope = this.scope;
    const current = this.balancesRefresh;
    if (current && NftStore.scopesEqual(current.scope, scope)) {
      return current.done;
    }
    const done = (async () => {
      if (current) await current.done.catch(() => undefined);
      await this.runBalancesRefresh();
    })();
    const entry = {
      scope,
      done: done.finally(() => {
        if (this.balancesRefresh === entry) this.balancesRefresh = null;
      }),
    };
    this.balancesRefresh = entry;
    return entry.done;
  }

  private async runBalancesRefresh(): Promise<void> {
    const scope = this.scope;
    if (!scope.account || propertyValue(this.nftList, "length") === 0) return;
    if (!this.nftListSettledFor(scope)) return;
    const selectedBlockChain = await StorageUtil.getBlockChain();
    const rpcUrl =
      QRL_PROVIDER[blockchainKey(selectedBlockChain)].url;

    // Decide per-entry from a snapshot, then merge the decisions into
    // the CURRENT list. A wholesale overwrite of this.nftList would
    // silently wipe NFTs the user adds (and resurrect ones they remove)
    // while the ownership checks are in flight.
    const drops = new Set<string>();
    const balances = new Map<string, string>();
    for (const value of iterableValue(this.nftList)) {
      const nft = nftValue(value);
      const key = nftKey(nft.contractAddress, nft.tokenId);
      try {
        if (nft.standard === "ERC721") {
          const stillOwner = await isErc721Owner(
            nft.contractAddress,
            scope.account,
            nft.tokenId,
            rpcUrl,
          );
          if (!stillOwner) drops.add(key);
        } else {
          const bal = await fetchErc1155Balance(
            nft.contractAddress,
            scope.account,
            nft.tokenId,
            rpcUrl,
          );
          if (bal > 0n) {
            balances.set(key, bal.toString());
          } else {
            drops.add(key);
          }
        }
      } catch (err) {
        // Keep entries on transient errors so a flaky RPC doesn't wipe
        // the gallery; log + carry on.
        logger.error(
          `refreshNftBalances: ${toTemplateString(nft.contractAddress)}#${toTemplateString(nft.tokenId)}`,
          err,
        );
      }
    }
    if (drops.size === 0 && balances.size === 0) return;
    if (!this.nftListSettledFor(scope)) {
      log("refreshNftBalances: scope changed mid-refresh, dropping result");
      return;
    }
    const merged = arrayValue(this.nftList)
      .filter((n) => !drops.has(nftKey(nftValue(n).contractAddress, nftValue(n).tokenId)))
      .map((n) => {
        const bal = balances.get(nftKey(nftValue(n).contractAddress, nftValue(n).tokenId));
        return bal !== undefined && bal !== nftValue(n).balance
          ? { ...nftValue(n), balance: bal }
          : n;
      });
    await this.setNftList(merged);
  }

  /**
   * Re-resolve tokenURI + metadata JSON for gallery entries so the
   * stored name/description/image track the chain instead of being
   * frozen at add-time. By default only entries whose last successful
   * fetch is missing or older than NFT_METADATA_TTL_MS are refreshed,
   * and repeatedly failing entries wait out an exponential backoff;
   * `force` (the gallery Refresh button) retries everything now.
   *
   * At most NFT_METADATA_MAX_PER_RUN entries are fetched per run: each
   * attempt costs one tokenURI RPC plus one /api/ipfs proxy fetch, and
   * the proxy's 60 req/min/IP budget is shared with the gallery's own
   * thumbnail loads. The remainder of a large backlog drains on
   * subsequent visits.
   *
   * Preserve-last-good, mirroring the explorer backend: a failed URI
   * read or metadata fetch leaves the stored content untouched (only
   * failure bookkeeping is written), and a successful fetch only
   * overwrites fields the new document provides, so a temporarily
   * broken tokenURI can't blank out a working card.
   *
   * Same-scope non-forced calls coalesce into the in-flight run; forced
   * and cross-scope calls chain behind it so they actually execute.
   */
  async refreshNftMetadata(force = false): Promise<void> {
    const scope = this.scope;
    const current = this.metadataRefresh;
    if (current && !force && NftStore.scopesEqual(current.scope, scope)) {
      return current.done;
    }
    const done = (async () => {
      if (current) await current.done.catch(() => undefined);
      await this.runMetadataRefresh(force);
    })();
    const entry = {
      scope,
      done: done.finally(() => {
        if (this.metadataRefresh === entry) this.metadataRefresh = null;
      }),
    };
    this.metadataRefresh = entry;
    return entry.done;
  }

  private async runMetadataRefresh(force: boolean): Promise<void> {
    const scope = this.scope;
    if (!scope.account || propertyValue(this.nftList, "length") === 0) return;
    if (!this.nftListSettledFor(scope)) return;
    const selectedBlockChain = await StorageUtil.getBlockChain();
    const rpcUrl =
      QRL_PROVIDER[blockchainKey(selectedBlockChain)].url;

    const now = Date.now();
    const updates = new Map<string, NFTInterface>();
    const markFailed = (nft: NFTInterface) => {
      updates.set(nftKey(nft.contractAddress, nft.tokenId), {
        ...nft,
        fetchRetryCount: incrementStoredNumber(nft.fetchRetryCount ?? 0),
        fetchFailedAt: Date.now(),
      });
    };
    let attempts = 0;
    for (const value of iterableValue(this.nftList)) {
      const nft = nftValue(value);
      if (attempts >= NFT_METADATA_MAX_PER_RUN) break;
      const stale =
        !nft.fetchedAt || now - toNumber(nft.fetchedAt) > NFT_METADATA_TTL_MS;
      if (!force && !stale) continue;
      if (!force && nft.fetchFailedAt) {
        const backoff = Math.min(
          NFT_METADATA_RETRY_BASE_MS *
            2 ** Math.max(toNumber(nft.fetchRetryCount ?? 1) - 1, 0),
          NFT_METADATA_RETRY_MAX_MS,
        );
        if (now - toNumber(nft.fetchFailedAt) < backoff) continue;
      }
      attempts++;
      try {
        const uri = await fetchTokenUri(
          nft.contractAddress,
          nft.tokenId,
          rpcUrl,
          nft.standard,
        );
        if (!uri) {
          markFailed(nft);
          continue;
        }
        const meta = await fetchNftMetadata(uri);
        if (!meta) {
          markFailed(nft);
          continue;
        }
        updates.set(nftKey(nft.contractAddress, nft.tokenId), {
          ...nft,
          name: meta.name ?? nft.name,
          description: meta.description ?? nft.description,
          image: meta.image ?? nft.image,
          fetchedAt: Date.now(),
          fetchRetryCount: undefined,
          fetchFailedAt: undefined,
        });
      } catch (err) {
        markFailed(nft);
        logger.error(
          `refreshNftMetadata: ${toTemplateString(nft.contractAddress)}#${toTemplateString(nft.tokenId)}`,
          err,
        );
      }
    }
    if (updates.size === 0) return;
    // Scope guard: if the account or network switched while we awaited
    // RPC, this.nftList belongs to another scope now and these updates
    // must be dropped.
    if (!this.nftListSettledFor(scope)) {
      log("refreshNftMetadata: scope changed mid-refresh, dropping");
      return;
    }
    // Merge into the CURRENT list rather than the snapshot we iterated:
    // entries added/removed while fetches were in flight stay untouched,
    // and refreshNftBalances ownership decisions win.
    const merged = arrayValue(this.nftList).map((n) => {
      const u = updates.get(nftKey(nftValue(n).contractAddress, nftValue(n).tokenId));
      if (!u) return n;
      return {
        ...nftValue(n),
        name: u.name,
        description: u.description,
        image: u.image,
        fetchedAt: u.fetchedAt,
        fetchRetryCount: u.fetchRetryCount,
        fetchFailedAt: u.fetchFailedAt,
      };
    });
    await this.setNftList(merged);
    log(`refreshNftMetadata: refreshed ${updates.size} entries`);
  }

  /**
   * Sign + broadcast safeTransferFrom for the supplied NFT. Writes
   * transaction state into qrlStore.transactionStatus so the existing
   * Transfer UX (status banners, history) just works.
   */
  async transferNft(
    nft: NFTInterface & { contractAddress: string },
    toAddress: string,
    mnemonicPhrases: string,
    amount: bigint = 1n,
    feeLevel: FeeLevel = "medium",
    /**
     * What the user was shown: the quote and the gas limit behind the figure
     * on screen. Signing holds to that total. The NFT detail screen shows no
     * network fee yet, so it passes FEE_NOT_SHOWN and says so out loud.
     */
    approvedFee: ApprovedFeeInput,
  ): Promise<boolean> {
    const historyDetails = {
      to: toAddress,
      amount: amount.toString(),
      asset: `NFT #${toTemplateString(nft.tokenId)}`,
    };
    // Captured before the first await: the account, source, network and
    // provider this transfer started on.
    const walletChanged = "Wallet changed while preparing the NFT transfer";
    const signingContext = captureSigningContext(this.qrlStore, {
      message: walletChanged,
    });
    this.qrlStore.resetTransactionStatus();
    // Payments and seals share this status. Once the collectible's page is left
    // or another send starts, this transfer no longer writes to it: a late
    // receipt would replace the payment that is on its way. The history goes on
    // following the transfer.
    const attemptId = this.qrlStore._sendAttemptId;
    const ownsStatus = (): boolean => this.qrlStore._sendAttemptId === attemptId;
    const showStatus = (status: TransactionStatus): void => {
      if (ownsStatus()) this.qrlStore.transactionStatus = status;
    };
    const signingGeneration = walletMutations.captureGeneration();
    const assertSigningCurrent = (): void => {
      if (!walletMutations.isCurrent(signingGeneration)) {
        throw new Error(walletChanged);
      }
      signingContext.assertUnchanged();
    };
    if (IS_V3_PROFILE) {
      try {
        await this.qrlStore.assertNetworkReady();
        assertSigningCurrent();
      }
      catch (error) {
        showStatus({ ...this.qrlStore.transactionStatus, state: 'failed', error: getErrorMessage(error) });
        return false;
      }
    }

    // Desktop: build the safeTransferFrom calldata purely (no seed), then
    // route build/sign/broadcast through the signer. `mnemonicPhrases` is
    // intentionally unused (the renderer never holds it on desktop).
    if (isDesktop) {
      try {
        const selectedBlockChain = await StorageUtil.getBlockChain();
        signingContext.assertNetwork(selectedBlockChain);
        const { url } =
          QRL_PROVIDER[blockchainKey(selectedBlockChain)];
        const { default: Web3 } = await getQrlWeb3();
        const web3 = new Web3(new Web3.providers.HttpProvider(url));
        const from = this.qrlStore.activeAccount.accountAddress;

        let data: string;
        if (nft.standard === "ERC721") {
          const methods = contractMethods(
            web3,
            erc721ABI,
            nft.contractAddress,
          );
          data = methods
            .safeTransferFrom(from, toAddress, integerArgument(nft.tokenId))
            .encodeABI();
        } else {
          const methods = contractMethods(
            web3,
            erc1155ABI,
            nft.contractAddress,
          );
          data = methods
            .safeTransferFrom(
              from,
              toAddress,
              integerArgument(nft.tokenId),
              amount.toString(),
              "0x",
            )
            .encodeABI();
        }

        await this.qrlStore.assertLocalSeedAccount(from);
        assertSigningCurrent();
        const { transactionHash } = await desktopSigner.signAndSendTransaction({
          from,
          to: nft.contractAddress,
          value: "0",
          data,
          feeLevel,
        });
        runInAction(() => {
          showStatus({
            state: "pending",
            txHash: transactionHash,
            receipt: null,
            error: null,
          });
        });
        transactionHistoryStore.record({
          ...historyDetails, blockchain: selectedBlockChain, from, hash: transactionHash,
        });
        log(`Desktop NFT transfer broadcast: ${transactionHash}`);
        // It ends the wait of whichever send came before.
        if (ownsStatus()) void this.qrlStore.pollForReceipt(transactionHash);
        void this.refreshNftBalances();
        return true;
      } catch (error) {
        const message = getErrorMessage(error);
        runInAction(() => {
          showStatus({
            state: "failed",
            txHash: null,
            receipt: null,
            error: `NFT transfer failed: ${message}`,
          });
        });
        log(`Desktop NFT transfer preparation failed: ${message}`);
        return false;
      }
    }

    try {
      // Last line of defence before local seed signing: the stored account
      // list, not the possibly-stale in-memory one, decides who owns the
      // active account.
      await this.qrlStore.assertLocalSeedAccount(
        this.qrlStore.activeAccount.accountAddress,
      );
      const selectedBlockChain = await StorageUtil.getBlockChain();
      signingContext.assertNetwork(selectedBlockChain);
      const { url } =
        QRL_PROVIDER[blockchainKey(selectedBlockChain)];
      const { default: Web3, utils } = await getQrlWeb3();
      const web3 = new Web3(new Web3.providers.HttpProvider(url));
      assertSigningCurrent();
      const seed = await deriveHexSeedAsync(mnemonicPhrases);
      if (IS_V3_PROFILE) await this.qrlStore.assertNetworkReady(web3.qrl);
      assertSigningCurrent();
      const acc = web3.qrl.accounts.seedToAccount(seed);
      if (acc.address !== this.qrlStore.activeAccount.accountAddress) {
        throw new Error("The signing seed does not match the active account");
      }
      web3.qrl.wallet?.add(seed);
      web3.qrl.transactionConfirmationBlocks = 1;

      const signingQuote = await quoteFees(web3.qrl, feeLevel);
      const { maxFeePerGas, maxPriorityFeePerGas } = signingQuote;

      let data: string;
      if (nft.standard === "ERC721") {
        const methods = contractMethods(
          web3,
          erc721ABI,
          nft.contractAddress,
        );
        data = methods
          .safeTransferFrom(acc.address, toAddress, integerArgument(nft.tokenId))
          .encodeABI();
      } else {
        const methods = contractMethods(
          web3,
          erc1155ABI,
          nft.contractAddress,
        );
        data = methods
          .safeTransferFrom(
            acc.address,
            toAddress,
            integerArgument(nft.tokenId),
            amount.toString(),
            "0x",
          )
          .encodeABI();
      }

      const txObj = {
        type: "0x2",
        from: acc.address,
        to: nft.contractAddress,
        data,
        maxFeePerGas,
        maxPriorityFeePerGas,
      } as const;

      // Let the node estimate gas to handle wildly varying ERC-1155
      // implementations; fall back to a sane 200k cap if estimation fails.
      let gas: bigint;
      try {
        const estimated: unknown = await web3.qrl.estimateGas({
          from: acc.address,
          to: nft.contractAddress,
          data,
        });
        gas = (toBigInt(estimated) * 12n) / 10n;
      } catch (err) {
        log(`estimateGas failed for NFT transfer, using fallback: ${toTemplateString(err)}`);
        gas = 200_000n;
      }

      // Sign the fee the user saw, as a total: the price and the gas limit
      // are the two halves of the figure on screen, and guarding one leaves
      // the other free to move.
      if (approvedFee !== FEE_NOT_SHOWN) {
        assertSignedFeeWithinApproved(
          { quote: signingQuote, gasLimit: gas },
          approvedFee,
        );
      }

      const finalTx = { ...txObj, gas };

      assertSigningCurrent();
      if (IS_V3_PROFILE) await this.qrlStore.assertNetworkReady(web3.qrl);
      assertSigningCurrent();
      const promiEvent = web3.qrl.sendTransaction({ ...finalTx,
        ...(IS_V3_PROFILE ? { chainId: this.qrlStore.signingChainId() } : {}),
      }, undefined, {
        checkRevertBeforeSending: true,
      });

      observeHistoryBroadcast(promiEvent, {
        ...historyDetails, blockchain: selectedBlockChain, from: acc.address,
      });
      promiEvent
        .on("transactionHash", (hash: string | Uint8Array) => {
          runInAction(() => {
            const txHash =
              typeof hash === "string" ? hash : utils.bytesToHex(hash);
            showStatus({
              state: "pending",
              txHash,
              receipt: null,
              error: null,
            });
            log(`NFT transfer pending: ${txHash}`);
          });
        })
        .on("receipt", (receipt: TransactionReceipt) => {
          runInAction(() => {
            const txHashString = utils.bytesToHex(receipt.transactionHash);
            showStatus({
              state: "confirmed",
              txHash: txHashString,
              receipt,
              error: null,
            });
            log(`NFT transfer confirmed: ${txHashString}`);
            // Refresh ownership state so the transferred NFT drops out
            // of the gallery on its own.
            void this.refreshNftBalances();
            void this.qrlStore.fetchAccounts();
          });
        })
        .on("error", (error: Error) => {
          runInAction(() => {
            const txHash = this.qrlStore.transactionStatus.txHash;
            showStatus({
              state: "failed",
              txHash,
              receipt: null,
              error: error.message || "NFT transfer failed",
            });
            log(`NFT transfer failed: ${error.message}`);
          });
        });

      return true;
    } catch (error) {
      const message = getErrorMessage(error);
      runInAction(() => {
        showStatus({
          state: "failed",
          txHash: null,
          receipt: null,
          error: `NFT transfer failed: ${message}`,
        });
        log(`NFT transfer preparation failed: ${message}`);
      });
      return false;
    }
  }

  /**
   * Phase 3b opt-in: populate `discoveredNfts` with what the explorer
   * sees this address holding, without auto-merging. The UI reads
   * pendingDiscoveredNfts to render an "Add NFT" picker; the user then
   * calls addDiscoveredNfts(picks). Returns the discovered list so
   * callers can render counts inline.
   *
   * Single-flight per (blockchain, address): a call made while a run for
   * the same pair is in flight shares that run's promise, so two mounted
   * callers cannot double the explorer fetch or the capped name()
   * lookups. A call for a different pair chains behind the in-flight run
   * so it still executes against the new state.
   */
  async discoverNftsForReview(address: string): Promise<NFTInterface[]> {
    const blockchain = this.qrlStore.qrlConnection.blockchain;
    if (!blockchain) {
      log("Cannot discover NFTs: no blockchain selected");
      return [];
    }
    const scope = { blockchain, account: address };
    const current = this.discoveryRun;
    if (current && NftStore.scopesEqual(current.scope, scope)) {
      return current.done;
    }
    const done = (async () => {
      if (current) await current.done.catch(() => undefined);
      return this.runDiscoveryForReview(address, blockchain);
    })();
    const entry = {
      scope,
      done: done.finally(() => {
        if (this.discoveryRun === entry) this.discoveryRun = null;
      }),
    };
    this.discoveryRun = entry;
    return entry.done;
  }

  private async runDiscoveryForReview(
    address: string,
    blockchain: BlockchainSelection,
  ): Promise<NFTInterface[]> {
    // Synchronously reset before the await so any picker that observes
    // pendingDiscoveredNfts while the fetch is in flight sees an empty
    // list, not a stale one from a prior account or connection.
    runInAction(() => {
      this.discoveredNfts = [];
    });
    try {
      const discovered = await discoverNFTs(address, blockchain);
      runInAction(() => {
        this.discoveredNfts = discovered;
      });
      log(`NFT discovery for review: ${discovered.length} NFTs on ${address}`);
      // Name the collections the explorer indexes without metadata, so
      // the picker and the gallery read "Devnet Punks" where the
      // contract exposes name() instead of falling back to the address.
      await this.resolveCollectionNames();
      return discovered;
    } catch (error) {
      logger.error("discoverNftsForReview:", error);
      log(`discoverNftsForReview failed: ${toTemplateString(error)}`);
      runInAction(() => {
        this.discoveredNfts = [];
      });
      return [];
    }
  }

  /**
   * Explicit opt-in: merge the user-selected subset of discoveredNfts
   * into the persistent gallery. Dedupes against the existing list by
   * (contract, tokenID) so a pick already in the gallery is a no-op,
   * and writes the merged list in a single setNftList call.
   */
  async addDiscoveredNfts(picks: NFTInterface[]) {
    if (picks.length === 0) return;
    const startAccount = this.qrlStore.activeAccount.accountAddress;
    const owned = new Set(
      arrayValue(this.nftList).map((n) => nftKey(nftValue(n).contractAddress, nftValue(n).tokenId)),
    );
    const hidden = new Set(arrayValue(this.hiddenNfts).map((k) => stringValue(k).toLowerCase()));
    const additions: NFTInterface[] = [];
    const unhides: string[] = [];
    for (const pick of picks) {
      // nftKey lowercases the contract but not the tokenId. owned is
      // built from the same helper so equality holds. hidden is fully
      // lowercased, so use the lowercased key for that check only.
      const key = nftKey(pick.contractAddress, pick.tokenId);
      if (!owned.has(key)) {
        additions.push(pick);
      } else if (hidden.has(key.toLowerCase())) {
        unhides.push(key.toLowerCase());
      }
      // else: already visible, skip
    }
    if (additions.length === 0 && unhides.length === 0) return;
    // Stale-write guard: NFT storage is per-account-scoped, so the
    // write lands in the right key even after a switch, but the
    // in-memory append would still mix the prior account's discovered
    // picks into the new account's nftList.
    if (this.qrlStore.activeAccount.accountAddress !== startAccount) {
      log(
        "addDiscoveredNfts: active account changed before write, abandoning picks",
      );
      return;
    }
    if (additions.length > 0) {
      await this.setNftList([...iterableValue(this.nftList), ...additions]);
    }
    if (unhides.length > 0) {
      // Persist each unhide (StorageUtil.unhideNft is O(read+write) per
      // call but the lists are small) and then update observable state
      // once so the UI re-renders a single time.
      const { blockchain, account } = this.scope;
      for (const key of unhides) {
        await StorageUtil.unhideNft(blockchain, account, key);
      }
      const drop = new Set(unhides);
      runInAction(() => {
        this.hiddenNfts = arrayValue(this.hiddenNfts).filter(
          (k) => !drop.has(stringValue(k).toLowerCase()),
        );
      });
    }
    log(
      `addDiscoveredNfts: added ${additions.length}, unhid ${unhides.length}`,
    );
  }

  /**
   * Adds every owned token of the picked collections, mirroring the
   * extension's collection-level import. Token lists come from the
   * capped discovery groups, so a hostile explorer response cannot turn
   * one pick into an unbounded write.
   */
  async addDiscoveredCollections(collections: NftCollectionGroup[]) {
    const picks = collections.flatMap((collection) => collection.tokens);
    if (picks.length === 0) return;
    await this.addDiscoveredNfts(picks);
  }

  /**
   * Fills `collectionInfo` with on-chain name()/symbol() for collections
   * the explorer indexed without metadata. Capped per run because each
   * lookup is two RPC round trips, and negatively cached so a contract
   * that answers with neither is asked exactly once per network.
   *
   * A transport failure is not an answer, so it is kept out of the
   * negative cache and retried after COLLECTION_NAME_RETRY_COOLDOWN_MS.
   * Contract addresses come from the explorer, so each one is checked
   * against the QIP-55 rules before it can reach eth_call.
   */
  async resolveCollectionNames(): Promise<void> {
    const { blockchain, account } = this.scope;
    if (!blockchain) return;
    const providers: Readonly<Record<string, { url: string }>> = QRL_PROVIDER;
    const provider = providers[toTemplateString(blockchain)];
    const rpcUrl = provider?.url;
    if (!rpcUrl) return;

    // Contract metadata is per network. A switch invalidates the cache.
    if (this.collectionInfoBlockchain !== blockchain) {
      runInAction(() => {
        this.collectionInfo = {};
        this.collectionInfoBlockchain = blockchain;
      });
      runInAction(() => {
        this.collectionNameRetryAt = {};
      });
    }

    const now = Date.now();
    const candidates = new Map<string, NftCollectionGroup>();
    for (const group of collectionsMissingNames([
      ...this.nftCollections,
      ...this.pendingDiscoveredNftCollections,
    ])) {
      if (this.collectionInfo[group.key] !== undefined) continue;
      // Explorer-supplied address: never hand an unvalidated string to
      // eth_call. An address that fails QIP-55 validation cannot be a
      // contract on this chain, so drop it before it consumes a slot of
      // the per-run lookup cap.
      if (!isValidQrlAddress(group.contractAddress)) {
        log(
          `resolveCollectionNames: skipping invalid contract address ${group.key}`,
        );
        continue;
      }
      const failedAt = this.collectionNameRetryAt[group.key];
      if (
        failedAt !== undefined &&
        now - failedAt < NftStore.COLLECTION_NAME_RETRY_COOLDOWN_MS
      ) {
        continue;
      }
      if (!candidates.has(group.key)) candidates.set(group.key, group);
    }
    const lookups = [...candidates.values()].slice(
      0,
      NftStore.MAX_COLLECTION_NAME_LOOKUPS,
    );
    if (lookups.length === 0) return;

    for (const group of lookups) {
      let resolved: CollectionNameOverride = {};
      // Definitive means the node answered, with a value or a revert.
      // Anything else leaves the contract unknown and retryable.
      let definitive = false;
      try {
        const result = await fetchCollectionNameSymbol(
          group.contractAddress,
          rpcUrl,
        );
        resolved = { name: result.name, symbol: result.symbol };
        definitive = result.definitive;
      } catch (error) {
        // A dead RPC must not break the picker, and must not be recorded
        // as "this contract has no name" either.
        log(`resolveCollectionNames failed for ${group.key}: ${toTemplateString(error)}`);
      }
      const live = this.scope;
      if (live.blockchain !== blockchain || live.account !== account) return;
      // A partial read still carries information and stops the group
      // qualifying as a candidate, so cache whatever came back.
      const gotValue = Boolean(resolved.name || resolved.symbol);
      runInAction(() => {
        if (definitive || gotValue) {
          const { [group.key]: _cleared, ...rest } = this.collectionNameRetryAt;
          this.collectionNameRetryAt = rest;
          this.collectionInfo = {
            ...this.collectionInfo,
            [group.key]: resolved,
          };
        } else {
          this.collectionNameRetryAt = {
            ...this.collectionNameRetryAt,
            [group.key]: Date.now(),
          };
        }
      });
    }
  }

  clearDiscoveredNfts() {
    runInAction(() => {
      this.discoveredNfts = [];
    });
  }
}

export default NftStore;
