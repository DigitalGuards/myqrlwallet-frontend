import { useState, type MouseEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Check, Loader } from "lucide-react";
import { CompactAddressText } from "@/components/UI/QrlAddress";
import { historyStatusKey } from "@/i18n/historyStatusKey";
import { cn } from "@/utils/cn";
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
          <span className="flex items-baseline justify-between gap-3">
            <span className="shrink-0 font-medium">
              {t(received ? "history:received" : "history:sent")}
            </span>
            {/* A long name of a token gives way before the number does. */}
            <span
              className={cn(
                "flex min-w-0 justify-end gap-1 text-right font-numeric font-medium",
                TONE_CLASS[view.amountTone],
              )}
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {view.amount}
              </span>{" "}
              <span className="min-w-[3ch] shrink-[9999] truncate">
                {view.unit}
              </span>
            </span>
          </span>
          <span className="mt-0.5 flex items-center justify-between gap-3 text-sm text-muted-foreground">
            <span className="min-w-0">
              {view.counterparty ? (
                <Trans
                  t={t}
                  i18nKey={received ? "history:from" : "history:to"}
                  components={{
                    address: (
                      <CompactAddressText
                        address={view.counterparty}
                        compactFormat="short"
                      />
                    ),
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
                "flex shrink-0 items-center gap-1.5",
                (unfinished || waited) && TONE_CLASS[view.statusTone],
              )}
            >
              {tx.state === "pending" ? (
                <Loader
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : waited && tx.state === "confirmed" ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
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
