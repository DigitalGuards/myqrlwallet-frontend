/**
 * Session store - localStorage persistence for dApp sessions (v4).
 *
 * v4 is restricted to capability-bound PQP3 handshakes and checkpoints AEAD
 * counters after every seal/open. Earlier records are dropped so neither old
 * sparse counters nor pre-PQP3 keys can be resumed after this upgrade.
 */

import {
  type DAppInfo,
  type DAppSession,
  SessionStatus,
  isDeliveryCount,
  isDeliveryEpoch,
} from "./types";
import {
  isPersistedSessionEncodingValid,
  type PersistedSession,
} from "./KeyExchange";
import { fromBase64 } from "./PQCrypto";
import { cidToString } from "./qrUri";
import {
  getWalletEpoch,
  INITIAL_WALLET_EPOCH,
  isWalletEpochCurrent,
  type WalletEpoch,
} from "@/utils/walletEpoch";
import {
  isPendingDAppInfo,
  parseDAppInfo as parseValidatedDAppInfo,
} from "./dappMetadata";
import { isQrlAccount } from "./accountBinding";

import { isArray, isRecord } from "@/utils/guards";
import { profileStorageKey } from '@/config/runtimeProfile';

const STORAGE_KEY = profileStorageKey("qrlconnect:sessions");
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CID_STRING_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isSafeInt(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

function isSessionStatus(value: unknown): value is SessionStatus {
  return Object.values<unknown>(SessionStatus).includes(value);
}

function parsePersistedKeyExchange(value: unknown): PersistedSession | null {
  if (!isRecord(value)) return null;
  const {
    protocolVersion,
    cid,
    kAeadRaw,
    htx,
    sendDir,
    recvDir,
    sendSeq,
    recvSeq,
  } = value;
  if (
    protocolVersion !== 3 ||
    typeof cid !== "string" ||
    typeof kAeadRaw !== "string" ||
    typeof htx !== "string" ||
    typeof sendDir !== "string" ||
    typeof recvDir !== "string" ||
    !isSafeInt(sendSeq) ||
    sendSeq < 0 ||
    sendSeq >= Number.MAX_SAFE_INTEGER ||
    !isSafeInt(recvSeq) ||
    recvSeq < 0 ||
    recvSeq >= Number.MAX_SAFE_INTEGER
  ) {
    return null;
  }
  const parsed: PersistedSession = {
    protocolVersion,
    cid,
    kAeadRaw,
    htx,
    sendDir,
    recvDir,
    sendSeq,
    recvSeq,
  };
  return isPersistedSessionEncodingValid(parsed) ? parsed : null;
}

function parseDAppInfo(value: unknown): DAppInfo | null {
  try {
    return parseValidatedDAppInfo(value);
  } catch {
    if (!isRecord(value)) return null;
    const pending: DAppInfo = {
      name: typeof value["name"] === "string" ? value["name"] : "",
      url: typeof value["url"] === "string" ? value["url"] : "",
      chainId: typeof value["chainId"] === "string" ? value["chainId"] : "",
      ...(typeof value["icon"] === "string" ? { icon: value["icon"] } : {}),
      ...(typeof value["redirectUrl"] === "string"
        ? { redirectUrl: value["redirectUrl"] }
        : {}),
    };
    return isPendingDAppInfo(pending) ? pending : null;
  }
}

function normalizeDAppInfoForState(
  info: DAppInfo,
  received: boolean,
): DAppInfo | null {
  if (!received) return isPendingDAppInfo(info) ? info : null;
  try {
    return parseValidatedDAppInfo(info);
  } catch {
    return null;
  }
}

function parseOriginatorState(value: Record<string, unknown>, info: DAppInfo): boolean | null {
  if (typeof value["originatorInfoReceived"] !== "boolean") {
    return null;
  }
  const received = value["originatorInfoReceived"];
  return normalizeDAppInfoForState(info, received) ? received : null;
}

function sessionIdMatchesKeyExchange(id: unknown, keyExchange: PersistedSession): id is string {
  if (typeof id !== "string" || !CID_STRING_PATTERN.test(id)) return false;
  try {
    return cidToString(fromBase64(keyExchange.cid)) === id;
  } catch {
    return false;
  }
}

function isSafeRelayUrl(value: unknown): boolean {
  if (value === undefined) return true;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 2048 ||
    value.trim() !== value
  ) {
    return false;
  }
  try {
    const parsed = new URL(value);
    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.hostname === "" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return false;
    }
    if (parsed.protocol === "https:") return true;
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" ||
        parsed.hostname.endsWith(".localhost") ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

/** A canonical 0x chain id as the wallet announces it: lowercase, no leading zeros. */
function isSessionChainId(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "string" &&
      value.length <= 66 &&
      /^0x[1-9a-f][0-9a-f]*$/.test(value))
  );
}

function parseSessionTimestamps(
  createdAt: unknown,
  lastActivity: unknown,
  now = Date.now(),
): { createdAt: number; lastActivity: number } | null {
  if (
    isSafeInt(createdAt) &&
    isSafeInt(lastActivity) &&
    createdAt >= 0 &&
    lastActivity >= createdAt &&
    lastActivity <= now
  ) {
    return { createdAt, lastActivity };
  }
  return null;
}

/** Between the pairing and the last save. Anything else reads as the last save, never as a bad record. */
function parseDappSeenAt(
  value: unknown,
  { createdAt, lastActivity }: { createdAt: number; lastActivity: number },
): number {
  return isSafeInt(value) && value >= createdAt && value <= lastActivity
    ? value
    : lastActivity;
}

/** Missing or invalid reads as absent, which the service treats as (null, 0). */
function parseDelivery(value: unknown): DAppSession["delivery"] {
  if (!isRecord(value)) return undefined;
  const epoch = value["epoch"];
  const last = value["last"];
  if (!isDeliveryEpoch(epoch) || !isDeliveryCount(last, 0)) return undefined;
  return { epoch, last };
}

function parseSession(
  value: unknown,
  expectedEpoch: WalletEpoch,
): DAppSession | null {
  if (!isRecord(value) || value["version"] !== 4) return null;
  const dappInfo = parseDAppInfo(value["dappInfo"]);
  const keyExchange = parsePersistedKeyExchange(value["keyExchange"]);
  const originatorInfoReceived = dappInfo
    ? parseOriginatorState(value, dappInfo)
    : null;
  const status = value["status"];
  const timestamps = parseSessionTimestamps(
    value["createdAt"],
    value["lastActivity"],
  );
  if (
    !dappInfo ||
    !keyExchange ||
    originatorInfoReceived === null ||
    !sessionIdMatchesKeyExchange(value["id"], keyExchange) ||
    typeof value["accountAuthorized"] !== "boolean" ||
    typeof value["connectedAccount"] !== "string" ||
    (value["accountAuthorized"]
      ? !isQrlAccount(value["connectedAccount"])
      : value["connectedAccount"] !== "") ||
    !isSafeRelayUrl(value["relayUrl"]) ||
    !isSessionChainId(value["chainId"]) ||
    !isSessionStatus(status) ||
    timestamps === null
  ) {
    return null;
  }
  const delivery = parseDelivery(value["delivery"]);
  const storedEpoch = value["walletEpoch"];
  if (
    storedEpoch !== expectedEpoch &&
    !(storedEpoch === undefined && expectedEpoch === INITIAL_WALLET_EPOCH)
  ) {
    return null;
  }
  return {
    version: 4,
    id: value["id"],
    dappInfo,
    originatorInfoReceived,
    accountAuthorized: value["accountAuthorized"],
    connectedAccount: value["connectedAccount"],
    keyExchange,
    ...(typeof value["relayUrl"] === "string"
      ? { relayUrl: value["relayUrl"] }
      : {}),
    status,
    createdAt: timestamps.createdAt,
    lastActivity: timestamps.lastActivity,
    walletEpoch: expectedEpoch,
    ...(typeof value["chainId"] === "string"
      ? { chainId: value["chainId"] }
      : {}),
    ...(delivery ? { delivery } : {}),
    dappSeenAt: parseDappSeenAt(value["dappSeenAt"], timestamps),
  };
}

function readSessions(expectedEpoch: WalletEpoch = getWalletEpoch()): {
  sessions: DAppSession[];
  dropped: number;
} {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return { sessions: [], dropped: 0 };
  const parsed: unknown = JSON.parse(raw);
  if (!isArray(parsed)) {
    throw new Error("Invalid QRL Connect session store");
  }
  const now = Date.now();
  const sessions: DAppSession[] = [];
  let dropped = 0;
  for (const value of parsed) {
    const session = parseSession(value, expectedEpoch);
    if (!session || now - session.createdAt >= SESSION_TTL_MS) {
      dropped++;
      continue;
    }
    sessions.push(session);
  }
  return { sessions, dropped };
}

function writeSessions(
  sessions: DAppSession[],
  expectedEpoch: WalletEpoch,
): void {
  if (!isWalletEpochCurrent(expectedEpoch)) {
    throw new Error("Wallet identity changed before QRL Connect checkpoint");
  }
  const serialized = JSON.stringify(
    sessions.map((session) => ({ ...session, walletEpoch: expectedEpoch })),
  );
  localStorage.setItem(STORAGE_KEY, serialized);
  if (isWalletEpochCurrent(expectedEpoch)) return;

  // Remove only the exact checkpoint written by the stale tab. A newly paired
  // wallet at the newer epoch must not be erased by this cleanup.
  if (localStorage.getItem(STORAGE_KEY) === serialized) {
    localStorage.removeItem(STORAGE_KEY);
  }
  throw new Error("Wallet identity changed during QRL Connect checkpoint");
}

export const SessionStore = {
  /**
   * Remove only a store that contains no valid record for the current wallet
   * generation. The raw-value comparison prevents a delayed epoch listener
   * from deleting a fresh session written by another tab after this read.
   */
  clearStale(expectedEpoch: WalletEpoch = getWalletEpoch()): void {
    if (!isWalletEpochCurrent(expectedEpoch)) return;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return;

    let containsCurrentSession = false;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isArray(parsed)) {
        containsCurrentSession = parsed.some(
          (value) => parseSession(value, expectedEpoch) !== null,
        );
      }
    } catch {
      // A malformed store has no restorable current-epoch session.
    }
    if (containsCurrentSession || !isWalletEpochCurrent(expectedEpoch)) return;
    if (localStorage.getItem(STORAGE_KEY) === raw) {
      localStorage.removeItem(STORAGE_KEY);
    }
  },

  /**
   * Delete legacy, expired, or malformed entries after the service has
   * acquired origin-wide ownership. getAll() stays read-only so a non-owner
   * tab cannot race an active counter checkpoint.
   */
  prune(expectedEpoch: WalletEpoch = getWalletEpoch()): void {
    const rawBefore = localStorage.getItem(STORAGE_KEY);
    try {
      if (!isWalletEpochCurrent(expectedEpoch)) {
        throw new Error(
          "Wallet identity changed before QRL Connect maintenance",
        );
      }
      const { sessions, dropped } = readSessions(expectedEpoch);
      if (dropped === 0) return;
      if (sessions.length === 0) {
        if (
          isWalletEpochCurrent(expectedEpoch) &&
          localStorage.getItem(STORAGE_KEY) === rawBefore
        ) {
          localStorage.removeItem(STORAGE_KEY);
        }
      } else {
        writeSessions(sessions, expectedEpoch);
      }
    } catch (err) {
      // Corrupt or unrewritable storage must never preserve a raw session key
      // whose counters cannot be validated. Best effort is to invalidate the
      // whole QRL Connect store, then surface the maintenance failure.
      try {
        if (
          isWalletEpochCurrent(expectedEpoch) &&
          localStorage.getItem(STORAGE_KEY) === rawBefore
        ) {
          localStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        // The service still refuses to restore anything getAll() cannot parse.
      }
      throw err;
    }
  },

  save(
    session: DAppSession,
    expectedEpoch: WalletEpoch = getWalletEpoch(),
  ): void {
    const normalizedDAppInfo =
      typeof session.originatorInfoReceived === "boolean"
        ? normalizeDAppInfoForState(
            session.dappInfo,
            session.originatorInfoReceived,
          )
        : null;
    if (
      typeof session.accountAuthorized !== "boolean" ||
      typeof session.originatorInfoReceived !== "boolean" ||
      !normalizedDAppInfo ||
      !sessionIdMatchesKeyExchange(session.id, session.keyExchange) ||
      !isSafeRelayUrl(session.relayUrl) ||
      (session.accountAuthorized
        ? !isQrlAccount(session.connectedAccount)
        : session.connectedAccount !== "")
    ) {
      throw new Error("QRL Connect session has an invalid connected account");
    }
    if (
      !isPersistedSessionEncodingValid(session.keyExchange) ||
      !isSessionChainId(session.chainId) ||
      !Object.values(SessionStatus).includes(session.status) ||
      parseSessionTimestamps(session.createdAt, session.lastActivity) === null
    ) {
      throw new Error("QRL Connect session has invalid persisted state");
    }
    // Use the strict reader here instead of getAll(): getAll() intentionally
    // fails closed to [] for the reconnect UI, but swallowing a storage read
    // error during a checkpoint could overwrite unrelated sessions.
    const { sessions } = readSessions(expectedEpoch);
    const { delivery: rawDelivery, ...sessionWithoutDelivery } = session;
    const delivery = parseDelivery(rawDelivery);
    const boundSession: DAppSession = {
      ...sessionWithoutDelivery,
      dappInfo: normalizedDAppInfo,
      walletEpoch: expectedEpoch,
      ...(delivery ? { delivery } : {}),
    };
    const index = sessions.findIndex((s) => s.id === session.id);
    if (index >= 0) {
      sessions[index] = boundSession;
    } else {
      sessions.push(boundSession);
    }
    writeSessions(sessions, expectedEpoch);
  },

  getAll(): DAppSession[] {
    try {
      // Reads stay side-effect free. In particular, a non-owner wallet tab
      // must not race the active tab by rewriting the shared session array
      // while merely filtering legacy/expired records for display.
      const { sessions } = readSessions();
      return sessions;
    } catch {
      return [];
    }
  },

  get(channelId: string): DAppSession | null {
    return SessionStore.getAll().find((s) => s.id === channelId) || null;
  },

  remove(
    channelId: string,
    expectedEpoch: WalletEpoch = getWalletEpoch(),
  ): void {
    if (!isWalletEpochCurrent(expectedEpoch)) return;
    try {
      const sessions = readSessions(expectedEpoch).sessions.filter(
        (s) => s.id !== channelId,
      );
      writeSessions(sessions, expectedEpoch);
    } catch (err) {
      // A stale counter record is more dangerous than losing other reconnect
      // records. removeItem() still succeeds for the common quota-exhaustion
      // case where setItem() cannot rewrite the array, so invalidate the whole
      // QRL Connect store as a fail-closed fallback and surface the error.
      try {
        if (isWalletEpochCurrent(expectedEpoch))
          localStorage.removeItem(STORAGE_KEY);
      } catch {
        // The caller will also tombstone the relay channel and drop memory.
      }
      throw err;
    }
  },

  updateStatus(
    channelId: string,
    status: SessionStatus,
    expectedEpoch: WalletEpoch = getWalletEpoch(),
  ): void {
    const session = SessionStore.get(channelId);
    if (session) {
      session.status = status;
      session.lastActivity = Date.now();
      SessionStore.save(session, expectedEpoch);
    }
  },

  /** Note when the dApp was last in the channel. Touches no counter and no key. */
  updateDappSeen(
    channelId: string,
    seenAt: number,
    expectedEpoch: WalletEpoch = getWalletEpoch(),
  ): void {
    const session = SessionStore.get(channelId);
    if (!session) return;
    session.dappSeenAt = seenAt;
    session.lastActivity = Math.max(session.lastActivity, seenAt);
    SessionStore.save(session, expectedEpoch);
  },

  /** Calls back when another tab of this wallet changed the stored pairings. */
  watchOtherTabs(changed: () => void): () => void {
    if (typeof window === "undefined") return () => undefined;
    const onStorage = (event: StorageEvent): void => {
      // No key: the whole storage was cleared.
      if (event.key === STORAGE_KEY || event.key === null) changed();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  },

  clearAll(): void {
    localStorage.removeItem(STORAGE_KEY);
  },
};
