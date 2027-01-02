import { useId } from "react";
import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Check, ChevronDown, Copy, ExternalLink, Loader } from "lucide-react";
import { Button } from "@/components/UI/Button";
import { CompactAddressText } from "@/components/UI/QrlAddress";
import { getExplorerTxUrl } from "@/config";
import { NATIVE_TOKEN } from "@/constants";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { historyStatusKey } from "@/i18n/historyStatusKey";
import { historyRowView } from "@/utils/historyRow";
import type { HistoryTone } from "@/utils/historyRow";
import { openExternalUrl } from "@/utils/nativeApp";
import type { BlockchainSelection } from "@/utils/storage/storage";
import type { HistoryRow } from "@/utils/transactionHistory";

const TONE_CLASS: Record<HistoryTone, string> = {
  success: "text-success",
  danger: "text-red-400",
  warning: "text-amber-400",
  muted: "text-muted-foreground",
};

/** Each line sizes its own label, so a long one leaves the others their room. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-numeric [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

/** One transaction of the history window. It folds open to its details. */
export function TransactionHistoryRow({
  tx,
  blockchain,
  open,
  onToggle,
}: {
  tx: HistoryRow;
  blockchain: BlockchainSelection;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation(["history", "transfer"]);
  const { copiedItem, copyToClipboard } = useCopyToClipboard<"hash">();
  const detailsId = useId();
  const view = historyRowView(tx);
  const received = view.title === "Received";
  const pending = tx.state === "pending";
  const status = t(historyStatusKey(tx));
  // Empty on a network without an explorer, which hides the link.
  const txUrl = getExplorerTxUrl(tx.TxHash, blockchain);

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={onToggle}
        className="block w-full rounded-md px-1 py-3 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex items-baseline justify-between gap-3 text-sm">
          <span className="shrink-0 font-medium">
            {t(received ? "history:received" : "history:sent")}
          </span>
          {/* A token names its own unit, so this text may need several lines. */}
          <span
            className={`min-w-0 text-right font-numeric [overflow-wrap:anywhere] ${TONE_CLASS[view.amountTone]}`}
          >
            {view.amount} {view.unit}
          </span>
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span className="min-w-0">
            {view.counterparty ? (
              <Trans
                t={t}
                i18nKey={received ? "history:from" : "history:to"}
                components={{
                  address: <CompactAddressText address={view.counterparty} />,
                }}
              />
            ) : (
              t(received ? "history:unknownSender" : "history:contractCreation")
            )}
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </span>
        <span className="mt-1 flex items-center justify-between gap-3 text-xs">
          <span
            className={`flex min-w-0 items-center gap-1.5 ${TONE_CLASS[view.statusTone]}`}
          >
            {pending && (
              <Loader
                className="h-3 w-3 shrink-0 animate-spin"
                aria-hidden="true"
              />
            )}
            {tx.state === "confirmed" && (
              <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            {status}
          </span>
          <span className="shrink-0 text-muted-foreground">
            {view.time === "Unknown time"
              ? t("history:unknownTime")
              : view.time}
          </span>
        </span>
      </button>
      {open && (
        <div id={detailsId} className="px-1 pb-4 pt-1 text-sm">
          <dl className="space-y-2">
            {view.exactAmount && (
              <Detail label={t("history:amount")}>
                {view.exactAmount} {view.unit}
              </Detail>
            )}
            <Detail label={t("history:block")}>
              {view.block ??
                t(pending ? "history:nextBlock" : "history:unknown")}
            </Detail>
            {view.fee && (
              <Detail label={t("transfer:networkFee")}>
                {view.fee} {NATIVE_TOKEN.symbol}
              </Detail>
            )}
            <div className="flex items-center justify-between gap-6">
              <dt className="shrink-0 text-muted-foreground">
                {t("history:hash")}
              </dt>
              <dd className="flex min-w-0 items-center gap-1 font-data text-xs min-[360px]:text-sm">
                <span className="truncate" title={view.hash}>
                  {view.hash.slice(0, 10)}...{view.hash.slice(-8)}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0"
                  aria-label={t(
                    copiedItem === "hash"
                      ? "transfer:hashCopied"
                      : "transfer:copyHash",
                  )}
                  onClick={() => {
                    void copyToClipboard(view.hash, "hash");
                  }}
                >
                  {copiedItem === "hash" ? (
                    <Check
                      className="h-3.5 w-3.5 text-success"
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </Button>
              </dd>
            </div>
          </dl>
          {txUrl && (
            <button
              type="button"
              onClick={() => {
                openExternalUrl(txUrl);
              }}
              className="mt-2 inline-flex items-center gap-1.5 rounded-sm text-left text-secondary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("history:view")}
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
          )}
          {/* Says it when a pending payment is confirmed. A screen reader
              takes the words inside the button above as its name only. */}
          <p role="status" className="sr-only">
            {status}
          </p>
        </div>
      )}
    </li>
  );
}
