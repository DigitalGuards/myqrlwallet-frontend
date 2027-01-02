import { useState, type MouseEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Check, Loader } from "lucide-react";
import { historyStatusKey } from "@/i18n/historyStatusKey";
import { cn } from "@/utils/cn";
import { addressEndSegments } from "@/utils/formatting/address";
import { historyRowView } from "@/utils/historyRow";
import type { HistoryTone } from "@/utils/historyRow";
import type { HistoryRow } from "@/utils/transactionHistory";
import { AssetCoin } from "./AssetCoin";

const TONE_CLASS: Record<HistoryTone, string> = {
  plain: "text-foreground",
  success: "text-success",
  danger: "text-red-400",
  warning: "text-amber-400",
  muted: "text-muted-foreground",
};

/**
 * The address on one line. Where the line is narrow, its start gives way by
 * whole characters (they wrap out of sight) and its end stays. The mark says
 * so to the browser check for cut text; the card has the whole address.
 */
function RowAddress({ address }: { address: string }) {
  const [start, ...rest] = addressEndSegments(address);
  return (
    <span className="flex min-w-0 font-data" dir="ltr">
      <span
        data-shortened
        className="h-5 min-w-[3ch] overflow-hidden break-all text-right"
      >
        {start}
      </span>
      {rest.map((end) => (
        <span key={end} className="shrink-0">
          ...{end}
        </span>
      ))}
    </span>
  );
}

/** One transaction of the list. It opens the transaction's card. */
export function HistoryRowLink({
  tx,
  search,
  onOpen,
}: {
  tx: HistoryRow;
  /** The address of its card, as the query of this page. */
  search: string;
  onOpen: (link: HTMLElement) => void;
}) {
  const { t } = useTranslation(["history", "common"]);
  const view = historyRowView(tx);
  const received = view.title === "Received";
  // A payment that was waiting when it came on the list says so until the
  // page is left. Any other confirmed row shows its time, like the rest.
  const [waited] = useState(tx.state === "pending");
  const unfinished = tx.state !== "confirmed" && tx.state !== undefined;

  return (
    <li>
      <Link
        to={{ search }}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          onOpen(event.currentTarget);
        }}
        className="flex items-center gap-3.5 rounded-md px-2 py-2.5 transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <AssetCoin view={view} />
        <span className="min-w-0 flex-1">
          {/* An amount that does not fit beside the word goes below it, and a
              token's long name gives way before its number does. */}
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-medium">
              {t(received ? "history:received" : "history:sent")}
            </span>
            <span
              className={cn(
                "ml-auto flex min-w-0 max-w-full gap-1 text-right font-numeric font-medium",
                TONE_CLASS[view.amountTone],
              )}
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {view.amount}
              </span>{" "}
              <span className="min-w-[3ch] max-w-[12ch] shrink-[9999] truncate">
                {view.unit}
              </span>
            </span>
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
            <span className="flex grow basis-28 gap-1">
              {view.counterparty ? (
                <Trans
                  t={t}
                  i18nKey={received ? "history:from" : "history:to"}
                  components={{
                    address: <RowAddress address={view.counterparty} />,
                  }}
                />
              ) : (
                t(
                  received
                    ? "history:unknownSender"
                    : "history:contractCreation",
                )
              )}
            </span>
            <span
              className={cn(
                "ml-auto flex min-w-0 items-center gap-1.5 text-right",
                (unfinished || waited) && TONE_CLASS[view.statusTone],
              )}
            >
              {tx.state === "pending" ? (
                <Loader
                  className="h-3.5 w-3.5 shrink-0 animate-spin"
                  aria-hidden="true"
                />
              ) : waited && tx.state === "confirmed" ? (
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : null}
              {unfinished || waited
                ? t(
                    tx.state === "dropped"
                      ? "history:failed"
                      : historyStatusKey(tx),
                  )
                : (view.clock ?? t("history:unknownTime"))}
            </span>
          </span>
        </span>
      </Link>
      {/* A screen reader takes the words of a link as its name only, so this
          says it when the payment is confirmed. */}
      {waited && (
        <span role="status" className="sr-only">
          {t(historyStatusKey(tx))}
        </span>
      )}
    </li>
  );
}
