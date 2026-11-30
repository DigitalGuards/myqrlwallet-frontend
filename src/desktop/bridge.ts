/**
 * Desktop (Electron) seam.
 *
 * When this web wallet runs as the renderer of the MyQRLWallet Electron
 * desktop app, NO secret key material (mnemonic, hex extended seed, ML-DSA-87
 * secret key) may ever be materialised in the renderer. Every key-touching
 * operation routes through the isolated signer in the main process via the
 * `window.qrlWallet` preload bridge.
 *
 * The web build does not inject `window.qrlWallet`, so `isDesktop` is false and
 * every call site falls through to its untouched web path. Nothing in this
 * module runs on the web build.
 *
 * Call sites do `if (isDesktop) return desktopSigner.X(...)` at the top of the
 * existing function; the web path below is left identical.
 */

// ---------------------------------------------------------------------------
// Bridge contract (mirror of window.qrlWallet). All methods async unless noted.
// ---------------------------------------------------------------------------

/** One provisioned desktop wallet (public data only). */
import { assertV3BrowserContext } from "@/config/runtimeProfile";
import { logWarning } from "@/utils/log";
import {
  INTERNAL_ERROR_CODE,
  USER_REJECTED_CODE,
  USER_REJECTED_MESSAGE,
} from "@/services/dappConnect/types";

export interface DesktopWalletInfo {
  address: string;
  /** True when this wallet's KEK is held by the OS keychain (macOS). */
  keychainBacked: boolean;
}

/** Signer wallet status snapshot returned by status/unlock/lock/create/import. */
export interface WalletStatus {
  hasWallet: boolean;
  locked: boolean;
  address: string;
  /** Epoch ms when the current unlock session expires, if unlocked. */
  unlockExpiresAt?: number;
  /** True when the seed is held by the OS keychain (macOS). */
  keychainBacked?: boolean;
  /** Every wallet on this device (multi-wallet desktops; absent on older mains). */
  wallets?: DesktopWalletInfo[];
  /** The active wallet's address (multi-wallet desktops; absent on older mains). */
  activeAddress?: string | null;
}

/** Unsigned transaction shape produced by the signer (nonce/gas/chainId filled in main). */
export interface UnsignedTransaction {
  from: string;
  to: string;
  /** Smallest-unit decimal string. */
  value: string;
  data?: string;
  nonce?: number | string;
  gas?: number | string;
  maxFeePerGas?: number | string;
  maxPriorityFeePerGas?: number | string;
  gasPrice?: number | string;
  chainId?: number | string;
  type?: string;
}

export type FeeLevelHint = "low" | "medium" | "high";

/** Result of a signing request handled by the signer (after its trusted confirm modal). */
export interface SignatureResult {
  kind: "transaction" | "message" | "typedData";
  signature: string;
  publicKey?: string;
  signer: string;
  /** Descriptor bytes as 0x-hex (absent on older desktop shells). */
  descriptor?: string;
  digest?: string;
  /** Scheme identifier for message/typedData (e.g. "QRL-SIGN-MSG-v1"). */
  schemeVersion?: string;
  /** Present for `kind: 'transaction'`: the broadcast-ready signed payload. */
  rawTransaction?: string;
}

/**
 * dApp-connect provenance attached to a signature request that originated
 * from a connected dApp session. Rendered by the desktop's trusted confirm
 * modal under an explicit "unverified, dApp-supplied" label. The desktop
 * schema is strict (bounded lengths, no control chars, http(s)-or-empty
 * url), so build values with {@link buildDappOrigin} rather than passing
 * raw ORIGINATOR_INFO through.
 */
export interface DAppOriginMeta {
  via: "dapp";
  name: string;
  url: string;
  channelId: string;
}

/**
 * Discriminated union of signature requests sent to the signer. `signer` on
 * the message/typedData arms names the account the caller intends to sign
 * with; the desktop signer rejects the request when it differs from the
 * unlocked session (transactions carry the same binding via tx.from).
 */
export type SignatureRequest =
  | { kind: "transaction"; tx: UnsignedTransaction; origin?: DAppOriginMeta }
  | {
      kind: "message";
      messageHex: string;
      signer: string;
      origin?: DAppOriginMeta;
    }
  | {
      kind: "typedData";
      payload: unknown;
      signer: string;
      origin?: DAppOriginMeta;
    };

export interface CreateWalletResult {
  status: WalletStatus;
  /** Returned ONCE for backup. The hexSeed is never returned to the renderer. */
  mnemonic: string;
}

/**
 * Capability flags the desktop shell advertises for OPTIONAL request fields.
 *
 * A compatibility hint. The shell's IPC schemas stay the authority on every
 * value, so this changes what the renderer may SEND and nothing about what the
 * shell accepts. Those schemas are strict, so an unknown key fails the whole
 * request, and a renderer newer than the shell hosting it must feature-detect
 * before adding a field. Every flag is optional here because a shell that
 * predates the flag exposes no `features` object at all.
 *
 * Packaged desktop builds always ship shell and renderer together (the desktop
 * builds this frontend checkout into its `out/renderer`), so the skew these
 * guards cover is a development or hand-assembled pairing.
 */
export interface QrlWalletFeatures {
  /** `buildTransaction` accepts an optional dApp-requested `gas` limit. */
  readonly dappGasLimit?: boolean;
}

/**
 * The preload-exposed bridge. Mirrors the signer contract documented in the
 * desktop app. Kept structural (no class) so the preload's plain object
 * satisfies it.
 */
export interface QrlWalletBridge {
  /** Resolved renderer language: en, de, es, ru or zh-CN. Called once after
   * startup resolution and on each change. Older shells may omit this method. */
  setLanguage?(language: import("@/i18n/languages").Language): void | Promise<void>;
  /**
   * The main process's theme choice and what it resolved to. A plain value
   * present before the first script runs; absent on shells that predate it.
   * When present the main process is the source of truth for the theme.
   */
  readonly theme?: unknown;
  /** Renderer to main: the user picked a theme in the Theme row. */
  setTheme?(theme: import("@/theme/values").ThemePreference): void | Promise<void>;
  /** Main to renderer: the choice changed elsewhere, or the OS flipped. */
  onThemeChanged?(callback: (state: unknown) => void): () => void;
  readonly addressScheme?: "qip55-64";
  /** Optional-field capability flags; absent on shells that predate them. */
  readonly features?: QrlWalletFeatures;
  /**
   * The network the shell was built for, in the native capability shape
   * (networkProfile v3-private or v3-mainnet, hex chain id, lowercase genesis
   * hash). Compatibility metadata; absent on shells that predate it.
   */
  readonly network?: unknown;
  createWallet(args: {
    password: string;
    useKeychain?: boolean;
  }): Promise<CreateWalletResult>;
  /** Import from a mnemonic OR a 51-byte hex extended seed (exactly one). */
  importWallet(args: {
    mnemonic?: string;
    hexSeed?: string;
    password: string;
    useKeychain?: boolean;
  }): Promise<WalletStatus>;
  /** Omit password to attempt an OS keychain unlock (macOS); omit address to
   * unlock the active wallet. */
  unlock(args?: { password?: string; address?: string }): Promise<WalletStatus>;
  lock(): Promise<WalletStatus>;
  /** Destructively remove ONE wallet from this device (the active one when
   * argless): delete its seed + clear its keychain entry. Requires re-import. */
  removeWallet(args?: { address?: string }): Promise<WalletStatus>;
  getStatus(): Promise<WalletStatus>;
  /** Every wallet on this device + the active one. */
  listWallets(): Promise<{
    wallets: DesktopWalletInfo[];
    active: string | null;
  }>;
  /** Switch the active wallet. When the session belongs to a different account
   * the desktop locks and raises its native unlock window. */
  setActiveWallet(args: { address: string }): Promise<WalletStatus>;
  hasWallet(): Promise<boolean>;
  getBalance(args: {
    address: string;
  }): Promise<{ address: string; balance: string }>;
  buildTransaction(args: {
    from: string;
    to: string;
    /** Smallest-unit decimal string. */
    value: string;
    feeLevel?: FeeLevelHint;
    data?: string;
    /**
     * A dApp-requested gas limit as a canonical positive decimal string. Main
     * builds with max(this, its own buffered estimate), bounded by the block
     * gas limit. Send it ONLY when `features.dappGasLimit` is set: an older
     * shell's strict schema rejects the whole request over the unknown key.
     */
    gas?: string;
  }): Promise<UnsignedTransaction>;
  requestSignature(request: SignatureRequest): Promise<SignatureResult>;
  sendRawTransaction(args: {
    rawTx: string;
  }): Promise<{ transactionHash: string }>;
  /** Surface the wallet window (taskbar flash / dock bounce, no focus steal)
   * because a dApp request needs the user. Rate-limited by main. Optional:
   * absent on desktop shells that predate dApp-connect. */
  dappRequestAttention?(): Promise<void>;
  /** Ask main to show/focus the native desktop settings window (auto-lock,
   * biometric unlock, protocol handler). No data crosses; main refuses while
   * locked. Optional: absent on desktop shells that predate the settings
   * window. */
  openDesktopSettings?(): Promise<void>;
  onLockStateChanged(cb: (locked: boolean) => void): () => void;
  /** Subscribe to qrlconnect:// URIs arriving via the OS protocol handler.
   * Returns an unsubscribe. Optional: absent on desktop shells that predate
   * dApp-connect. */
  onDAppConnectUri?(cb: (uri: string) => void): () => void;
}

declare global {
  interface Window {
    qrlWallet?: QrlWalletBridge;
  }
}

// ---------------------------------------------------------------------------
// Detection + typed accessor
// ---------------------------------------------------------------------------

/**
 * True only when the renderer is hosted by the Electron desktop app, which
 * injects `window.qrlWallet` from its preload. Computed once at module load:
 * the bridge is present for the lifetime of the renderer or not at all, so a
 * snapshot avoids re-reading `window` on every call site.
 */
export const isDesktop: boolean =
  typeof window !== "undefined" &&
  Boolean(window.qrlWallet);

/**
 * Typed accessor for the bridge. Throws if absent so a desktop-only path that
 * somehow runs without the bridge fails loudly instead of leaking to a web
 * fallback.
 */
export function qrlWallet(): QrlWalletBridge {
  assertV3BrowserContext();
  const bridge = typeof window !== "undefined" ? window.qrlWallet : undefined;
  if (!bridge) {
    throw new Error("desktop: window.qrlWallet bridge is not available");
  }
  return bridge;
}

/** Map desktop IPC failures to a short dApp-facing signing error. */
export function desktopSigningError(error: unknown): {
  code: number;
  message: string;
} {
  let message = error instanceof Error ? error.message
    : typeof error === "string" ? error : "";
  const wrapper =
    /^(?:Error:\s*)?Error invoking remote method (?:'[^']+'|"[^"]+"):\s*(?:Error:\s*)?/;
  while (wrapper.test(message)) message = message.replace(wrapper, "");
  message = message.trim();
  if (
    /^user (?:rejected (?:signature|the request)|cancelled signature|canceled signature)\.?$/i.test(message)
  ) {
    return { code: USER_REJECTED_CODE, message: USER_REJECTED_MESSAGE };
  }
  const firstLine = message.split(/\r?\n/)[0]?.trim() || "Desktop signing failed";
  return {
    code: INTERNAL_ERROR_CODE,
    message: firstLine.length > 240 ? `${firstLine.slice(0, 237)}...` : firstLine,
  };
}

// ---------------------------------------------------------------------------
// dApp origin sanitiser
// ---------------------------------------------------------------------------

/**
 * True when a Unicode code point is permitted by Desktop's DAPP_NAME_SAFE
 * schema: excludes C0/C1 controls, DEL, Unicode line/paragraph separators
 * (U+2028/U+2029), bidi marks (U+200E/U+200F), bidi embeddings/overrides
 * (U+202A-U+202E), and bidi isolates (U+2066-U+2069).
 */
function isAllowedDappNameCodePoint(codePoint: number): boolean {
  if (codePoint <= 0x1f) return false;
  if (codePoint >= 0x7f && codePoint <= 0x9f) return false;
  if (codePoint === 0x200e || codePoint === 0x200f) return false;
  if (codePoint === 0x2028 || codePoint === 0x2029) return false;
  if (codePoint >= 0x202a && codePoint <= 0x202e) return false;
  if (codePoint >= 0x2066 && codePoint <= 0x2069) return false;
  return true;
}

/** Truncate to at most `maxUtf16Length` UTF-16 units without splitting astral pairs. */
function clampUtf16CodePoints(value: string, maxUtf16Length: number): string {
  let out = "";
  for (const ch of value) {
    if (out.length + ch.length > maxUtf16Length) break;
    out += ch;
  }
  return out;
}

/**
 * Build a desktop-schema-safe origin block from dApp-supplied session info.
 * The desktop main process zod-rejects oversized, control/bidi-bearing, or
 * non-http(s) values outright, so sanitise here: strip every forbidden code
 * point, clamp cleanly within 64 UTF-16 units, and map an unusable URL to ''
 * (the confirm modal shows "(not provided)"). Returns undefined only when the
 * channelId itself is unusable, in which case the request proceeds without
 * provenance.
 */
export function buildDappOrigin(
  name: string | undefined,
  url: string | undefined,
  channelId: string,
): DAppOriginMeta | undefined {
  if (!/^[0-9a-fA-F-]{1,64}$/.test(channelId)) return undefined;
  const filtered = Array.from(name ?? "")
    .filter((character) => {
      const cp = character.codePointAt(0);
      return cp !== undefined && isAllowedDappNameCodePoint(cp);
    })
    .join("")
    .trim();
  const cleanName = clampUtf16CodePoints(filtered, 64).trim() || "Unknown dApp";
  let cleanUrl = "";
  // Validate the WHOLE url, then accept it only if it is a well-formed http(s)
  // URL within the schema's 256-char cap. Slicing before parsing would truncate
  // a long-but-valid URL into junk (dropped to '' or, worse, a valid-but-wrong
  // prefix), so an over-cap URL maps cleanly to '' instead.
  if (url && url.length <= 256) {
    try {
      const proto = new URL(url).protocol;
      if (proto === "https:" || proto === "http:") cleanUrl = url;
    } catch {
      /* unusable URL: leave '' */
    }
  }
  return { via: "dapp", name: cleanName, url: cleanUrl, channelId };
}

// ---------------------------------------------------------------------------
// Optional-field capability gate
// ---------------------------------------------------------------------------

/**
 * Whether this desktop shell's `buildTransaction` understands a dApp-requested
 * gas limit.
 *
 * The desktop IPC schema is strict, so sending `gas` to a shell that predates
 * the field would make it reject the whole build and strand the dApp request.
 * A false reading degrades to the shell's own estimate, which is exactly the
 * behaviour before the field existed.
 */
export function supportsDappGasLimit(): boolean {
  return qrlWallet().features?.dappGasLimit === true;
}

/**
 * The `gas` spread for a `buildTransaction` payload: the field when there is a
 * limit to forward AND this shell understands it, and nothing at all otherwise.
 * Spreading an empty object keeps the key absent; passing an explicit
 * `undefined` would still add it, and `.strict()` on the desktop side
 * inspects keys.
 */
function dappGasField(
  bridge: QrlWalletBridge,
  gas: string | undefined,
): { gas?: string } | Record<string, never> {
  if (gas === undefined) return {};
  if (bridge.features?.dappGasLimit !== true) {
    logWarning(
      "desktop: this shell ignores dApp gas limits (features.dappGasLimit missing); building with its own estimate",
    );
    return {};
  }
  return { gas };
}

// ---------------------------------------------------------------------------
// High-level adapter used by call sites
// ---------------------------------------------------------------------------

/**
 * Thin adapter over the bridge with the high-level helpers the call sites use.
 * Each helper keeps key material in the signer: the renderer only ever sees
 * public addresses, unsigned/signed transaction blobs, and signatures.
 */
export const desktopSigner = {
  /** Provision a fresh wallet. Returns the one-time mnemonic for backup. */
  async createWallet(
    password: string,
    useKeychain?: boolean,
  ): Promise<CreateWalletResult> {
    return qrlWallet().createWallet({ password, useKeychain });
  },

  /** Import an existing wallet from its mnemonic OR its hex extended seed
   * (exactly one). The signer regenerates the canonical mnemonic from a hex
   * seed, so both routes store an identical encrypted envelope. */
  async importWallet(
    source: { mnemonic?: string; hexSeed?: string },
    password: string,
    useKeychain?: boolean,
  ): Promise<WalletStatus> {
    return qrlWallet().importWallet({ ...source, password, useKeychain });
  },

  /** Unlock the signer session. Omit password for an OS keychain unlock. */
  async unlock(password?: string): Promise<WalletStatus> {
    return qrlWallet().unlock(
      password === undefined ? undefined : { password },
    );
  },

  /** Lock the signer session (keeps the seed, drops the in-memory session). */
  async lock(): Promise<WalletStatus> {
    return qrlWallet().lock();
  },

  /** Destructively remove ONE wallet from this device (the active one when no
   * address is given). The caller still clears the renderer's local account
   * state for that account. */
  async removeWallet(address?: string): Promise<WalletStatus> {
    return qrlWallet().removeWallet(
      address === undefined ? undefined : { address },
    );
  },

  /** Every wallet on this device + the active one. */
  async listWallets(): Promise<{
    wallets: DesktopWalletInfo[];
    active: string | null;
  }> {
    return qrlWallet().listWallets();
  },

  /** Switch the active desktop wallet. When the signer session belongs to a
   * different account the desktop locks and raises its native unlock window
   * (each wallet unlocks with its own password). */
  async setActiveWallet(address: string): Promise<WalletStatus> {
    return qrlWallet().setActiveWallet({ address });
  },

  async getStatus(): Promise<WalletStatus> {
    return qrlWallet().getStatus();
  },

  async hasWallet(): Promise<boolean> {
    return qrlWallet().hasWallet();
  },

  /** Balance in smallest-unit decimal string for the given address. */
  async getBalance(address: string): Promise<string> {
    const result = await qrlWallet().getBalance({ address });
    return result.balance;
  },

  /**
   * Build (in main), confirm + sign (signer modal), then broadcast a
   * transaction. `value`/`data` are pure renderer-side inputs; nonce, gas and
   * chainId are filled by main. Returns the broadcast transaction hash.
   */
  async signAndSendTransaction(
    args: {
      from: string;
      to: string;
      /** Smallest-unit decimal string. */
      value: string;
      data?: string;
      feeLevel?: FeeLevelHint;
      /** Canonical positive decimal dApp-requested gas limit; see
       * {@link supportsDappGasLimit}. */
      gas?: string;
    },
    origin?: DAppOriginMeta,
    options?: {
      validateBuiltTransaction?: (tx: UnsignedTransaction) => void;
    },
  ): Promise<{ transactionHash: string }> {
    const bridge = qrlWallet();
    const tx = await bridge.buildTransaction({
      from: args.from,
      to: args.to,
      value: args.value,
      data: args.data,
      feeLevel: args.feeLevel,
      ...dappGasField(bridge, args.gas),
    });
    options?.validateBuiltTransaction?.(tx);
    const signed = await bridge.requestSignature({
      kind: "transaction",
      tx,
      origin,
    });
    if (!signed.rawTransaction) {
      throw new Error("desktop: signer returned no raw transaction");
    }
    return bridge.sendRawTransaction({ rawTx: signed.rawTransaction });
  },

  /**
   * Build + confirm + sign a transaction WITHOUT broadcasting. Used by the
   * dApp `qrl_signTransaction` path which returns the raw tx to the dApp.
   */
  async signTransactionOnly(
    args: {
      from: string;
      to: string;
      /** Smallest-unit decimal string. */
      value: string;
      data?: string;
      feeLevel?: FeeLevelHint;
      /** Canonical positive decimal dApp-requested gas limit; see
       * {@link supportsDappGasLimit}. */
      gas?: string;
    },
    origin?: DAppOriginMeta,
    options?: {
      validateBuiltTransaction?: (tx: UnsignedTransaction) => void;
    },
  ): Promise<string> {
    const bridge = qrlWallet();
    const tx = await bridge.buildTransaction({
      from: args.from,
      to: args.to,
      value: args.value,
      data: args.data,
      feeLevel: args.feeLevel,
      ...dappGasField(bridge, args.gas),
    });
    options?.validateBuiltTransaction?.(tx);
    const signed = await bridge.requestSignature({
      kind: "transaction",
      tx,
      origin,
    });
    if (!signed.rawTransaction) {
      throw new Error("desktop: signer returned no raw transaction");
    }
    return signed.rawTransaction;
  },

  /**
   * Sign a hex-encoded message via the signer's trusted modal. `signer` is the
   * account the caller intends to sign with; the desktop signer rejects the
   * request when it differs from the unlocked session, so a renderer/signer
   * account divergence can never yield a signature from the wrong key.
   */
  async signMessage(
    messageHex: string,
    signer: string,
    origin?: DAppOriginMeta,
  ): Promise<SignatureResult> {
    return qrlWallet().requestSignature({
      kind: "message",
      messageHex,
      signer,
      origin,
    });
  },

  /**
   * Sign typed data in the isolated signer, which picks the scheme version
   * from the payload and shows the request on its trusted confirm window.
   * Carries the same signer binding as signMessage.
   */
  async signTypedData(
    payload: unknown,
    signer: string,
    origin?: DAppOriginMeta,
  ): Promise<SignatureResult> {
    return qrlWallet().requestSignature({
      kind: "typedData",
      payload,
      signer,
      origin,
    });
  },

  /**
   * Ask main to surface the wallet window because a dApp request is waiting
   * (taskbar flash / dock bounce; rate-limited in main). Optional-called so a
   * renderer paired with an older desktop shell degrades to a no-op.
   */
  async dappRequestAttention(): Promise<void> {
    await qrlWallet().dappRequestAttention?.();
  },

  /**
   * Show/focus the native desktop security settings window (auto-lock,
   * biometric unlock, protocol handler, remove account). Optional-called so a
   * renderer paired with an older desktop shell degrades to a no-op.
   */
  async openDesktopSettings(): Promise<void> {
    const bridge = qrlWallet();
    if (typeof bridge.openDesktopSettings !== "function") {
      // Dev-only skew (bundled renderers ship with their shell): make the
      // silent degrade visible instead of a dead Settings button.
      logWarning(
        "desktop: this shell has no settings window (openDesktopSettings missing)",
      );
      return;
    }
    await bridge.openDesktopSettings();
  },

  /**
   * Subscribe to qrlconnect:// URIs from the OS protocol handler. Returns an
   * unsubscribe; a no-op unsubscribe when the shell predates the feature.
   */
  onDAppConnectUri(cb: (uri: string) => void): () => void {
    const bridge = qrlWallet();
    if (typeof bridge.onDAppConnectUri !== "function") return () => undefined;
    return bridge.onDAppConnectUri(cb);
  },

  /** Broadcast an already-signed raw transaction. */
  async sendRawTransaction(
    rawTx: string,
  ): Promise<{ transactionHash: string }> {
    return qrlWallet().sendRawTransaction({ rawTx });
  },

  /** Subscribe to lock-state changes pushed by main. Returns an unsubscribe fn. */
  onLockStateChanged(cb: (locked: boolean) => void): () => void {
    return qrlWallet().onLockStateChanged(cb);
  },
} as const;
