import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { TOOLS } from "@/components/Core/Layout/menuItems";
import { PageShell } from "@/components/Core/Layout/PageShell";
import { navigateTo } from "@/utils/navigation";

/** The phone's way to the pages the side menu lists under Tools. */
export default function Tools() {
  const { t } = useTranslation(["common"]);
  const navigate = useNavigate();
  return (
    <PageShell title={t("common:tools")} seoTitle={t("common:tools")}>
      <ul className="divide-y divide-border border-y border-border">
        {TOOLS.map((tool) => (
          <li key={tool.path}>
            <button
              type="button"
              onClick={() => {
                navigateTo(tool.path, navigate);
              }}
              className="flex w-full items-center gap-4 rounded-sm py-4 text-left transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <tool.icon
                className="h-7 w-7 shrink-0 text-primary"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-base font-medium">
                  {t(tool.labelKey)}
                </span>
                <span className="mt-0.5 block text-sm text-muted-foreground">
                  {t(tool.hintKey)}
                </span>
              </span>
              <ChevronRight
                className="h-4 w-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </button>
          </li>
        ))}
      </ul>
    </PageShell>
  );
}
