/**
 * Connection events for the phone app's diagnostics.
 *
 * Fire-and-forget: every call is guarded, never throws into the connect code,
 * never awaits, and returns at once unless the app advertised
 * `connectDiagnostics`. The payload is built from fixed words and two numbers;
 * nothing the dApp or the relay supplied (addresses, origins, error texts, method
 * names, channel ids) ever reaches it. `tag` is the first four hex characters of
 * the SHA-256 of the channel id, which ties the lines of one pairing together.
 *
 * Note: `rejoin_abandoned` covers both socket reconnects given up (`n` = 4) and
 * channel rejoins given up (`n` = 6). They differ only in `n`; a separate word
 * needs an app change and is a follow-up.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { readNativeCapabilities } from '@/config/runtimeProfile';
import { isInNativeApp, sendToNative } from '@/utils/nativeApp';

export type ConnectDiagnosticEvent =
  | 'socket_up'
  | 'socket_down'
  | 'join_ok'
  | 'join_refused'
  | 'rejoin_abandoned'
  | 'request_in'
  | 'request_out'
  | 'send_ack_timeout'
  | 'fail_closed'
  | 'decrypt_failure'
  | 'terminate_sent'
  | 'terminate_received'
  | 'session_removed'
  | 'redelivery_list'
  | 'dapp_left'
  | 'dapp_back';

const EVENTS: ReadonlySet<string> = new Set<ConnectDiagnosticEvent>([
  'socket_up',
  'socket_down',
  'join_ok',
  'join_refused',
  'rejoin_abandoned',
  'request_in',
  'request_out',
  'send_ack_timeout',
  'fail_closed',
  'decrypt_failure',
  'terminate_sent',
  'terminate_received',
  'session_removed',
  'redelivery_list',
  'dapp_left',
  'dapp_back',
]);

const CODES: Readonly<Partial<Record<ConnectDiagnosticEvent, readonly string[]>>> = {
  join_refused: ['wallet_already_connected', 'other'],
  request_in: ['accounts', 'transaction', 'sign', 'chain', 'other'],
  request_out: ['approved', 'declined', 'error'],
  fail_closed: [
    'send_outcome_unknown',
    'chain_id_unavailable',
    'checkpoint_failed',
    'origin_invalid',
    'origin_changed',
    'status_persist_failed',
    'encrypt_failed',
  ],
  session_removed: ['user', 'dapp', 'stale', 'desync', 'fail_closed', 'epoch'],
};

export type ConnectDiagnosticCode =
  | 'wallet_already_connected'
  | 'other'
  | 'accounts'
  | 'transaction'
  | 'sign'
  | 'chain'
  | 'approved'
  | 'declined'
  | 'error'
  | 'send_outcome_unknown'
  | 'chain_id_unavailable'
  | 'checkpoint_failed'
  | 'origin_invalid'
  | 'origin_changed'
  | 'status_persist_failed'
  | 'encrypt_failed'
  | 'user'
  | 'dapp'
  | 'stale'
  | 'desync'
  | 'fail_closed'
  | 'epoch';

/** Class of a dApp request, from its method. Only the class leaves this module. */
export function requestClass(method: string): ConnectDiagnosticCode {
  switch (method) {
    case 'qrl_requestAccounts':
      return 'accounts';
    case 'qrl_sendTransaction':
    case 'qrl_signTransaction':
      return 'transaction';
    case 'qrl_signMessage':
    case 'qrl_signTypedData':
      return 'sign';
    case 'wallet_switchQrlChain':
    case 'qrl_chainId':
      return 'chain';
    default:
      return 'other';
  }
}

/** The relay's refusal text mapped to the fixed word. */
export function joinRefusalCode(message: string): ConnectDiagnosticCode {
  return message === 'A wallet participant is already connected'
    ? 'wallet_already_connected'
    : 'other';
}

export function sha256Hex(input: string): string {
  return Array.from(sha256(new TextEncoder().encode(input)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

const tags = new Map<string, string>();
const MAX_TAGS = 64;

function tagOf(channelId: string): string {
  const known = tags.get(channelId);
  if (known !== undefined) return known;
  const tag = sha256Hex(channelId).slice(0, 4);
  if (tags.size >= MAX_TAGS) tags.clear();
  tags.set(channelId, tag);
  return tag;
}

let capabilityConfirmed = false;

/** Test seam: forget the remembered capability. */
export function resetConnectDiagnosticsForTests(): void {
  capabilityConfirmed = false;
  tags.clear();
}

function enabled(): boolean {
  // The cheap test first; a positive capability is kept for the life of the page.
  if (!isInNativeApp()) return false;
  if (capabilityConfirmed) return true;
  const on = readNativeCapabilities()?.['connectDiagnostics'] === true;
  if (on) capabilityConfirmed = true;
  return on;
}

/**
 * Report one connection event. `channelId` only feeds the tag. Never throws,
 * never awaits, and does nothing without the capability.
 */
export function connectDiagnostic(
  event: ConnectDiagnosticEvent,
  channelId?: string | null,
  extra?: { n?: number; code?: ConnectDiagnosticCode },
): void {
  try {
    if (!enabled() || !EVENTS.has(event)) return;
    const payload: { event: ConnectDiagnosticEvent; tag?: string; n?: number; code?: string } = {
      event,
    };
    if (typeof channelId === 'string' && channelId.length > 0) payload.tag = tagOf(channelId);
    const n = extra?.n;
    if (typeof n === 'number' && Number.isFinite(n)) {
      payload.n = Math.min(9999, Math.max(0, Math.trunc(n)));
    }
    const allowed = CODES[event];
    const code = extra?.code;
    if (allowed !== undefined && typeof code === 'string' && allowed.includes(code)) {
      payload.code = code;
    }
    sendToNative('CONNECT_DIAGNOSTIC', payload);
  } catch {
    // Diagnostics never affect the connection.
  }
}
