import { transferMessage } from "@/i18n/transferMessage";
import { useTranslation } from "react-i18next";
import { describeUnknown } from "@/utils/guards";
import { unsignedQuantity } from "@/utils/transactionHistory";
import { isDesktop, qrlWallet } from "@/desktop/bridge";
import { useStore } from "@/stores/store";
import { quoteFees, type FeeLevel } from "@/stores/qrlStore";
import type { ApprovedFee } from "@/utils/web3/feePolicy";
import { parseUnits } from "@/utils/web3/units";
import { utils } from "@theqrl/web3";
import { cva } from "class-variance-authority";
import { Loader } from "lucide-react";
import { useCallback, useEffect, useState, useRef } from "react";
import { getOptimalGasFee } from "@/utils/formatting";
import { cn } from "@/utils/cn";

const FEE_DISPLAY = {
  low:    { labelKey: "transfer:slow" },
  medium: { labelKey: "transfer:medium" },
  high:   { labelKey: "transfer:fast" },
} as const;

/**
 * The Transfer form's own amount rules: its `amount` pattern and its decimals
 * check. The fee is quoted only for an amount that passes both: since
 * @theqrl/web3 2.0.0, toPlanck throws on a partial entry such as "." and on
 * more than 18 decimals, and the fee row showed the validator's raw text.
 */
const AMOUNT_PATTERN = /^\d*\.?\d+$/;
const QUANTA_DECIMALS = 18;

function isQuotableAmount(value: string): boolean {
  if (!AMOUNT_PATTERN.test(value)) return false;
  try {
    parseUnits(value, QUANTA_DECIMALS);
    return true;
  } catch {
    return false;
  }
}

type GasFeeNoticeProps = {
  from: string;
  to: string;
  value: string;
  isSubmitting: boolean;
  feeLevel: FeeLevel;
  onFeeLevelChange: (level: FeeLevel) => void;
  /**
   * The quote behind the figure on screen, with the gas limit it was computed
   * with. The send passes both back, so signing can neither use a more
   * expensive price nor quietly grow the gas side of the same product.
   */
  onQuote?: (approved: ApprovedFee | null) => void;
};

const gasFeeNoticeClasses = cva(
  "mt-4 flex flex-col gap-3 rounded-md border border-border bg-muted/30 px-4 py-3.5",
  {
    variants: {
      isSubmitting: {
        true: ["opacity-50"],
        false: ["opacity-100"],
      },
    },
    defaultVariants: {
      isSubmitting: false,
    },
  }
);

export const GasFeeNotice = ({
  from,
  to,
  value,
  isSubmitting,
  feeLevel,
  onFeeLevelChange,
  onQuote,
}: GasFeeNoticeProps) => {
  const { t } = useTranslation(["transfer", "common", "settings"]);
  const { qrlStore } = useStore();
  const { qrlInstance } = qrlStore;
  const hasValuesForGasCalculation = !!from && !!to && isQuotableAmount(value);

  const [gasFee, setGasFee] = useState({
    estimatedGas: "",
    isLoading: true,
    error: "",
  });

  // Kept in a ref so a new callback identity does not re-run the quote.
  const onQuoteRef = useRef(onQuote);
  useEffect(() => {
    onQuoteRef.current = onQuote;
  }, [onQuote]);

  const fetchGasFee = useCallback(async (isCancelled: () => boolean) => {
    setGasFee(prev => ({ ...prev, isLoading: true, error: "" }));
    onQuoteRef.current?.(null);
    try {
      const valuePlanck = utils.toPlanck(value, "quanta");
      if (isDesktop) {
        const built = await qrlWallet().buildTransaction({
          from,
          to,
          value: valuePlanck,
          feeLevel,
        });
        if (isCancelled()) return;
        const gasLimit = unsignedQuantity(built.gas);
        const maxFeePerGas = unsignedQuantity(built.maxFeePerGas);
        const maxPriorityFeePerGas = unsignedQuantity(built.maxPriorityFeePerGas);
        if (gasLimit === null || maxFeePerGas === null || maxPriorityFeePerGas === null) {
          throw new Error("Invalid gas estimate");
        }
        const estimatedGasRaw = utils.fromPlanck(gasLimit * maxFeePerGas, "quanta");
        const estimatedGas = getOptimalGasFee(estimatedGasRaw);
        setGasFee(prev => ({ ...prev, estimatedGas, error: "", isLoading: false }));
        onQuoteRef.current?.({
          quote: { maxFeePerGas, maxPriorityFeePerGas },
          gasLimit,
        });
        return;
      }
      const transaction = {
        from,
        to,
        value: valuePlanck,
      };
      if (!qrlInstance) throw new Error("Wallet not connected");
      const [estimate, fees] = await Promise.all([
        qrlInstance.estimateGas(transaction),
        quoteFees(qrlInstance, feeLevel),
      ]);
      if (isCancelled()) return;
      const estimatedTransactionGas = unsignedQuantity(estimate);
      if (estimatedTransactionGas === null) throw new Error("Invalid gas estimate");
      // Quote what the send is expected to cost at the current base fee;
      // maxFeePerGas is only a ceiling and its unused part is refunded.
      const estimatedGasRaw = utils.fromPlanck(
        estimatedTransactionGas * fees.expectedFeePerGas,
        "quanta"
      );
      const estimatedGas = getOptimalGasFee(estimatedGasRaw);
      setGasFee(prev => ({ ...prev, estimatedGas, error: "", isLoading: false }));
      onQuoteRef.current?.({
        quote: fees,
        gasLimit: estimatedTransactionGas,
      });
    } catch (error) {
      if (isCancelled()) return;
      onQuoteRef.current?.(null);
      setGasFee(prev => ({ ...prev, error: error instanceof Error ? error.toString() : describeUnknown(error), isLoading: false }));
    }
  }, [from, to, value, qrlInstance, feeLevel]);

  useEffect(() => {
    if (!hasValuesForGasCalculation) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetchGasFee(() => cancelled);
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fetchGasFee, hasValuesForGasCalculation]);

  return (
    <div className={gasFeeNoticeClasses({ isSubmitting })}>
        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span className="font-medium">{t("transfer:networkFee")}</span>
          {!hasValuesForGasCalculation ? (
            <span className="text-xs text-muted-foreground/70 [:root[data-theme=light]_&]:text-muted-foreground">
              {t("transfer:estimateHint")}
            </span>
          ) : gasFee.isLoading ? (
            <span className="flex items-center gap-2">
              <Loader className="h-4 w-4 animate-spin" />
              {t("transfer:estimating")}
            </span>
          ) : gasFee.error ? (
            <span className="text-destructive">{transferMessage(gasFee.error, t)}</span>
          ) : (
            <span className="font-numeric text-foreground">≈ {gasFee.estimatedGas}</span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {(["low", "medium", "high"] as const).map((level) => {
            const active = feeLevel === level;
            return (
              <button
                key={level}
                type="button"
                onClick={() => { onFeeLevelChange(level); }}
                disabled={isSubmitting}
                aria-pressed={active}
                className={cn(
                  "rounded-sm border py-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  active
                    ? "border-secondary bg-secondary/10 text-secondary"
                    : "border-input bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {t(FEE_DISPLAY[level].labelKey)}
              </button>
            );
          })}
        </div>
    </div>
  );
};
