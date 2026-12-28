import { accountSetupDescription } from "../Home/AccountCreateImport/accountSetupDescription";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/Core/Layout/PageShell";
import { ActiveAccount } from "./ActiveAccount/ActiveAccount";
import { OtherAccounts } from "./OtherAccounts/OtherAccounts";
import { AccountPending } from "../AccountPending/AccountPending";
import { SEO } from "../../../SEO/SEO";
import { useStore } from "@/stores/store";
import { observer } from "mobx-react-lite";
import { lazy, useEffect, useState } from "react";
import { withSuspense } from "@/utils/react";
import { logger } from "@/utils/log";
import { desktopSigner, isDesktop } from "@/desktop/bridge";
import { useWalletLimit } from "@/hooks/useWalletLimit";
import { Button } from "@/components/UI/Button";
import { Plus } from "lucide-react";

const AccountCreateImport = withSuspense(
  lazy(() => import("../Home/AccountCreateImport/AccountCreateImport")),
);

/**
 * The desktop signer creates and imports wallets without a network, so an empty
 * desktop wallet can be set up offline. Only the signer can say that it is
 * empty: the account list of this page expires, and it is filled again from the
 * signer only after the network has answered. No answer means no buttons.
 */
const OfflineDesktopSetup = () => {
  const [isEmpty, setIsEmpty] = useState(false);
  useEffect(() => {
    let isCurrent = true;
    const ask = async () => {
      const signer: {
        listWallets(): Promise<
          { wallets?: readonly unknown[] | null } | null | undefined
        >;
      } = desktopSigner;
      const list = await signer.listWallets();
      if (isCurrent) setIsEmpty(list?.wallets?.length === 0);
    };
    ask().catch((error: unknown) => {
      logger.error("Could not ask the desktop signer for its wallets:", error);
    });
    return () => {
      isCurrent = false;
    };
  }, []);
  return isEmpty ? <AccountCreateImport showHeading={false} /> : null;
};

const AccountList = observer(() => {
  const { t } = useTranslation(["accounts", "home", "common"]);
  const { qrlStore } = useStore();
  const { activeAccount, accountPending, qrlConnection } = qrlStore;
  const {
    isWalletLimitReached,
    walletCount,
    maxWallets,
    isLoading: isCounting,
  } = useWalletLimit(qrlConnection.blockchain);

  // Greet a new user only when it is certain that no account is stored.
  const noActiveAccount = !activeAccount.accountAddress && !accountPending;
  const mayBeEmptyOffline =
    accountPending === "unreachable" && !isCounting && walletCount === 0;

  return (
    <>
      <SEO
        title={t("common:accounts")}
        description={t("accounts:seoDescription")}
        keywords={t("accounts:seoKeywords")}
      />
      <PageShell
        title={noActiveAccount ? t("accounts:start") : t("common:accounts")}
        subtitle={noActiveAccount ? t(accountSetupDescription()) : undefined}
      >
        <div className="flex flex-col gap-4 md:gap-8">
          {accountPending ? (
            <>
              <AccountPending state={accountPending} />
              {isDesktop && mayBeEmptyOffline && <OfflineDesktopSetup />}
            </>
          ) : noActiveAccount ? (
            <AccountCreateImport showHeading={false} />
          ) : (
            <>
              <div className="flex flex-col gap-4">
                <ActiveAccount />
                <OtherAccounts />
              </div>
              {isWalletLimitReached ? (
                <div className="flex flex-col gap-2">
                  <Button className="flex w-full gap-2" disabled>
                    <Plus size={18} /> {t("accounts:limit", { count: walletCount, max: maxWallets })}
                  </Button>
                  <p className="text-center text-xs text-muted-foreground">
                    {t("accounts:removeToAdd")}
                  </p>
                </div>
              ) : (
                <AccountCreateImport />
              )}
            </>
          )}
        </div>
      </PageShell>
    </>
  );
});

export default AccountList;
