/**
 * Connection events for the phone app's diagnostics.
 *
 * Fire-and-forget: every call is guarded, never throws into the connect code,
 * never awaits, and returns at once unless the app advertised
 * `connectDiagnostics`. The payload is built from fixed words and two numbers;
 * nothing the dApp or the relay supplied (addresses, origins, error texts, method
 * names, channel ids) ever reaches it. `tag` is the first four hex characters of
 * the SHA-256 of the channel id, which ties the lines of one pairing together.
 */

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

// SHA-256 (FIPS 180-4), synchronous so a tag never needs an await.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15] ?? 0;
      const b = w[i - 2] ?? 0;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a: number = h[0] ?? 0;
    let b: number = h[1] ?? 0;
    let c: number = h[2] ?? 0;
    let d: number = h[3] ?? 0;
    let e: number = h[4] ?? 0;
    let f: number = h[5] ?? 0;
    let g: number = h[6] ?? 0;
    let hh: number = h[7] ?? 0;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1: number = (hh + s1 + ch + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0: number = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2: number = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = ((h[0] ?? 0) + a) >>> 0; h[1] = ((h[1] ?? 0) + b) >>> 0;
    h[2] = ((h[2] ?? 0) + c) >>> 0; h[3] = ((h[3] ?? 0) + d) >>> 0;
    h[4] = ((h[4] ?? 0) + e) >>> 0; h[5] = ((h[5] ?? 0) + f) >>> 0;
    h[6] = ((h[6] ?? 0) + g) >>> 0; h[7] = ((h[7] ?? 0) + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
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

function enabled(): boolean {
  return isInNativeApp() && readNativeCapabilities()?.['connectDiagnostics'] === true;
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
