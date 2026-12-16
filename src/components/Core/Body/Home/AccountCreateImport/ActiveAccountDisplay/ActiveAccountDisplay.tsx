import { logger } from "@/utils/log";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "../../../../../../stores/store";
import { observer } from "mobx-react-lite";
import { Copy, Check, Maximize2, RefreshCw } from "lucide-react";
import { formatBalance } from "@/utils/formatting";
import { copyToClipboard } from "@/utils/nativeApp";
import { SlotBalance } from "./SlotBalance";
import { CompactAddressText } from "@/components/UI/QrlAddress";
import { showFullLabelClass } from "./showFullLabel";

export const ActiveAccountDisplay = observer(
  ({ onShowAddress }: { onShowAddress: () => void }) => {
    const { t } = useTranslation("common");
    const { qrlStore } = useStore();
    const {
      activeAccount,
      activeAccountBalance,
      activeAccountBalanceUsd,
      qrlPrice,
      qrlPriceChange24h,
      showsFiatValue,
    } = qrlStore;
    const { accountAddress } = activeAccount;
    const [copiedItem, setCopiedItem] = useState<"balance" | "address" | null>(
      null,
    );
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [refreshSuccess, setRefreshSuccess] = useState(false);
    const [isSlotSpinning, setIsSlotSpinning] = useState(false);

    const handleCopy = async (text: unknown, type: "balance" | "address") => {
      const success = await copyToClipboard(text);
      if (success) {
        setCopiedItem(type);
        setTimeout(() => {
          setCopiedItem(null);
        }, 1500);
      }
    };

    const refreshBalance = async () => {
      setIsRefreshing(true);
      setIsSlotSpinning(true);
      try {
        await qrlStore.fetchAccounts();
        qrlStore.fetchQrlPrice().catch((error: unknown) => {
          logger.error("Failed to refresh QRL price:", error);
        });
      } finally {
        setIsRefreshing(false);
        // Let the slot animation finish its cascade before clearing
        setTimeout(() => {
          setIsSlotSpinning(false);
        }, 1200);
        setRefreshSuccess(true);
        setTimeout(() => {
          setRefreshSuccess(false);
        }, 1500);
      }
    };

    return (
      <div className="flex flex-col">
        <div className="flex justify-center text-2xl md:text-3xl font-semibold text-foreground group font-numeric">
          {/* The icons hang off the number via absolute positioning so the
            number itself is what gets centered; putting them in the flex
            row would shift the number left of the Quanta/fiat lines. */}
          <div className="relative">
            <div
              className="cursor-pointer"
              onClick={() => {
                handleCopy(activeAccountBalance, "balance").catch(
                  (error: unknown) => {
                    logger.error("Failed to copy balance:", error);
                  },
                );
              }}
            >
              <SlotBalance
                value={formatBalance(activeAccountBalance)}
                spinning={isSlotSpinning}
              />
            </div>
            <div className="absolute left-full top-1/2 -translate-y-1/2 ml-2 flex items-center gap-1">
              {copiedItem === "balance" ? (
                <Check className="w-4 h-4 text-success" />
              ) : (
                <Copy
                  className="w-4 h-4 cursor-pointer text-muted-foreground transition-colors group-hover:text-foreground"
                  onClick={() => {
                    handleCopy(activeAccountBalance, "balance").catch(
                      (error: unknown) => {
                        logger.error("Failed to copy balance:", error);
                      },
                    );
                  }}
                />
              )}
              <button
                className="p-1 rounded-full hover:bg-foreground/10 flex items-center justify-center transition-colors"
                onClick={() => {
                  refreshBalance().catch((error: unknown) => {
                    logger.error("Failed to refresh account balances:", error);
                  });
                }}
                disabled={isRefreshing || refreshSuccess}
              >
                {refreshSuccess ? (
                  <Check className="w-4 h-4 text-success" />
                ) : isRefreshing ? (
                  <RefreshCw className="w-4 h-4 text-foreground animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4 text-muted-foreground" />
                )}
              </button>
            </div>
          </div>
        </div>
        <div className="flex justify-center mt-0.5">
          <span className="font-numeric text-sm font-medium text-muted-foreground">
            Quanta
          </span>
        </div>
        {showsFiatValue && qrlPrice > 0 && (
          <div className="flex items-center justify-center gap-2 text-sm mt-1 font-numeric">
            <span className="text-muted-foreground">
              ≈ $
              {activeAccountBalanceUsd.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
            {qrlPriceChange24h !== 0 && (
              <span
                className={
                  qrlPriceChange24h > 0 ? "text-success" : "text-red-400"
                }
              >
                {qrlPriceChange24h > 0 ? "▲" : "▼"}{" "}
                {qrlPriceChange24h > 0 ? "+" : ""}
                {qrlPriceChange24h.toFixed(2)}%
              </span>
            )}
          </div>
        )}
        <div className="flex justify-center mt-2">
          <div className="active-account-address inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-identity-accent/20 bg-black/25 text-[clamp(0.65rem,2.5vw,0.8125rem)]">
            <button
              type="button"
              className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 px-2.5 py-1 text-identity-accent transition-colors hover:bg-identity-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-label={t("qrlAddress", { address: accountAddress })}
              title={
                copiedItem === "address" ? t("addressCopied") : t("copyAddress")
              }
              onClick={() => {
                handleCopy(accountAddress, "address").catch(
                  (error: unknown) => {
                    logger.error("Failed to copy address:", error);
                  },
                );
              }}
            >
              {/* First and last part only, so the chip stays on one line on a
                  narrow phone. Show full opens the whole address. */}
              <CompactAddressText
                address={accountAddress}
                compactFormat="short"
              />
              {copiedItem === "address" ? (
                <Check
                  className="h-3.5 w-3.5 shrink-0 text-success"
                  aria-hidden="true"
                />
              ) : (
                <Copy
                  className="h-3.5 w-3.5 shrink-0 text-identity-accent/70"
                  aria-hidden="true"
                />
              )}
            </button>
            <span
              className="w-px self-stretch bg-identity-accent/20"
              aria-hidden="true"
            />
            <button
              type="button"
              aria-label={t("showFull")}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-identity-accent/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={onShowAddress}
            >
              <Maximize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {/* The word hides on a phone too narrow for it beside the
                  address, leaving the icon; aria-label keeps the name. */}
              <span className={showFullLabelClass(t("showFull"))}>
                {t("showFull")}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  },
);
