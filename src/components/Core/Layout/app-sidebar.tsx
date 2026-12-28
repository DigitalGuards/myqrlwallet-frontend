import {
  ArrowRight,
  House,
  Lock,
  LogOut,
  Settings as SettingsIcon,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { observer } from "mobx-react-lite";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
} from "@/components/UI/sidebar";
import { isDesktop } from "@/desktop/bridge";
import { lockDesktopWallet } from "@/desktop/lockWallet";
import { ROUTES } from "@/router/routes";
import { useStore } from "@/stores/store";
import { cn } from "@/utils/cn";
import { isInNativeApp } from "@/utils/nativeApp";
import { navigateTo } from "@/utils/navigation";
import MyQRLWalletLogo from "../Header/MyQRLWalletLogo/MyQRLWalletLogo";
import { LogoutQuestion } from "./LogoutQuestion";
import { litEntry, TOOLS, toolsOn } from "./menuItems";

const PLACES = [
  { icon: House, labelKey: "common:home", path: ROUTES.HOME },
  { icon: Wallet, labelKey: "common:accounts", path: ROUTES.ACCOUNT_LIST },
  { icon: ArrowRight, labelKey: "common:send", path: ROUTES.TRANSFER },
] as const;
const SETTINGS = {
  icon: SettingsIcon,
  labelKey: "common:settings",
  path: ROUTES.SETTINGS,
} as const;
type Entry = (typeof PLACES)[number] | (typeof TOOLS)[number] | typeof SETTINGS;

const SHOWN = [...PLACES, ...TOOLS, SETTINGS].map(({ path }) => path);

function MenuRow({
  icon: Icon,
  label,
  lit = false,
  onClick,
  children,
}: {
  icon: LucideIcon;
  label: string;
  /** This page, or the page it belongs to, is open. */
  lit?: boolean;
  onClick: () => void;
  /** Stands at the end of the row. */
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={lit ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "flex h-9 w-full cursor-pointer items-center gap-3 px-5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
        lit
          ? "bg-primary/10 text-foreground [&>svg]:text-primary"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className="h-5 w-5 shrink-0" strokeWidth={1.9} aria-hidden="true" />
      <span className="whitespace-nowrap">{label}</span>
      {children}
    </button>
  );
}

export const AppSidebar = observer(function AppSidebar() {
  const { t } = useTranslation(["common"]);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { dappConnectStore, qrlStore } = useStore();
  const lit = litEntry(pathname, SHOWN, {
    hasWallet: Boolean(qrlStore.activeAccount.accountAddress),
  });

  const row = (entry: Entry) => (
    <MenuRow
      key={entry.path}
      icon={entry.icon}
      label={t(entry.labelKey)}
      lit={entry.path === lit}
      onClick={() => {
        navigateTo(entry.path, navigate);
      }}
    >
      {/* The browser shows a banner while a dApp is connected, the desktop
          app this count. */}
      {entry.path === ROUTES.DAPP_SESSIONS &&
        isDesktop &&
        dappConnectStore.sessionCount > 0 && (
          <span
            aria-label={t("common:connectedDapps", {
              count: dappConnectStore.sessionCount,
            })}
            className="ml-auto text-xs tabular-nums text-primary"
          >
            {dappConnectStore.sessionCount}
          </span>
        )}
    </MenuRow>
  );

  return (
    // It stands in the row (Layout) and stays in view while the page scrolls.
    // Ctrl+B takes it out of the row.
    <Sidebar className="sticky h-[calc(100vh-2.5rem)] !border-r border-r-sidebar-border bg-sidebar/80 backdrop-blur-md md:group-data-[collapsible=offcanvas]:hidden">
      <SidebarContent className="min-w-48 gap-0">
        <div className="px-5 pb-4 pt-5">
          <MyQRLWalletLogo size="sm" />
        </div>
        <nav>
          {PLACES.map(row)}
          <div role="group" aria-labelledby="side-menu-tools">
            <p
              id="side-menu-tools"
              className="px-5 pb-1 pt-5 text-xs text-muted-foreground"
            >
              {t("common:tools")}
            </p>
            {toolsOn(qrlStore.activeNetwork).map(row)}
          </div>
        </nav>
      </SidebarContent>
      <SidebarFooter className="gap-0 px-0 pb-3">
        {row(SETTINGS)}
        {/* The desktop app locks: the seed stays in its signer. A browser logs
            out, which takes the wallet with it. The phone app has both in its
            own settings. */}
        {isDesktop ? (
          <MenuRow
            icon={Lock}
            label={t("common:lock")}
            onClick={lockDesktopWallet}
          />
        ) : (
          !isInNativeApp() && (
            <LogoutQuestion>
              {(onLogout) => (
                <MenuRow
                  icon={LogOut}
                  label={t("common:logout")}
                  onClick={onLogout}
                />
              )}
            </LogoutQuestion>
          )
        )}
      </SidebarFooter>
    </Sidebar>
  );
});
