import { desktopSigner } from "@/desktop/bridge";
import { logger } from "@/utils/log";

/**
 * Desktop: there is no logout, because the seed lives in the signer. This
 * locks the signer session, and main then shows the native unlock window.
 * Removing the wallet from the device is a separate, confirmed action in the
 * native settings window.
 */
export function lockDesktopWallet(): void {
  void desktopSigner.lock().catch((error: unknown) => {
    logger.error("Failed to lock desktop wallet:", error);
  });
}
