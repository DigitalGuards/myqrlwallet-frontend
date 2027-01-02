import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/UI/Button";
import { Card, CardContent } from "@/components/UI/Card";
import { QrlAddress } from "@/components/UI/QrlAddress";
import { getExplorerBlockUrl, getExplorerTxUrl } from "@/config";
import { NATIVE_TOKEN } from "@/constants";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { transactionTitleKey } from "@/i18n/historyStatusKey";
import { historyRowView } from "@/utils/historyRow";
import type { BlockchainSelection } from "@/utils/storage/storage";
import type { HistoryRow } from "@/utils/transactionHistory";

function StateIcon({ state }: { state: HistoryRow["state"] }) {
  switch (state) {
    case "pending":
      return (
        <Loader
          className="h-5 w-5 shrink-0 animate-spin text-primary"
          aria-hidden="true"
        />
      );
    case "confirmed":
      return (
        <CheckCircle2
          className="h-5 w-5 shrink-0 text-success"
          aria-hidden="true"
        />
      );
    case "failed":
    case "dropped":
      return (
        <XCircle
          className="h-5 w-5 shrink-0 text-destructive"
          aria-hidden="true"
        />
      );
    default:
      return null;
  }
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <dt>{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

const VALUE = "font-numeric font-bold text-secondary [overflow-wrap:anywhere]";
const HASH =
  "min-w-0 flex-1 break-all font-data text-sm font-medium leading-relaxed text-secondary";

/** A value that opens the explorer, or plain text on a network without one. */
function ExplorerValue({
  href,
  name,
  className,
  children,
}: {
  href: string;
  name?: string;
  className: string;
  children: string;
}) {
  if (!href) return <span className={className}>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={name}
      className="flex min-w-0 items-center gap-2 rounded-sm text-secondary hover:text-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className={className}>{children}</span>
      <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
    </a>
  );
}

function CopyValue({
  name,
  copied,
  onCopy,
}: {
  name: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={name}
      onClick={onCopy}
      className="shrink-0 text-secondary hover:text-secondary/80"
    >
      {copied ? (
        <Check className="h-4 w-4 text-success" aria-hidden="true" />
      ) : (
        <Copy className="h-4 w-4" aria-hidden="true" />
      )}
    </Button>
  );
}

/** The title of the page while a card is open. It changes with the payment. */
export function TransactionCardTitle({ tx }: { tx: HistoryRow }) {
  const { t } = useTranslation(["transfer", "history"]);
  return (
    <span className="flex items-center gap-2" aria-live="polite">
      <StateIcon state={tx.state} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {t(transactionTitleKey(tx))}
      </span>
    </span>
  );
}

/**
 * One transaction in full. It waits with a payment that has no block yet, and
 * turns into the completed one by itself.
 */
export function TransactionCard({
  tx,
  blockchain,
}: {
  tx: HistoryRow;
  blockchain: BlockchainSelection;
}) {
  const { t } = useTranslation(["transfer", "history", "common"]);
  const { copiedItem, copyToClipboard } = useCopyToClipboard<
    "address" | "hash" | "blockHash"
  >();
  const view = historyRowView(tx);
  const { block, blockHash, counterparty } = view;
  const received = view.title === "Received";

  return (
    <Card className="w-full min-w-0">
      <CardContent className="space-y-6 pt-6">
        {tx.state === "pending" && (
          <p className="text-muted-foreground">{t("transfer:broadcast")}</p>
        )}
        <dl className="space-y-6">
          {tx.state === undefined && (
            <Field label={t("history:status")}>{t("history:unknown")}</Field>
          )}
          <Field label={t("transfer:amount")}>
            <span className={VALUE}>
              {view.exactAmount} {view.unit}
            </span>
          </Field>
          <Field label={t(received ? "transfer:from" : "transfer:recipient")}>
            {counterparty ? (
              <span className="flex min-w-0 items-center gap-2">
                <QrlAddress
                  address={counterparty}
                  mode="full"
                  className="flex-1 text-secondary"
                  addressClassName="text-sm font-medium leading-relaxed"
                />
                <CopyValue
                  name={t(
                    copiedItem === "address"
                      ? "common:addressCopied"
                      : "common:copyAddress",
                  )}
                  copied={copiedItem === "address"}
                  onCopy={() => {
                    void copyToClipboard(counterparty, "address");
                  }}
                />
              </span>
            ) : (
              t(received ? "history:unknownSender" : "history:contractCreation")
            )}
          </Field>
          <Field label={t("transfer:completedHash")}>
            <span className="flex min-w-0 items-center gap-2">
              <ExplorerValue
                href={getExplorerTxUrl(view.hash, blockchain)}
                name={t("transfer:viewTransaction", { hash: view.hash })}
                className={HASH}
              >
                {view.hash}
              </ExplorerValue>
              <CopyValue
                name={t(
                  copiedItem === "hash"
                    ? "transfer:hashCopied"
                    : "transfer:copyHash",
                )}
                copied={copiedItem === "hash"}
                onCopy={() => {
                  void copyToClipboard(view.hash, "hash");
                }}
              />
            </span>
          </Field>
          {blockHash && (
            <Field label={t("transfer:blockHash")}>
              <span className="flex min-w-0 items-center gap-2">
                <span className={HASH}>{blockHash}</span>
                <CopyValue
                  name={t(
                    copiedItem === "blockHash"
                      ? "transfer:blockCopied"
                      : "transfer:copyBlock",
                  )}
                  copied={copiedItem === "blockHash"}
                  onCopy={() => {
                    void copyToClipboard(blockHash, "blockHash");
                  }}
                />
              </span>
            </Field>
          )}
          {block && (
            <Field label={t("transfer:blockNumber")}>
              <ExplorerValue
                href={getExplorerBlockUrl(block, blockchain)}
                className={VALUE}
              >
                {block}
              </ExplorerValue>
            </Field>
          )}
          {view.fee && (
            <Field label={t("transfer:networkFee")}>
              <span className={VALUE}>
                {view.fee} {NATIVE_TOKEN.symbol}
              </span>
            </Field>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}
