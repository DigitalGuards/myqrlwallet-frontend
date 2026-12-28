import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { Button } from "@/components/UI/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/UI/Dialog";
import { isDesktop } from "@/desktop/bridge";
import { logger } from "@/utils/log";
import { handleLogout } from "@/utils/logout";
import { logoutRemoves, type LogoutRemoves } from "@/utils/logoutRemoves";
import { hasSealedFiles } from "@/utils/proof/sealedFiles";

/** The sentence about what goes, by what this browser holds. */
const TEXT = {
  wallet: "common:logoutRemovesWallet",
  accounts: "common:logoutRemovesAccounts",
  connected: "common:logoutRemovesConnected",
} as const;

/**
 * Asks before a logout, because in a browser it takes the stored wallet with
 * it. The control comes in as a child, so every place that offers the logout
 * asks the same question. The desktop app only locks and asks nothing.
 */
export function LogoutQuestion({
  children,
}: {
  children: (onLogout: () => void) => ReactNode;
}) {
  const { t } = useTranslation(["common"]);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  // Stays as it is while the dialog fades out.
  const [removes, setRemoves] = useState<LogoutRemoves>("wallet");
  const [sealedFiles, setSealedFiles] = useState(false);

  const logOut = () => {
    void handleLogout((path) => {
      void Promise.resolve(navigate(path)).catch((error: unknown) => {
        logger.error("Failed to navigate after logout:", error);
      });
    }).catch((error: unknown) => {
      logger.error("Error during logout:", error);
    });
  };

  const onConfirm = () => {
    // The button can still be pressed while the dialog fades out.
    if (!open) return;
    setOpen(false);
    logOut();
  };

  const onLogout = () => {
    if (isDesktop) {
      logOut();
      return;
    }
    void logoutRemoves().then((answer) => {
      const sealed = hasSealedFiles();
      if (answer === "nothing" && !sealed) {
        logOut();
        return;
      }
      setRemoves(answer);
      setSealedFiles(sealed);
      setOpen(true);
    });
  };

  return (
    <>
      {children(onLogout)}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            {/* Leaves room for the X in the corner. */}
            <DialogTitle className="px-6 leading-snug sm:pl-0">
              {t("logoutQuestion")}
            </DialogTitle>
            <DialogDescription className="space-y-2">
              {removes !== "nothing" && (
                <span className="block">{t(TEXT[removes])}</span>
              )}
              {sealedFiles && (
                <span className="block">
                  {t("common:logoutRemovesSealedFiles")}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => {
                setOpen(false);
              }}
            >
              {t("cancel")}
            </Button>
            <Button variant="destructive" onClick={onConfirm}>
              {t("logout")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
