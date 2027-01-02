import { useLayoutEffect, useRef } from "react";
import { observer } from "mobx-react-lite";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { AccountPending } from "@/components/Core/Body/AccountPending/AccountPending";
import { RouteBack } from "@/components/Core/Layout/PageBack";
import { PageShell } from "@/components/Core/Layout/PageShell";
import { Button } from "@/components/UI/Button";
import { Card } from "@/components/UI/Card";
import { Skeleton } from "@/components/UI/skeleton";
import { getExplorerAddressUrl } from "@/config";
import { historyNetwork } from "@/config/runtimeProfile";
import { useTransactionHistory } from "@/hooks/useTransactionHistory";
import { ROUTES } from "@/router/routes";
import { useStore } from "@/stores/store";
import { historyDays, historyRowKey, historyRowView } from "@/utils/historyRow";
import { openExternalUrl } from "@/utils/nativeApp";
import { scrollToTop } from "@/utils/scrollToTop";
import { HistoryRowLink } from "./HistoryRowLink";
import { TransactionCard, TransactionCardTitle } from "./TransactionCard";
import { useExplorerHistory } from "./useExplorerHistory";

/** Names the transaction whose card is open, so Back returns to the list. */
const TX_PARAM = "tx";

function LoadingRows() {
  return (
    <div className="space-y-5 px-2 py-4" aria-hidden="true">
      {["first", "second", "third"].map((row) => (
        <div key={row} className="flex items-center gap-3.5">
          <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

const TransactionHistory = observer(function TransactionHistory() {
  const { t } = useTranslation(["history", "common"]);
  const { qrlStore } = useStore();
  const { accountPending } = qrlStore;
  const { accountAddress } = qrlStore.activeAccount;
  const { blockchain } = qrlStore.qrlConnection;
  const explorer = useExplorerHistory(
    historyNetwork(blockchain),
    accountAddress,
  );
  const { transactions, storageUnavailable } = useTransactionHistory(
    blockchain,
    accountAddress,
    explorer.rows,
    explorer.hasMore,
  );

  const loading = explorer.loading || accountPending === "loading";

  const [searchParams, setSearchParams] = useSearchParams();
  const openKey = searchParams.get(TX_PARAM);
  const card =
    openKey === null
      ? undefined
      : transactions.find((tx) => historyRowKey(tx) === openKey);
  const showsCard = card !== undefined;

  // The card opens at its top, and the list comes back where it was left. It
  // stays on the page meanwhile, so its rows and its length are the same.
  // This runs as the effect and not as its cleanup: while React changes the
  // page, it gives the focus back to the element that had it, here Back.
  const leftAt = useRef<{ link: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    scrollToTop();
    if (showsCard || !leftAt.current?.link.isConnected) return;
    const { link, top } = leftAt.current;
    const root = document.getElementById("root");
    if (root) root.scrollTop = top;
    link.focus({ preventScroll: true });
  }, [showsCard]);

  // Empty on a network without an explorer, which hides "view all".
  const explorerUrl = accountAddress
    ? getExplorerAddressUrl(accountAddress, blockchain)
    : "";

  const loadMore = () => {
    // An address that names a row which is not listed shows the list. The row
    // must not open its card later, when its page is loaded.
    if (openKey !== null) setSearchParams({}, { replace: true });
    explorer.loadMore();
  };

  return (
    <PageShell
      title={card ? <TransactionCardTitle tx={card} /> : t("history:pageTitle")}
      subtitle={
        card
          ? (historyRowView(card).time ?? t("history:unknownTime"))
          : undefined
      }
      seoTitle={t("history:pageTitle")}
      back={
        <RouteBack
          route={ROUTES.TRANSACTION_HISTORY}
          {...(card ? { fallback: ROUTES.TRANSACTION_HISTORY } : {})}
        />
      }
    >
      <div hidden={showsCard}>
        {storageUnavailable && (
          <p role="alert" className="mb-4 text-sm text-red-400">
            {t("history:storageError")}
          </p>
        )}
        {explorer.error && (
          <p role="alert" className="mb-4 text-sm text-red-400">
            {t(explorer.error)}
          </p>
        )}
        {accountPending === "unreachable" && (
          <AccountPending state={accountPending} />
        )}
        {/* Without a row, a failure has its message and no empty list. */}
        {(transactions.length > 0 ||
          !(explorer.error || accountPending === "unreachable")) && (
          <Card
            className="px-3 py-4 max-[359px]:px-2 sm:px-4"
            aria-busy={loading}
          >
            {transactions.length > 0 ? (
              <div className="space-y-5">
                {historyDays(transactions).map(({ day, rows }) => (
                  <section key={day ?? "unknown"}>
                    <h2 className="px-2 pb-1 text-sm text-muted-foreground">
                      {day ?? t("history:unknownTime")}
                    </h2>
                    <ul>
                      {rows.map((tx) => {
                        const key = historyRowKey(tx);
                        return (
                          <HistoryRowLink
                            key={key}
                            tx={tx}
                            search={`?${new URLSearchParams({ [TX_PARAM]: key }).toString()}`}
                            onOpen={(link) => {
                              leftAt.current = {
                                link,
                                top:
                                  document.getElementById("root")?.scrollTop ??
                                  0,
                              };
                            }}
                          />
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            ) : loading ? (
              <>
                <p role="status" className="sr-only">
                  {t("common:loading")}
                </p>
                <LoadingRows />
              </>
            ) : (
              <p className="py-10 text-center text-muted-foreground">
                {t("history:empty")}
              </p>
            )}
          </Card>
        )}
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {explorer.hasMore && (transactions.length > 0 || explorer.error) && (
            <Button
              type="button"
              variant="outline"
              disabled={explorer.loading}
              onClick={loadMore}
            >
              {t(
                explorer.loading
                  ? "common:loading"
                  : explorer.error
                    ? "history:retry"
                    : "history:loadMore",
              )}
            </Button>
          )}
          {explorerUrl && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                openExternalUrl(explorerUrl);
              }}
            >
              {t("history:viewAll")}
            </Button>
          )}
        </div>
      </div>
      {card && <TransactionCard tx={card} blockchain={blockchain} />}
    </PageShell>
  );
});

export default TransactionHistory;
