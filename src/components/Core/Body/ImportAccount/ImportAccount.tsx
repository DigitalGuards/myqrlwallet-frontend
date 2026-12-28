import { useTranslation } from "react-i18next";
import type { ImportedAccount } from "./importedAccount";
import { Card } from "@/components/UI/Card";
import { PageShell } from "@/components/Core/Layout/PageShell";
import { RouteBack } from "@/components/Core/Layout/PageBack";
import { observer } from "mobx-react-lite";
import { useStore } from "../../../../stores/store";
import { useState } from "react";
import { ImportAccountForm } from "./ImportAccountForm/ImportAccountForm";
import { ImportEncryptedWallet } from "./ImportEncryptedWallet/ImportEncryptedWallet";
import { ImportHexSeedForm } from "./ImportHexSeedForm/ImportHexSeedForm";
import AccountImportSuccess from "./AccountImportSuccess/AccountImportSuccess";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/UI/Tabs";
import { SEO } from "../../../SEO/SEO";
import { PinSetup } from "../PinSetup/PinSetup";
import { useWalletLimit } from "@/hooks/useWalletLimit";
import { AlertCircle } from "lucide-react";
import { Link } from "react-router";
import { ROUTES } from "@/router/router";
import { Button } from "@/components/UI/Button";
import { isDesktop } from "@/desktop/bridge";
import { walletMutations } from "@/utils/nativeWalletMutation";

const ImportAccount = observer(() => {
  const { t } = useTranslation(["onboarding", "common", "settings"]);
  const { qrlStore } = useStore();
  const { qrlConnection } = qrlStore;

  const [account, setAccount] = useState<ImportedAccount>();
  const [hasAccountImported, setHasAccountImported] = useState(false);
  const [isPinSetupComplete, setIsPinSetupComplete] = useState(false);

  const { isWalletLimitReached, walletCount, maxWallets } = useWalletLimit(
    qrlConnection.blockchain,
  );
  const hasWallet = Boolean(qrlStore.activeAccount.accountAddress);

  const onAccountImported = (importedAccount: ImportedAccount) => {
    if (!isDesktop && (!importedAccount.mnemonic || !importedAccount.hexSeed)) {
      throw new Error("The imported wallet is missing its recovery seed");
    }
    window.scrollTo(0, 0);
    setAccount(importedAccount);
    setHasAccountImported(true);
  };

  // Select only after PIN setup and the required native backup acknowledgement.
  // On desktop, the signer returns the provisioned address.
  const onPinSetupComplete = async (provisionedAddress?: string) => {
    const generation = walletMutations.captureGeneration();
    if (isDesktop && provisionedAddress) {
      setAccount((prev) =>
        prev ? { ...prev, address: provisionedAddress } : prev,
      );
      await qrlStore.setActiveAccount(provisionedAddress);
    } else if (!isDesktop && account?.address) {
      await qrlStore.setActiveAccount(account.address);
    }
    if (!isDesktop && !walletMutations.isCurrent(generation)) {
      throw new Error("Wallet was cleared during account import");
    }
    setIsPinSetupComplete(true);
  };

  if (hasAccountImported && !isWalletLimitReached) {
    // The success screen ends the flow with its own Done, and no Back.
    if (isPinSetupComplete) return <AccountImportSuccess account={account} />;
    // Desktop accepts either recovery encoding. Web and native require both.
    if (
      account &&
      (isDesktop
        ? account.mnemonic || account.hexSeed
        : account.mnemonic && account.hexSeed)
    ) {
      return (
        <PinSetup
          accountAddress={account.address}
          mnemonic={account.mnemonic ?? ""}
          hexSeed={account.hexSeed ?? ""}
          onPinSetupComplete={onPinSetupComplete}
          // Nothing is stored before the PIN is submitted, so Back cancels
          // the import until then.
          renderBack={(held) => (
            <RouteBack
              route={ROUTES.IMPORT_ACCOUNT}
              hasWallet={hasWallet}
              disabled={held}
            />
          )}
        />
      );
    }
    return <AccountImportSuccess account={account} />;
  }

  return (
    <>
      <SEO
        title={t("onboarding:importTitle")}
        description={t("onboarding:importDescription")}
        keywords={t("onboarding:importKeywords")}
      />
      <PageShell
        title={
          isWalletLimitReached
            ? t("onboarding:limitTitle")
            : t("onboarding:importTitle")
        }
        subtitle={isWalletLimitReached ? undefined : t("onboarding:importHelp")}
        back={<RouteBack route={ROUTES.IMPORT_ACCOUNT} hasWallet={hasWallet} />}
      >
        <div className="relative z-10">
          {isWalletLimitReached ? (
            <Card className="flex flex-col items-center gap-6 p-6 text-center">
              <AlertCircle className="h-12 w-12 text-destructive" />
              <div className="flex flex-col gap-2">
                <p className="text-muted-foreground">
                  {t("onboarding:importLimit", { maxWallets })}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t("onboarding:walletCount", { walletCount, maxWallets })}
                </p>
              </div>
              <Link to={ROUTES.ACCOUNT_LIST}>
                <Button variant="outline">
                  {t("onboarding:manageWallets")}
                </Button>
              </Link>
            </Card>
          ) : (
            <Tabs defaultValue="mnemonic" className="w-full">
              <TabsList className="flex w-full flex-col items-stretch sm:flex-row gap-2 rounded-none border-0 bg-transparent h-auto p-0">
                <TabsTrigger
                  value="mnemonic"
                  className="w-full whitespace-normal text-sm py-3 px-4 rounded-lg border border-foreground/10 bg-foreground/[0.04] hover:bg-foreground/[0.08] data-[state=active]:border-primary/50 data-[state=active]:bg-primary/10 data-[state=active]:text-primary transition-colors"
                >
                  {t("onboarding:importMnemonic")}
                </TabsTrigger>
                {/* Encrypted-wallet-file restore and raw hex-seed import work
                      on desktop too: both forms recover the secret in-page
                      (exactly like typing a mnemonic) and hand it to the signer
                      via importWallet, which accepts mnemonic OR hexSeed. */}
                <TabsTrigger
                  value="encrypted"
                  className="w-full whitespace-normal text-sm py-3 px-4 rounded-lg border border-foreground/10 bg-foreground/[0.04] hover:bg-foreground/[0.08] data-[state=active]:border-primary/50 data-[state=active]:bg-primary/10 data-[state=active]:text-primary transition-colors"
                >
                  {t("onboarding:importEncrypted")}
                </TabsTrigger>
                <TabsTrigger
                  value="hexseed"
                  className="w-full whitespace-normal text-sm py-3 px-4 rounded-lg border border-foreground/10 bg-foreground/[0.04] hover:bg-foreground/[0.08] data-[state=active]:border-primary/50 data-[state=active]:bg-primary/10 data-[state=active]:text-primary transition-colors"
                >
                  {t("onboarding:importHex")}
                </TabsTrigger>
              </TabsList>
              <TabsContent
                value="mnemonic"
                className="mt-6 w-full border-none outline-none focus-visible:ring-0"
              >
                <ImportAccountForm onAccountImported={onAccountImported} />
              </TabsContent>
              <TabsContent
                value="encrypted"
                className="mt-6 w-full border-none outline-none focus-visible:ring-0"
              >
                <ImportEncryptedWallet onWalletImported={onAccountImported} />
              </TabsContent>
              <TabsContent
                value="hexseed"
                className="mt-6 w-full border-none outline-none focus-visible:ring-0"
              >
                <ImportHexSeedForm onAccountImported={onAccountImported} />
              </TabsContent>
            </Tabs>
          )}
        </div>
      </PageShell>
    </>
  );
});

export default ImportAccount;
