import type { BlockchainSelection } from "@/utils/storage/storage";
import { useEffect, useSyncExternalStore } from "react";
import { useStore } from "@/stores/store";
import { transactionHistoryStore } from "@/stores/transactionHistoryStore";
import { mergeHistory } from "@/utils/transactionHistory";
import type { HistoryRow } from "@/utils/transactionHistory";

export function useTransactionHistory(
  blockchain: BlockchainSelection,
  account: string,
  backend: HistoryRow[],
  /** The explorer has older rows than these. */
  more: boolean,
) {
  const { qrlStore } = useStore();
  const provider = qrlStore.qrlInstance;
  const providerBlockchain = qrlStore.qrlConnection.blockchain;
  const snapshot = useSyncExternalStore(
    transactionHistoryStore.subscribe,
    transactionHistoryStore.getSnapshot,
  );

  useEffect(() => {
    transactionHistoryStore.reload();
    if (!provider || blockchain !== providerBlockchain || !account) return;
    return transactionHistoryStore.watch(
      blockchain,
      account,
      { request: (args) => provider.requestManager.send(args) },
      () =>
        provider !== qrlStore.qrlInstance ||
        blockchain !== qrlStore.qrlConnection.blockchain,
    );
  }, [account, blockchain, provider, providerBlockchain, qrlStore]);

  const local = snapshot.entries.filter(
    (tx) =>
      tx.blockchain === blockchain &&
      tx.from.toLowerCase() === account.toLowerCase(),
  );
  return {
    transactions: mergeHistory(backend, local, more),
    storageUnavailable: local.length > 0 && snapshot.storageUnavailable,
  };
}
