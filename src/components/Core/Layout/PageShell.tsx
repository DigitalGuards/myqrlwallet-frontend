import { renderValue } from "@/utils/guards";
import type { ReactNode } from "react";
import { SEO } from "@/components/SEO/SEO";
import { cn } from "@/utils/cn";

type PageShellProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  width?: "default" | "wide" | "xwide";
  seoTitle?: unknown;
  /**
   * A sub-page's Back (a RouteBack), shown on its own row above the title.
   * Menu destinations leave it out: the menu is their navigation. It is a
   * slot so this shell stays free of the router.
   */
  back?: ReactNode;
  /**
   * For a short title with a small action (Home: scan button and network
   * badge). The title reserves less room, so on a narrow phone the action
   * stays on the title's row; the title wraps first, and the action moves
   * below it only on the narrowest screens. A page with a subtitle keeps the
   * default, so the subtitle is not squeezed beside the action.
   */
  compactTitle?: boolean;
  children: ReactNode;
};

export function PageShell({
  title,
  subtitle,
  action,
  width = "default",
  seoTitle,
  back,
  compactTitle = false,
  children,
}: PageShellProps) {
  return (
    <div className="w-full" data-page-shell={width}>
      {renderValue(seoTitle && <SEO title={seoTitle} />)}
      <div
        className={cn(
          "page-enter mx-auto w-full px-4 pt-8 pb-8",
          width === "xwide"
            ? "max-w-2xl lg:max-w-5xl"
            : width === "wide"
              ? "max-w-3xl"
              : "max-w-2xl",
        )}
      >
        {back}
        <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div
            className={cn(
              "min-w-0",
              compactTitle && !subtitle
                ? "flex-[1_1_8rem]"
                : "flex-[1_1_16rem]",
            )}
          >
            <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">
              {title}
            </h1>
            {subtitle && (
              <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
            )}
          </div>
          {action && (
            <div className="ml-auto max-w-full shrink-0">{action}</div>
          )}
        </header>
        {children}
      </div>
    </div>
  );
}
