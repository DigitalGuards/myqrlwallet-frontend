import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import type { BlockchainSelection } from "@/utils/storage/storage";
import { useTransactionHistory } from "@/hooks/useTransactionHistory";
import { parseHistoryResponse } from "@/utils/transactionHistory";
import type { HistoryRow } from "@/utils/transactionHistory";
import { useState, useEffect, useRef } from "react";
import { observer } from "mobx-react-lite";
import axios from "axios";
import { SERVER_URL } from "@/config";
import { historyNetwork } from "@/config/runtimeProfile";
import { historyRowKey, sentRowKey } from "@/utils/historyRow";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../../../UI/Dialog";
import { Button } from "../../../../UI/Button";
import { getExplorerAddressUrl } from "@/config";
import { openExternalUrl } from "@/utils/nativeApp";
import { TransactionHistoryRow } from "./TransactionHistoryRow";

interface HistoryWindowProps {
  accountAddress: string;
  blockchain: BlockchainSelection;
  /** A payment that was just sent. The window opens with its details. */
  sentHash?: string | null;
  onClose: () => void;
}

interface TransactionHistoryPopupProps extends HistoryWindowProps {
  isOpen: boolean;
}

/** Each opening is a new window, so nothing of the last one shows in it. */
export function TransactionHistoryPopup({
  isOpen,
  ...props
}: TransactionHistoryPopupProps) {
  return isOpen ? <HistoryWindow {...props} /> : null;
}

const HistoryWindow = observer(
  ({
    accountAddress,
    blockchain,
    sentHash = null,
    onClose,
  }: HistoryWindowProps) => {
    const { t } = useTranslation(["history", "common"]);
    const [openRow, setOpenRow] = useState(
      sentHash === null ? null : sentRowKey(sentHash),
    );
    const [backendTransactions, setTransactions] = useState<HistoryRow[]>([]);
    const contentRef = useRef<HTMLDivElement>(null);
    const openerRef = useRef<HTMLElement | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<ParseKeys<["history", "common"]> | null>(
      null,
    );
    const network = historyNetwork(blockchain);
    const { transactions, storageUnavailable } = useTransactionHistory(
      blockchain,
      accountAddress,
      backendTransactions,
    );

    useEffect(() => {
      const controller = new AbortController();
      setTransactions([]);
      setError(null);
      if (!accountAddress) {
        setLoading(false);
        return () => {
          controller.abort();
        };
      }
      if (!network) {
        setLoading(false);
        setError("history:unavailable");
        return () => {
          controller.abort();
        };
      }
      setLoading(true);
      void (async () => {
        try {
          const response = await axios.post<unknown>(
            `${SERVER_URL}/tx-history`,
            {
              network,
              address: accountAddress,
              page: 1,
              limit: 5,
            },
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          setTransactions(parseHistoryResponse(response.data));
        } catch (cause) {
          if (controller.signal.aborted) return;
          const unavailable =
            axios.isAxiosError(cause) && cause.response?.status === 501;
          setError(unavailable ? "history:unavailable" : "history:loadError");
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      })();
      return () => {
        controller.abort();
      };
    }, [accountAddress, network]);

    // Empty on a network without an explorer, which hides "view all".
    const explorerUrl = getExplorerAddressUrl(accountAddress, blockchain);
    const viewAllTransactions = () => {
      openExternalUrl(explorerUrl);
      onClose();
    };

    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent
          ref={contentRef}
          onOpenAutoFocus={(event) => {
            // Remember the opening control so Escape and back return focus to
            // it, then start on the dialog itself so no row shows a ring.
            event.preventDefault();
            openerRef.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
            contentRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            openerRef.current?.focus();
            openerRef.current = null;
          }}
          className="max-h-[85dvh] focus:outline-none focus-visible:outline-none w-[calc(100%-2rem)] max-w-md gap-0 overflow-y-auto rounded-lg p-4 sm:p-5"
        >
          <DialogTitle className="pr-8 text-xl font-bold">
            {t("history:title")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("history:description")}
          </DialogDescription>

          {storageUnavailable && (
            <p role="alert" className="mt-3 text-sm text-red-400">
              {t("history:storageError")}
            </p>
          )}
          {error && (
            <div role="alert" className="mt-3 text-sm text-red-400">
              {t(error)}
            </div>
          )}
          {loading && transactions.length === 0 ? (
            <div className="py-8 text-center text-muted-foreground">
              {t("common:loading")}
            </div>
          ) : transactions.length === 0 && !error ? (
            <div className="py-8 text-center text-muted-foreground">
              {t("history:empty")}
            </div>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {transactions.map((tx) => {
                const key = historyRowKey(tx);
                const open = key === openRow;
                return (
                  <TransactionHistoryRow
                    key={tx.ID}
                    tx={tx}
                    blockchain={blockchain}
                    open={open}
                    onToggle={() => {
                      setOpenRow(open ? null : key);
                    }}
                  />
                );
              })}
            </ul>
          )}

          {explorerUrl && (
            <div className="mt-4 flex justify-center">
              <Button variant="outline" onClick={viewAllTransactions}>
                {t("history:viewAll")}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    );
  },
);
