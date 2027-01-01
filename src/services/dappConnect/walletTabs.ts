/**
 * The open tabs of the web wallet share the stored pairings, and one of them
 * holds the connections (see SessionOwnership). The others ask that one.
 */

import { profileStorageKey } from "@/config/runtimeProfile";
import { isRecord } from "@/utils/guards";
import { logger } from "@/utils/log";

const CHANNEL_NAME = profileStorageKey("qrlconnect:tabs");

export type TabRequest =
  /**
   * Let go of the connections, unless a dApp is in use: the asking tab wants to
   * pair, and waits until this time.
   */
  | { type: "release"; until: number }
  /** End this pairing: its button was pressed in the asking tab. */
  | { type: "disconnect"; channelId: string };

export interface WalletTabs {
  ask(request: TabRequest): void;
  close(): void;
}

function parseRequest(value: unknown): TabRequest | null {
  if (!isRecord(value)) return null;
  const { type, until, channelId } = value;
  if (type === "release" && typeof until === "number") return { type, until };
  if (type === "disconnect" && typeof channelId === "string") {
    return { type, channelId };
  }
  return null;
}

/** Null where the browser cannot send messages between tabs. */
export function openWalletTabs(
  onRequest: (request: TabRequest) => void,
): WalletTabs | null {
  if (
    typeof window === "undefined" ||
    typeof window.BroadcastChannel !== "function"
  ) {
    return null;
  }
  try {
    const channel = new window.BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener("message", (event: MessageEvent<unknown>) => {
      const request = parseRequest(event.data);
      if (request) onRequest(request);
    });
    return {
      ask: (request) => {
        channel.postMessage(request);
      },
      close: () => {
        channel.close();
      },
    };
  } catch (error) {
    logger.warn("[DAppConnect] Cannot talk to other wallet tabs:", error);
    return null;
  }
}
