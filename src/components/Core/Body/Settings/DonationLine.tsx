import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { DONATION_ADDRESS } from "@/config/donation";
import { IS_NATIVE_BUILD } from "@/config/runtimeProfile";
import { isDesktop } from "@/desktop/bridge";
import { IS_EMBEDDED_BUILD } from "@/utils/embeddedRuntime";
import { copyToClipboard } from "@/utils/nativeApp";
import { logger } from "@/utils/log";
import { cn } from "@/utils/cn";

/**
 * One plain row like the settings above it: label, the full donation address
 * below, a copy button on the right.
 *
 * Hosted web wallet only. IS_EMBEDDED_BUILD and IS_NATIVE_BUILD are build
 * constants, so the app-embedded document and the desktop renderer build drop
 * this component together with the address. The isDesktop check covers a
 * hosted bundle that runs inside the desktop shell.
 * It stands at the end of the settings page and on no other page.
 */
const DonationRow = ({ className }: { className?: string }) => {
  const { t } = useTranslation("common");
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!(await copyToClipboard(DONATION_ADDRESS))) return;
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 1000);
  };

  return (
    <div
      className={cn(
        "flex items-center gap-3 border-y border-border py-3",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{t("donationAddressLabel")}</p>
        <code
          className="mt-0.5 block break-all font-mono text-xs text-muted-foreground"
          dir="ltr"
        >
          {DONATION_ADDRESS}
        </code>
      </div>
      <button
        type="button"
        className="-mr-2 shrink-0 rounded-sm p-2 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={copied ? t("donationAddressCopied") : t("copyDonationAddress")}
        onClick={() => {
          copy().catch((error: unknown) => {
            logger.error("Failed to copy donation address:", error);
          });
        }}
      >
        {copied ? (
          <Check className="h-4 w-4 text-success" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
      <span aria-live="polite" className="sr-only">
        {copied ? t("donationAddressCopied") : ""}
      </span>
    </div>
  );
};

export default function DonationLine({ className }: { className?: string }) {
  if (IS_EMBEDDED_BUILD || IS_NATIVE_BUILD || isDesktop) return null;
  return <DonationRow className={className} />;
}
