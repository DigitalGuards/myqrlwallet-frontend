import { House, Settings as SettingsIcon, Wallet, Wrench } from "lucide-react";
import { observer } from "mobx-react-lite";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router";
import { ROUTES } from "@/router/routes";
import { useStore } from "@/stores/store";
import { cn } from "@/utils/cn";
import { navigateTo } from "@/utils/navigation";
import { litEntry } from "./menuItems";

const ENTRIES = [
  { icon: House, labelKey: "common:home", path: ROUTES.HOME },
  { icon: Wallet, labelKey: "common:accounts", path: ROUTES.ACCOUNT_LIST },
  { icon: Wrench, labelKey: "common:tools", path: ROUTES.TOOLS },
  { icon: SettingsIcon, labelKey: "common:settings", path: ROUTES.SETTINGS },
] as const;
const SHOWN = ENTRIES.map(({ path }) => path);

/** The phone's bar: the four places. Everything else is inside one of them. */
const MobileNav = observer(function MobileNav() {
  const { t } = useTranslation(["common"]);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { qrlStore } = useStore();
  const lit = litEntry(pathname, SHOWN, {
    hasWallet: Boolean(qrlStore.activeAccount.accountAddress),
  });

  return (
    <nav className="md:hidden fixed bottom-0 border-t border-t-foreground/10 bg-background/85 backdrop-blur-lg w-full z-10 h-14 flex items-center justify-around px-4">
      {ENTRIES.map((entry) => {
        const active = entry.path === lit;
        return (
          <button
            key={entry.path}
            type="button"
            aria-current={active ? "page" : undefined}
            className={cn(
              "cursor-pointer relative flex flex-col items-center gap-0.5 text-xs font-medium transition-colors",
              active
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => {
              navigateTo(entry.path, navigate);
            }}
          >
            {/* Sky-blue tick above the active tab */}
            <span
              aria-hidden
              className={cn(
                "absolute -top-[13px] h-0.5 w-8 rounded-full bg-primary shadow-[0_0_8px_hsl(199_78%_55%/0.8)] transition-opacity",
                active ? "opacity-100" : "opacity-0",
              )}
            />
            <entry.icon className="h-5 w-5" />
            <span>{t(entry.labelKey)}</span>
          </button>
        );
      })}
    </nav>
  );
});

export default MobileNav;
