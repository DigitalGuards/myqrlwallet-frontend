import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import { DONATION_ADDRESS } from "@/config/donation";
import { IS_NATIVE_BUILD } from "@/config/runtimeProfile";
import { isDesktop } from "@/desktop/bridge";
import { IS_EMBEDDED_BUILD } from "@/utils/embeddedRuntime";
import { copyToClipboard } from "@/utils/nativeApp";
import { logger } from "@/utils/log";
import { cn } from "@/utils/cn";

/**
 * One plain row: label, the full donation address, a copy button.
 *
 * Hosted web wallet only. IS_EMBEDDED_BUILD and IS_NATIVE_BUILD are build
 * constants, so the app-embedded document and the desktop renderer build drop
 * this component together with the address. The isDesktop check covers a
 * hosted bundle that runs inside the desktop shell.
 * Placed at the end of the page content in Layout, above the footer links bar.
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
        "flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 text-xs md:text-sm text-muted-foreground",
        className,
      )}
    >
      <span>{t("donationAddressLabel")}</span>
      <code className="font-mono break-all text-center">{DONATION_ADDRESS}</code>
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded-sm p-1 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        aria-label={copied ? t("donationAddressCopied") : t("copyDonationAddress")}
        onClick={() => {
          copy().catch((error: unknown) => {
            logger.error("Failed to copy donation address:", error);
          });
        }}
      >
        <Copy size={14} aria-hidden="true" />
        <span aria-live="polite" className="min-w-[3.5rem] text-left">
          {copied ? t("copied") : ""}
        </span>
      </button>
    </div>
  );
};

export default function DonationLine({ className }: { className?: string }) {
  if (IS_EMBEDDED_BUILD || IS_NATIVE_BUILD || isDesktop) return null;
  return <DonationRow className={className} />;
}
