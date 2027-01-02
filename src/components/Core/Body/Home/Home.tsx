import { useTranslation } from "react-i18next";
import { isRecord, renderValue } from "@/utils/guards";
import { logger } from "@/utils/log";
import { PageShell } from "@/components/Core/Layout/PageShell";
import { accountSetupDescription } from "./AccountCreateImport/accountSetupDescription";
import { withSuspense } from "@/utils/react";
import { useStore } from "../../../../stores/store";
import { Send, History, QrCode, ScanLine } from "lucide-react";
import { observer } from "mobx-react-lite";
import { lazy, useEffect, useRef, useState } from "react";
import { AccountPending } from "../AccountPending/AccountPending";
import ConnectionFailed from "./ConnectionFailed/ConnectionFailed";
import { SEO } from "../../../SEO/SEO";
import { Card, CardContent, CardFooter } from "@/components/UI/Card";
import { Button } from "@/components/UI/Button";
import { ROUTES } from "@/router/router";
import { ActiveAccountDisplay } from "./AccountCreateImport/ActiveAccountDisplay/ActiveAccountDisplay";
import { Link, useLocation, useNavigate } from "react-router";
import { TransactionHistoryPopup } from "../AccountList/ActiveAccount/TransactionHistoryPopup";
import { ReceivePopup } from "./ReceivePopup";
import { isInNativeApp, requestQRScan } from "@/utils/nativeApp";
import ConnectionBadge from "./ConnectionBadge/ConnectionBadge";
import { StorageUtil, STORAGE_EVENT_WALLET_SETTINGS } from "@/utils/storage";

const AccountCreateImport = withSuspense(
  lazy(() => import("./AccountCreateImport/AccountCreateImport")),
);
import DecorativeAccountVideo from "./DecorativeAccountVideo";

const TokenForm = withSuspense(
  lazy(() => import("../Tokens/TokenForm/TokenForm")),
);

const NftGallery = withSuspense(lazy(() => import("../Nfts/NftGallery")));

/** The payment the Send page has just handed over, or null. */
function handedOverHash(state: unknown): string | null {
  return isRecord(state) && typeof state["sentHash"] === "string"
    ? state["sentHash"]
    : null;
}

const Home = observer(() => {
  const { t } = useTranslation(["home", "common"]);
  const { qrlStore, tokenStore } = useStore();
  const { qrlConnection, activeAccount, accountPending } = qrlStore;
  const { isLoading, isConnected, blockchain } = qrlConnection;
  const refreshIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const navigate = useNavigate();
  const location: { state: unknown } = useLocation();
  const arrived = handedOverHash(location.state);
  const [sentHash, setSentHash] = useState(arrived);
  const [txHistoryOpen, setTxHistoryOpen] = useState(arrived !== null);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [showTokensCard, setShowTokensCard] = useState<unknown>(true);
  const [showNftsCard, setShowNftsCard] = useState<unknown>(true);

  // The history opens once for a payment. The browser keeps the state of a
  // page, so without this a reload or Back would open it again.
  useEffect(() => {
    if (arrived === null) return;
    Promise.resolve(
      navigate(ROUTES.HOME, { replace: true, state: null }),
    ).catch((error: unknown) => {
      logger.error("Failed to clear the sent payment:", error);
    });
  }, [arrived, navigate]);

  // Load card-visibility prefs and refresh whenever Settings re-saves
  // (StorageUtil dispatches STORAGE_EVENT_WALLET_SETTINGS on write so
  // toggles take effect without a page reload).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const s = await StorageUtil.getWalletSettings();
      if (cancelled) return;
      setShowTokensCard(s.showTokensCard);
      setShowNftsCard(s.showNftsCard);
    };
    const handler = () => {
      load().catch((error: unknown) => {
        logger.error("Failed to load wallet settings:", error);
      });
    };
    handler();
    window.addEventListener(STORAGE_EVENT_WALLET_SETTINGS, handler);
    return () => {
      cancelled = true;
      window.removeEventListener(STORAGE_EVENT_WALLET_SETTINGS, handler);
    };
  }, []);

  // Function to track if any modal is open
  const checkIfModalOpen = () => {
    // Check if any dialog elements are open in the DOM
    const openDialogs = document.querySelectorAll('div[role="dialog"]');
    return openDialogs.length > 0;
  };

  // Set up auto-refresh for balances
  useEffect(() => {
    if (activeAccount.accountAddress) {
      // Refresh immediately on mount
      qrlStore.fetchAccounts().catch((error: unknown) => {
        logger.error("Failed to refresh account balances:", error);
      });
      tokenStore.refreshTokenBalances().catch((error: unknown) => {
        logger.error("Failed to refresh token balances:", error);
      });
      qrlStore.fetchQrlPrice().catch((error: unknown) => {
        logger.error("Failed to refresh QRL price:", error);
      });

      // Set up recurring refresh every 30 seconds
      refreshIntervalRef.current = setInterval(() => {
        // Only refresh if no modals are open
        if (!checkIfModalOpen()) {
          qrlStore.fetchAccounts().catch((error: unknown) => {
            logger.error("Failed to refresh account balances:", error);
          });
          tokenStore.refreshTokenBalances().catch((error: unknown) => {
            logger.error("Failed to refresh token balances:", error);
          });
          qrlStore.fetchQrlPrice().catch((error: unknown) => {
            logger.error("Failed to refresh QRL price:", error);
          });
        }
      }, 30000); // 30 seconds
    }

    return () => {
      if (refreshIntervalRef.current) {
        clearInterval(refreshIntervalRef.current);
      }
    };
  }, [activeAccount.accountAddress, qrlStore, tokenStore]);

  return (
    <>
      <SEO
        title={t("common:home")}
        description={t("home:seoDescription")}
        keywords={t("home:seoKeywords")}
      />
      <PageShell
        compactTitle
        title={
          activeAccount.accountAddress
            ? t("home:activeAccount")
            : isConnected && !accountPending
              ? t("home:start")
              : t("common:home")
        }
        subtitle={
          isConnected && !accountPending && !activeAccount.accountAddress
            ? t(accountSetupDescription())
            : undefined
        }
        action={
          <div className="flex items-center gap-3">
            {isInNativeApp() && (
              <button
                onClick={() => requestQRScan()}
                className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label={t("home:scan")}
              >
                <ScanLine className="h-6 w-6" />
              </button>
            )}
            <ConnectionBadge />
          </div>
        }
      >
        {isLoading || accountPending === "loading" ? (
          <AccountPending state="loading" />
        ) : (
          <>
            <div className="flex w-full flex-col gap-4 md:gap-8">
              {activeAccount.accountAddress && (
                <Card className="w-full relative overflow-hidden surface-ember">
                  <DecorativeAccountVideo />
                  <div className="relative z-10">
                    <CardContent className="pt-5 pb-4">
                      <ActiveAccountDisplay
                        onShowAddress={() => {
                          setReceiveOpen(true);
                        }}
                      />
                    </CardContent>
                    {/* Narrow phones wrap Receive onto its own row, so
                          Send stays inside the card. */}
                    <CardFooter className="flex-wrap justify-end gap-2">
                      <Link className="flex-1" to={ROUTES.TRANSFER}>
                        <Button className="w-full px-3 sm:px-4" type="button">
                          <Send className="mr-2 h-4 w-4" />
                          {t("common:send")}
                        </Button>
                      </Link>
                      <Button
                        className="flex-1 px-3 sm:px-4"
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setTxHistoryOpen(true);
                        }}
                      >
                        <History className="mr-2 h-4 w-4" />
                        {t("home:history")}
                      </Button>
                      <Button
                        className="flex-1 px-3 sm:px-4"
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setReceiveOpen(true);
                        }}
                      >
                        <QrCode className="mr-2 h-4 w-4" />
                        {t("home:receive")}
                      </Button>
                    </CardFooter>
                  </div>
                </Card>
              )}
              {renderValue(
                activeAccount.accountAddress && showTokensCard && (
                  <div className="relative z-10">
                    <TokenForm />
                  </div>
                ),
              )}
              {renderValue(
                activeAccount.accountAddress && showNftsCard && (
                  <div className="relative z-10">
                    <NftGallery />
                  </div>
                ),
              )}
              {!isConnected ? (
                <ConnectionFailed />
              ) : (
                !activeAccount.accountAddress && (
                  <AccountCreateImport showHeading={false} />
                )
              )}
            </div>
          </>
        )}
      </PageShell>
      {activeAccount.accountAddress && (
        <>
          <TransactionHistoryPopup
            accountAddress={activeAccount.accountAddress}
            blockchain={blockchain}
            isOpen={txHistoryOpen}
            sentHash={sentHash}
            onClose={() => {
              setTxHistoryOpen(false);
              setSentHash(null);
            }}
          />
          <ReceivePopup
            accountAddress={activeAccount.accountAddress}
            isOpen={receiveOpen}
            onClose={() => {
              setReceiveOpen(false);
            }}
          />
        </>
      )}
    </>
  );
});

export default Home;
