import StorageUtil, { type ListKind } from "./storage";
import type { BlockchainSelection } from "./storage";
import { isArray, isRecord, stringValue, toTemplateString } from "@/utils/guards";
import {
  fetchNftCollectionName,
  fetchTokenSymbol,
  hasContractCode,
} from "@/utils/web3/contractChecks";
import { tokenListValue } from "@/constants/tokens";
import { nftKey } from "@/utils/web3/nft";
import { logger } from "@/utils/log";

/**
 * One-time move of the lists saved before they carried a chain tag
 * (`${network}_${account}_${IDENTIFIER}`) into the tagged keys of the chain
 * the network points at now. The old key cannot say which chain wrote it, so
 * token and NFT entries are kept only when the current chain still shows the
 * same contract. Hidden lists move as they are.
 *
 * A failed or timed-out RPC call (which differs from "no code") leaves the
 * legacy key and the tagged list untouched, and the next load retries.
 */

const CHECK_TIMEOUT_MS = 8000;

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
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

async function migrateHidden(
  kind: "hiddenToken" | "hiddenNft",
  blockchain: BlockchainSelection,
  account: string,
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
  await StorageUtil.setHiddenList(kind, blockchain, account, merged);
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
      await migrateHidden("hiddenToken", blockchain, account);
      if (!StorageUtil.hasLegacyScopedList("token", blockchain, account)) return;
      const legacy = StorageUtil.getLegacyScopedList("token", blockchain, account);
      if (legacy === null) return;

      const entries = legacy.filter(
        (item): item is Record<string, unknown> & { address: string } =>
          isRecord(item) && typeof item["address"] === "string",
      );
      const verdicts = await withTimeout(
        Promise.all(
          entries.map(async (entry) => {
            if (!(await hasContractCode(entry.address, rpcUrl))) return false;
            const symbol = await fetchTokenSymbol(entry.address, rpcUrl);
            return typeof entry["symbol"] === "string" && symbol === entry["symbol"];
          }),
        ),
      );
      const kept = entries.filter((_, index) => verdicts[index]);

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
      await StorageUtil.updateTokenList(blockchain, account, tokenListValue(merged));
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
      await migrateHidden("hiddenNft", blockchain, account);
      if (!StorageUtil.hasLegacyScopedList("nft", blockchain, account)) return;
      const legacy = StorageUtil.getLegacyScopedList("nft", blockchain, account);
      if (legacy === null) return;

      const entries = legacy.filter(
        (item): item is Record<string, unknown> & { contractAddress: string } =>
          isRecord(item) && typeof item["contractAddress"] === "string",
      );
      // One check per contract, however many token ids the account saved.
      const checks = new Map<string, Promise<{ code: boolean; name?: string }>>();
      const check = (address: string, needName: boolean) => {
        const key = `${address.toLowerCase()}|${needName}`;
        let pending = checks.get(key);
        if (!pending) {
          pending = (async () => {
            if (!(await hasContractCode(address, rpcUrl))) return { code: false };
            return needName
              ? { code: true, name: await fetchNftCollectionName(address, rpcUrl) }
              : { code: true };
          })();
          checks.set(key, pending);
        }
        return pending;
      };
      const verdicts = await withTimeout(
        Promise.all(
          entries.map(async (entry) => {
            const saved = entry["collectionName"];
            const needName = typeof saved === "string" && saved !== "";
            const result = await check(entry.contractAddress, needName);
            return result.code && (!needName || result.name === saved);
          }),
        ),
      );
      const kept = entries.filter((_, index) => verdicts[index]);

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
      await StorageUtil.updateNftList(blockchain, account, merged);
      StorageUtil.removeLegacyScopedList("nft", blockchain, account);
    } catch (error) {
      logger.warn("Legacy NFT list migration deferred:", error);
    }
  });
}
