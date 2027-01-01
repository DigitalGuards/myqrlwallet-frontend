import type { PersistedSession } from "./KeyExchange";
import type { WalletEpoch } from "@/utils/walletEpoch";

/** dApp metadata received during connection */
export interface DAppInfo {
  name: string;
  url: string;
  icon?: string;
  chainId: string;
  /**
   * Optional return-to-dApp target sent by the dApp in ORIGINATOR_INFO.
   * After the wallet resolves a restricted request, the native app opens
   * this so a same-device deep-link user is bounced back to the dApp.
   */
  redirectUrl?: string;
}

/**
 * A connected dApp session (persisted in localStorage).
 *
 * Storage v4 denotes PQP3-derived keys and checkpoints the AEAD counters after
 * every successful seal/open. Earlier records are deliberately dropped so a
 * pre-PQP3 key is never resumed after the capability-bound protocol upgrade.
 */
export interface DAppSession {
  version: 4;
  id: string;
  dappInfo: DAppInfo;
  /** True only after this session's qrl_requestAccounts was approved. */
  accountAuthorized: boolean;
  /** Exact account bound by that approval, or empty while unauthorized. */
  connectedAccount: string;
  /** Whether the first authenticated ORIGINATOR_INFO has been pinned. */
  originatorInfoReceived: boolean;
  keyExchange: PersistedSession;
  relayUrl?: string;
  status: SessionStatus;
  createdAt: number;
  lastActivity: number;
  /** Wallet identity generation that is allowed to restore this key. */
  walletEpoch?: WalletEpoch;
  /**
   * The canonical chain id the wallet last announced to this dApp (WALLET_INFO
   * or an approved wallet_switchQrlChain). Signing requests are refused on any
   * other chain. Records written before the wallet kept it have none.
   */
  chainId?: string;
  /**
   * Relay redelivery state for the receive direction: the relay's epoch and the
   * highest delivery number this wallet has processed in it. Written in the same
   * save as the receive counter. Records without it read as (null, 0).
   */
  delivery?: { epoch: string; last: number };
  /**
   * When the dApp was last in the relay channel, written every minute while it
   * is there. Records without it read as `lastActivity`.
   */
  dappSeenAt?: number;
}

/** A stored pairing and what the wallet knows about its dApp at this moment. */
export interface ListedSession extends DAppSession {
  dappSeenAt: number;
  /** The dApp is in the relay channel, as far as the wallet can see. */
  dappPresent: boolean;
}

export enum SessionStatus {
  CONNECTING = "connecting",
  KEY_EXCHANGE = "key_exchange",
  CONNECTED = "connected",
  RECONNECTING = "reconnecting",
  DISCONNECTED = "disconnected",
}

/** A pending JSON-RPC request from a dApp */
export interface PendingDAppRequest {
  id: string | number;
  sessionId: string;
  method: string;
  params?: unknown[];
  dappInfo: DAppInfo;
  timestamp: number;
}

/** Key-exchange message types (must match SDK) */
export enum KeyExchangeMessageType {
  SYN = "key_handshake_SYN",
  SYNACK = "key_handshake_SYNACK",
  ACK = "key_handshake_ACK",
}

/** Message types (must match SDK) */
export enum MessageType {
  KEY_EXCHANGE = "key_exchange",
  JSONRPC = "jsonrpc",
  WALLET_INFO = "wallet_info",
  ORIGINATOR_INFO = "originator_info",
  TERMINATE = "terminate",
  PING = "ping",
  READY = "ready",
}

/** Wire message format sent through the relay */
export interface RelayMessage {
  id: string;
  clientType: "dapp" | "wallet";
  message: string | object;
  /** Present only when the relay runs redelivery for this receiver. */
  deliveryEpoch?: string;
  deliveryNumber?: number;
}

/** The relay's redelivery answer in a join acknowledgement. */
export interface RedeliveryAck {
  epoch: string;
  through: number;
}

/** Relay redelivery state per channel (receiver rules C1 to C9). */
export interface DeliveryState {
  epoch: string | null;
  last: number;
}

const DELIVERY_EPOCH_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DELIVERY_NUMBER = 2 ** 48;

export function isDeliveryEpoch(value: unknown): value is string {
  return typeof value === "string" && DELIVERY_EPOCH_PATTERN.test(value);
}

export function isDeliveryCount(value: unknown, min: number): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= MAX_DELIVERY_NUMBER
  );
}

/** JSON-RPC request */
export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number;
  method: string;
  params?: unknown[];
}

/**
 * EIP-1193 code and message for a request the user declined: Reject pressed,
 * or the prompt closed or dismissed. Every other way a request can end in an
 * error carries its own code.
 */
export const USER_REJECTED_CODE = 4001;
export const USER_REJECTED_MESSAGE = "User rejected the request";

/** JSON-RPC code for a request the wallet failed to carry out. */
export const INTERNAL_ERROR_CODE = -32603;
/** JSON-RPC code for invalid method parameters. */
export const INVALID_PARAMS_CODE = -32602;
/** EIP-1193 code for an account or chain the session is not authorized for. */
export const UNAUTHORIZED_CODE = 4100;

/** JSON-RPC response */
export interface JsonRpcResponse {
  jsonrpc: string;
  id: string | number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
