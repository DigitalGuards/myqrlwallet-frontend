/**
 * How long the wallet keeps a pairing whose dApp is not in the relay channel.
 *
 * A dApp leaves the channel whenever its page is closed, reloaded or suspended.
 * The grace covers a reload and a trip to the wallet app and back. After it, a
 * pairing with an approved account is remembered for a day, so a dApp that is
 * opened again later needs no new code. Once the two have not met for a day the
 * pairing is over, also when the dApp's page was open and the wallet was not:
 * its key may lie in a browser that somebody else uses by now.
 */

import type { DAppSession } from "./types";

// On a same-device deep-link round trip the dApp's browser tab is suspended
// while the wallet is foregrounded, so its relay socket drops; the relay buffer
// (5 min) and channel (30 min) easily outlive that, and the SDK re-joins the
// same channel on resume. 30s was shorter than a real browser-to-wallet-and-
// back round trip and tore down recoverable sessions; 90s comfortably covers
// it. People also see a dApp as connected for this long after it left.
export const DAPP_REJOIN_GRACE_MS = 90_000;

/** How long a pairing waits for its dApp, from when the wallet last saw it there. */
export const DAPP_MEMORY_MS = 24 * 60 * 60 * 1000;

/**
 * How many dApps that are away the wallet waits for at the same time. Every one
 * of them costs a relay socket and a join on each return to the foreground.
 */
export const MAX_REMEMBERED_DAPPS = 5;

/** When the dApp was last in the channel. Records from before the field count their last save. */
export function dappLastSeenAt(
  session: Pick<DAppSession, "dappSeenAt" | "lastActivity">,
): number {
  return session.dappSeenAt ?? session.lastActivity;
}

/** The wallet last saw the dApp so long ago that their pairing is over. */
export const isMemoryOver = (seenAt: number): boolean =>
  Date.now() - seenAt >= DAPP_MEMORY_MS;
