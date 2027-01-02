import { useCallback, useLayoutEffect, useRef, useState } from "react";
import axios from "axios";
import { SERVER_URL } from "@/config";
import { parseHistoryResponse } from "@/utils/transactionHistory";
import type { HistoryRow } from "@/utils/transactionHistory";

const PAGE_SIZE = 20;

/**
 * What the explorer lists for one account, newest first and a page at a time.
 * `network` is null on a network without an explorer.
 */
export function useExplorerHistory(network: string | null, account: string) {
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [lastPage, setLastPage] = useState(0);
  const [hasMore, setHasMore] = useState(network !== null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<
    "history:unavailable" | "history:loadError" | null
  >(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    generation.current++;
    controller.current?.abort();
  }, []);

  const load = useCallback(
    async (page: number) => {
      if (!network || !account) return;
      cancel();
      const request = generation.current;
      const abort = new AbortController();
      controller.current = abort;
      const outdated = () =>
        request !== generation.current || abort.signal.aborted;
      setLoading(true);
      setError(null);
      try {
        const response = await axios.post<unknown>(
          `${SERVER_URL}/tx-history`,
          { network, address: account, page, limit: PAGE_SIZE },
          { signal: abort.signal },
        );
        if (outdated()) return;
        const found = parseHistoryResponse(response.data);
        setHasMore(found.length === PAGE_SIZE);
        setLastPage(page);
        // A payment indexed since the last page moves the others along, so this
        // page can repeat some of them. mergeHistory lists each row once.
        setRows((known) => (page === 1 ? found : [...known, ...found]));
      } catch (cause) {
        if (outdated()) return;
        const unavailable =
          axios.isAxiosError(cause) && cause.response?.status === 501;
        setError(unavailable ? "history:unavailable" : "history:loadError");
        if (unavailable) setHasMore(false);
      } finally {
        if (request === generation.current) setLoading(false);
      }
    },
    [account, cancel, network],
  );

  // Before the page is drawn: it must not show the rows of the account before,
  // nor call a list empty that it has not asked for yet.
  useLayoutEffect(() => {
    setRows([]);
    setLastPage(0);
    setHasMore(network !== null);
    setError(network ? null : "history:unavailable");
    setLoading(false);
    void load(1);
    return cancel;
  }, [cancel, load, network]);

  return {
    rows,
    hasMore,
    loading,
    error,
    loadMore: () => void load(lastPage + 1),
  };
}
