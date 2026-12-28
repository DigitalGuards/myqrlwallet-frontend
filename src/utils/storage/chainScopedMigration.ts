import StorageUtil, { type ListKind } from "./storage";
import type { BlockchainSelection } from "./storage";
import { isArray, isRecord, stringValue, toTemplateString } from "@/utils/guards";
import {
  assertNodeCaughtUp,
  fetchNftCollectionName,
  fetchTokenSymbol,
  hasContractCode,
} from "@/utils/web3/contractChecks";
import { tokenListValue } from "@/constants/tokens";
import { nftKey } from "@/utils/web3/nft";
import { getWalletEpoch } from "@/utils/walletEpoch";
import { logger } from "@/utils/log";

/**
 * One-time move of the lists saved before they carried a chain tag
 * (`${network}_${account}_${IDENTIFIER}`) into the tagged keys of the chain
 * the network points at now. The old key cannot say which chain wrote it, so
 * token and NFT entries are kept only when the current chain still shows the
 * same contract. Hidden lists move as they are.
 *
 * Any other RPC error or a timeout (which differs from "no code" and from a
 * revert) leaves the legacy key and the tagged list untouched, and the next
 * load retries. So does a node that is still catching up: it has no code yet
 * for a newer contract. A revert is an answer and is decided per entry.
 */

const CHECK_TIMEOUT_MS = 8000;
const MAX_CONCURRENT_CHECKS = 4;

/** Each RPC call gets its own timeout; a timeout counts as a transient failure. */
function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Legacy list check timed out"));
    }, CHECK_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/**
 * Runs `worker` over `items`, at most MAX_CONCURRENT_CHECKS at a time. At the
 * first failure no further item starts and the whole run rejects.
 */
async function runLimited<T, R>(items: readonly T[], worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  const queue = [...items.entries()];
  let failed = false;
  const lane = async (): Promise<void> => {
    for (let task = queue.shift(); task && !failed; task = queue.shift()) {
      const [index, item] = task;
      try {
        results[index] = await worker(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENT_CHECKS, items.length) }, lane),
  );
  return results;
}

const inFlight = new Map<string, Promise<void>>();

function once(key: string, run: () => Promise<void>): Promise<void> {
  const existing = inFlight.get(key);
  if (existing) return existing;
  const started = run().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, started);
  return started;
}

function stringList(value: unknown): string[] {
  return isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

async function migrateHidden(
  kind: "hiddenToken" | "hiddenNft",
  blockchain: BlockchainSelection,
  account: string,
  epoch: string,
): Promise<void> {
  if (!StorageUtil.hasLegacyScopedList(kind, blockchain, account)) return;
  const legacy = StorageUtil.getLegacyScopedList(kind, blockchain, account);
  if (legacy === null) return;
  const read = kind === "hiddenToken" ? StorageUtil.getHiddenTokens : StorageUtil.getHiddenNfts;
  const current = stringList(await read(blockchain, account));
  const seen = new Set(current.map((item) => item.toLowerCase()));
  const merged = [...current];
  for (const item of stringList(legacy)) {
    if (seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    merged.push(item);
  }
  StorageUtil.setHiddenListAtEpoch(kind, blockchain, account, merged, epoch);
  StorageUtil.removeLegacyScopedList(kind, blockchain, account);
}

function scopeId(kind: ListKind, blockchain: BlockchainSelection, account: string): string {
  return `${kind}|${toTemplateString(blockchain)}|${account.toLowerCase()}`;
}

/** Moves the account's legacy token and hidden-token lists. Never throws. */
export function migrateLegacyTokenLists(
  blockchain: BlockchainSelection,
  account: string,
  rpcUrl: string,
): Promise<void> {
  if (!blockchain || !account) return Promise.resolve();
  return once(scopeId("token", blockchain, account), async () => {
    try {
      // Read before any RPC wait: a wallet removal in between changes it.
      const epoch = getWalletEpoch();
      await migrateHidden("hiddenToken", blockchain, account, epoch);
      if (!StorageUtil.hasLegacyScopedList("token", blockchain, account)) return;
      const legacy = StorageUtil.getLegacyScopedList("token", blockchain, account);
      if (legacy === null) return;

      const entries = legacy.filter(
        (item): item is Record<string, unknown> & { address: string } =>
          isRecord(item) && typeof item["address"] === "string",
      );
      if (entries.length > 0) await withTimeout(assertNodeCaughtUp(rpcUrl));
      // One check per address. A value of null means no code at the address,
      // undefined means symbol() reverted or could not be decoded.
      const firstSeen = new Map<string, string>();
      for (const entry of entries) {
        const lower = entry.address.toLowerCase();
        if (!firstSeen.has(lower)) firstSeen.set(lower, entry.address);
      }
      const addresses = [...firstSeen.keys()];
      const onChain = new Map<string, string | undefined | null>();
      const checked = await runLimited([...firstSeen.values()], async (address) => {
        if (!(await withTimeout(hasContractCode(address, rpcUrl)))) return null;
        return withTimeout(fetchTokenSymbol(address, rpcUrl));
      });
      addresses.forEach((address, index) => onChain.set(address, checked[index]));

      const kept = entries.filter((entry) => {
        const symbol = onChain.get(entry.address.toLowerCase());
        return (
          typeof symbol === "string" &&
          typeof entry["symbol"] === "string" &&
          sameText(symbol, entry["symbol"])
        );
      });

      const existing = await StorageUtil.getTokenList(blockchain, account);
      const merged: unknown[] = isArray(existing) ? [...existing] : [];
      const seen = new Set(
        merged.map((item) => (isRecord(item) ? stringValue(item["address"]).toLowerCase() : "")),
      );
      for (const entry of kept) {
        const key = entry.address.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(entry);
      }
      StorageUtil.updateTokenListAtEpoch(blockchain, account, tokenListValue(merged), epoch);
      StorageUtil.removeLegacyScopedList("token", blockchain, account);
    } catch (error) {
      logger.warn("Legacy token list migration deferred:", error);
    }
  });
}

/** Moves the account's legacy NFT and hidden-NFT lists. Never throws. */
export function migrateLegacyNftLists(
  blockchain: BlockchainSelection,
  account: string,
  rpcUrl: string,
): Promise<void> {
  if (!blockchain || !account) return Promise.resolve();
  return once(scopeId("nft", blockchain, account), async () => {
    try {
      const epoch = getWalletEpoch();
      await migrateHidden("hiddenNft", blockchain, account, epoch);
      if (!StorageUtil.hasLegacyScopedList("nft", blockchain, account)) return;
      const legacy = StorageUtil.getLegacyScopedList("nft", blockchain, account);
      if (legacy === null) return;

      const entries = legacy.filter(
        (item): item is Record<string, unknown> & { contractAddress: string } =>
          isRecord(item) && typeof item["contractAddress"] === "string",
      );
      if (entries.length > 0) await withTimeout(assertNodeCaughtUp(rpcUrl));
      const savedName = (entry: Record<string, unknown>): string =>
        typeof entry["collectionName"] === "string" ? entry["collectionName"] : "";
      // One check per contract, however many token ids the account saved.
      const firstSeenContract = new Map<string, string>();
      for (const entry of entries) {
        const lower = entry.contractAddress.toLowerCase();
        if (!firstSeenContract.has(lower)) firstSeenContract.set(lower, entry.contractAddress);
      }
      const contracts = [...firstSeenContract.keys()];
      const needsName = new Set(
        entries.filter((entry) => savedName(entry) !== "").map((e) => e.contractAddress.toLowerCase()),
      );
      const onChain = new Map<string, { code: boolean; name?: string }>();
      const checked = await runLimited([...firstSeenContract.values()], async (address) => {
        if (!(await withTimeout(hasContractCode(address, rpcUrl)))) return { code: false };
        if (!needsName.has(address.toLowerCase())) return { code: true };
        const name = await withTimeout(fetchNftCollectionName(address, rpcUrl));
        return name === undefined ? { code: true } : { code: true, name };
      });
      contracts.forEach((address, index) => {
        const result = checked[index];
        if (result) onChain.set(address, result);
      });

      const kept = entries.filter((entry) => {
        const result = onChain.get(entry.contractAddress.toLowerCase());
        if (!result?.code) return false;
        const saved = savedName(entry);
        // name() is optional in ERC-721: a contract with code and no readable
        // name keeps the entry. A readable name has to match.
        return saved === "" || result.name === undefined || sameText(result.name, saved);
      });

      const existing = await StorageUtil.getNftList(blockchain, account);
      const merged: unknown[] = isArray(existing) ? [...existing] : [];
      const seen = new Set(
        merged.map((item) =>
          isRecord(item) ? nftKey(item["contractAddress"], item["tokenId"]) : "",
        ),
      );
      for (const entry of kept) {
        const key = nftKey(entry.contractAddress, entry["tokenId"]);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(entry);
      }
      StorageUtil.updateNftListAtEpoch(blockchain, account, merged, epoch);
      StorageUtil.removeLegacyScopedList("nft", blockchain, account);
    } catch (error) {
      logger.warn("Legacy NFT list migration deferred:", error);
    }
  });
}
