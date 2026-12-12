import type { BlockchainSelection } from "@/utils/storage/storage";
import { isRecord } from "@/utils/guards";
import { storageKeyForProfile } from "./storageKey";
import {
  canonicalChainId,
  MAINNET_V3_ID,
  NO_MAINNET_BUILD,
  TESTNET_V3_ID,
  v3HistoryNetwork,
} from "./deploymentProfile";

declare const __QRL_WALLET_PROFILE__: string | undefined;
declare const __QRL_NATIVE_BUILD__: boolean | undefined;
declare const __QRL_NATIVE_NETWORK__:
  | { chainId: string; genesisHash: string; networkProfile: string }
  | null
  | undefined;

export const IS_V3_PROFILE =
  typeof __QRL_WALLET_PROFILE__ !== "undefined" &&
  __QRL_WALLET_PROFILE__ === "v3-private";

/**
 * True for the desktop renderer and the app-embedded document. A native build
 * lists only its own network, VITE_V3_NATIVE_NETWORK.
 */
export const IS_NATIVE_BUILD =
  typeof __QRL_NATIVE_BUILD__ !== "undefined" && __QRL_NATIVE_BUILD__;

export const V3_UNSUPPORTED_SIGNER_MESSAGE =
  "Testnet v3 supports this web wallet and updated MyQRLWallet mobile, desktop and extension releases. Older native apps are not yet qualified.";

/**
 * The capability object the native app injects, or null outside it.
 *
 * Compatibility metadata only, and it is app-supplied, so every field is read
 * defensively. The single reader, because more than one thing on the page needs
 * a field out of it.
 */
export function readNativeCapabilities(): Record<string, unknown> | null {
  if (typeof window === "undefined") return null;
  try {
    const bridge = window.ReactNativeWebView;
    if (typeof bridge?.postMessage !== "function") return null;
    const json: unknown = bridge.injectedObjectJson?.();
    if (typeof json !== "string" || json.length > 4096) return null;
    const injected: unknown = JSON.parse(json);
    if (!isRecord(injected)) return null;
    const capabilities = injected["qrlWalletCapabilities"];
    return isRecord(capabilities) ? capabilities : null;
  } catch {
    return null;
  }
}

/** Compatibility metadata only. Native document binding and authentication still apply. */
export function isQualifiedV3NativeContext(): boolean {
  if (
    typeof window === "undefined" ||
    typeof __QRL_NATIVE_NETWORK__ === "undefined"
  )
    return false;
  const expected = __QRL_NATIVE_NETWORK__;
  if (
    !expected ||
    !expected.chainId ||
    !expected.genesisHash ||
    !expected.networkProfile
  )
    return false;
  try {
    if (window.top !== window || !navigator.userAgent.includes("MyQRLWallet"))
      return false;
    const record = readNativeCapabilities();
    if (record === null) return false;
    return (
      record["bridgeVersion"] === 1 &&
      record["addressScheme"] === "qip55-64" &&
      record["networkProfile"] === expected.networkProfile &&
      record["chainId"] === expected.chainId &&
      record["genesisHash"] === expected.genesisHash
    );
  } catch {
    return false;
  }
}

export const profileStorageKey = (key: string): string =>
  storageKeyForProfile(IS_V3_PROFILE, key);

/**
 * History route of this build's v3 test network. networks.ts sets it once from
 * the chain the build is pinned to; until then, and in every build that is not
 * pinned to the QRL v2.0 RC1 Testnet, it is the testnet route.
 */
let v3TestnetHistory: "testnet" | "rc1" = "testnet";

/** Called once by networks.ts with the chain ID of the v3 test network. */
export function setV3TestnetChain(expectedChainId: string): void {
  v3TestnetHistory = v3HistoryNetwork(expectedChainId);
}

export function historyNetwork(
  blockchain: BlockchainSelection,
): "testnet" | "rc1" | "mainnet" | null {
  if (IS_V3_PROFILE) {
    if (blockchain === TESTNET_V3_ID) return v3TestnetHistory;
    return !NO_MAINNET_BUILD && blockchain === MAINNET_V3_ID ? "mainnet" : null;
  }
  if (blockchain === "TEST_NET") return "testnet";
  return !NO_MAINNET_BUILD && blockchain === "MAIN_NET" ? "mainnet" : null;
}

/**
 * True when the desktop shell advertises a network (window.qrlWallet.network)
 * other than the one this renderer was built for. A shell that predates the
 * metadata advertises none and keeps working as before.
 */
function isDesktopNetworkMismatch(): boolean {
  const advertised = window.qrlWallet?.network;
  if (advertised === undefined) return false;
  const expected =
    typeof __QRL_NATIVE_NETWORK__ === "undefined" ? null : __QRL_NATIVE_NETWORK__;
  if (!expected || !isRecord(advertised)) return true;
  const genesisHash = advertised["genesisHash"];
  return !(
    advertised["networkProfile"] === expected.networkProfile &&
    canonicalChainId(advertised["chainId"]) === expected.chainId &&
    typeof genesisHash === "string" &&
    genesisHash.toLowerCase() === expected.genesisHash.toLowerCase()
  );
}

export function isUnsupportedV3Context(): boolean {
  return (
    IS_V3_PROFILE &&
    typeof window !== "undefined" &&
    ((!!window.qrlWallet && window.qrlWallet.addressScheme !== "qip55-64") ||
      (!!window.qrlWallet && isDesktopNetworkMismatch()) ||
      (!!window.ReactNativeWebView && !isQualifiedV3NativeContext()) ||
      (typeof navigator !== "undefined" &&
        navigator.userAgent.includes("MyQRLWallet") &&
        window.qrlWallet?.addressScheme !== "qip55-64" &&
        !isQualifiedV3NativeContext()))
  );
}

export function assertV3BrowserContext(): void {
  if (isUnsupportedV3Context()) throw new Error(V3_UNSUPPORTED_SIGNER_MESSAGE);
}

export function assertSupportedAccountSource(source: string): void {
  assertV3BrowserContext();
  if (
    IS_V3_PROFILE &&
    source !== "seed" &&
    source !== "extension" &&
    source !== "mobile"
  )
    throw new Error(V3_UNSUPPORTED_SIGNER_MESSAGE);
}
