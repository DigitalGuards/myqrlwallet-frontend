import { ArrowDownLeft, ArrowUpRight, Images } from "lucide-react";
import { QrlMark } from "@/components/Core/Header/MyQRLWalletLogo/QrlMark";
import { cn } from "@/utils/cn";
import type { HistoryRowView } from "@/utils/historyRow";

/** What was moved, with the direction in the corner. The row says both in words. */
export function AssetCoin({ view }: { view: HistoryRowView }) {
  const received = view.title === "Received";
  const Direction = received ? ArrowDownLeft : ArrowUpRight;
  return (
    <span className="relative shrink-0" aria-hidden="true">
      <span
        className={cn(
          "flex h-10 w-10 items-center justify-center rounded-full",
          view.assetKind === "quanta"
            ? "bg-primary text-primary-foreground"
            : "bg-foreground/10 text-foreground",
        )}
      >
        {view.assetKind === "quanta" ? (
          <QrlMark className="h-[1.375rem] w-[1.375rem]" />
        ) : view.assetKind === "nft" ? (
          <Images className="h-5 w-5" />
        ) : (
          <span className="text-base font-semibold">{view.initial}</span>
        )}
      </span>
      <span
        className={cn(
          "absolute -bottom-1 -right-1 flex h-[1.125rem] w-[1.125rem] items-center justify-center rounded-full ring-2 ring-card",
          received
            ? "bg-success text-success-foreground"
            : "bg-foreground text-background",
        )}
      >
        <Direction className="h-3 w-3" strokeWidth={2.5} />
      </span>
    </span>
  );
}
