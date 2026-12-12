import { useTranslation } from "react-i18next";
import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { cn } from "@/utils/cn";
import {
  formatAddressFingerprint,
  splitAddressGroups,
} from "@/utils/formatting/address";
import { copyToClipboard } from "@/utils/nativeApp";
import { logError } from "@/utils/log";

/**
 * Ghost icon-button styling. Kept local so this component stays free of the
 * utils barrel that Button pulls in through the router.
 */
const ICON_BUTTON_CLASS =
  "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export interface AddressDisclosureProps {
  address: string;
  alwaysExpanded?: boolean;
  className?: string;
  fingerprintClassName?: string;
  fullAddressClassName?: string;
}

/**
 * Address display with raw-copy and optional progressive reveal for narrow
 * surfaces. Set alwaysExpanded when the user has already asked for the full
 * address (e.g. Receive popup) so it renders immediately with no extra toggle.
 */
export function AddressDisclosure({
  address,
  alwaysExpanded = false,
  className,
  fingerprintClassName,
  fullAddressClassName,
}: AddressDisclosureProps) {
  const { t } = useTranslation("common");
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const fullAddressId = useId();
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(
    () => () => {
      clearTimeout(resetTimerRef.current);
    },
    [],
  );

  const onCopy = async () => {
    const success = await copyToClipboard(address);
    if (!success) {
      setCopied(false);
      return;
    }
    setCopied(true);
    clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setCopied(false);
    }, 1500);
  };

  const { prefix, groups } = splitAddressGroups(address);
  const revealedParts = prefix ? [prefix, ...groups] : groups;

  const fullAddressBox = (
    <div
      id={fullAddressId}
      data-testid="address-disclosure-full"
      className={cn(
        "min-w-0 max-w-full rounded-md border border-border bg-background/50 p-2",
        alwaysExpanded ? "p-3" : "mt-2",
      )}
    >
      <span
        className={cn(
          "inline-block min-w-0 max-w-full font-data text-xs leading-relaxed break-words [overflow-wrap:anywhere]",
          fullAddressClassName,
        )}
        data-testid="address-disclosure-full-text"
        title={address}
      >
        {/*
          Groups are spaced with margins, so
          the rendered text nodes concatenate to the exact address for both
          assistive technology and a manual drag-copy.
        */}
        {revealedParts.map((part, index) => (
          <span
            key={`${index}-${part}`}
            className={cn(
              "inline-block",
              index < revealedParts.length - 1 && "mr-1",
            )}
          >
            {part}
          </span>
        ))}
      </span>
    </div>
  );

  if (alwaysExpanded) {
    return (
      <div className={cn("min-w-0 max-w-full", className)}>
        {fullAddressBox}
        <div className="mt-2 flex justify-center">
          <button
            type="button"
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            aria-label={copied ? t("addressCopied") : t("copyAddress")}
            title={copied ? t("addressCopied") : t("copyAddress")}
            onClick={() => {
              void onCopy().catch((error: unknown) => {
                logError("Failed to copy text to clipboard:", error);
              });
            }}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{copied ? t("copied") : t("copyAddress")}</span>
          </button>
        </div>
        <span aria-live="polite" className="sr-only">
          {copied ? t("addressClipboard") : ""}
        </span>
      </div>
    );
  }

  return (
    <div className={cn("min-w-0 max-w-full", className)}>
      <div className="flex min-w-0 max-w-full items-center justify-center gap-1">
        <span
          className={cn(
            "min-w-0 font-data text-xs break-words [overflow-wrap:anywhere]",
            fingerprintClassName,
          )}
          title={address}
        >
          {/*
            The twin carries the exact address for assistive technology. It is
            unselectable so a drag over the fingerprint copies only what the
            user can see.
          */}
          <span className="sr-only select-none">{address}</span>
          <span aria-hidden="true">{formatAddressFingerprint(address)}</span>
        </span>
        <button
          type="button"
          className={ICON_BUTTON_CLASS}
          aria-label={copied ? t("addressCopied") : t("copyAddress")}
          title={copied ? t("addressCopied") : t("copyAddress")}
          onClick={() => {
            void onCopy().catch((error: unknown) => {
              logError("Failed to copy text to clipboard:", error);
            });
          }}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className={ICON_BUTTON_CLASS}
          aria-controls={fullAddressId}
          aria-expanded={expanded}
          aria-label={expanded ? t("hideAddress") : t("showAddress")}
          title={expanded ? t("hideAddress") : t("showAddress")}
          onClick={() => {
            setExpanded((value) => !value);
          }}
        >
          {expanded ? (
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
      <span aria-live="polite" className="sr-only">
        {copied ? t("addressClipboard") : ""}
      </span>
      {expanded && fullAddressBox}
    </div>
  );
}

export default AddressDisclosure;
