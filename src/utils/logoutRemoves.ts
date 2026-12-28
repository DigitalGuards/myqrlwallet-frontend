import { profileNetworks } from "@/config/profileNetworks";
import { logger } from "@/utils/log";
import StorageUtil from "@/utils/storage/storage";

/**
 * What a logout takes out of this browser: the keys of one account or of
 * several, only the link to accounts whose keys live in another wallet, or
 * nothing at all.
 */
export type LogoutRemoves = "wallet" | "accounts" | "connected" | "nothing";

/**
 * Reads what is stored right now. A logout clears every network of the
 * profile, so all of them count. Anything it would delete that the wallet
 * itself no longer reads (an old format, an earlier wallet) and storage that
 * cannot be read give the answer with the full warning.
 */
export async function logoutRemoves(): Promise<LogoutRemoves> {
  try {
    const withKeys = new Set<string>();
    let connected = false;
    let unread = 0;
    for (const network of profileNetworks()) {
      const accounts = await StorageUtil.getAccountList(network);
      const seeds = await StorageUtil.getAllEncryptedSeeds(network);
      for (const account of accounts) {
        if (account.source === "seed") {
          withKeys.add(account.address.toLowerCase());
        } else {
          connected = true;
        }
      }
      for (const { address } of seeds) {
        withKeys.add(typeof address === "string" ? address.toLowerCase() : "");
      }
      unread +=
        StorageUtil.countWalletRecords(network) -
        accounts.length -
        seeds.length;
    }
    if (withKeys.size > 1) return "accounts";
    if (withKeys.size === 1 || unread > 0) return "wallet";
    return connected ? "connected" : "nothing";
  } catch (error) {
    logger.error("Could not read what a logout removes:", error);
    return "wallet";
  }
}
