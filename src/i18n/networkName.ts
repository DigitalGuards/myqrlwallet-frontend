import englishCommon from "@/locales/en/common.json";

/**
 * Built-in network identities and the catalogue key of each display name. The
 * identities stay as configured: deployment profiles, stored sessions and service
 * messages carry them. Only the text a person reads comes from the catalogue.
 */
const BUILT_IN = {
  "QRL 2.0 Mainnet": "common:mainnetFull",
  "QRL 2.0 Testnet": "common:testnetFull",
  "QRL Testnet v3 (Private)": "common:testnetV3",
  "QRL v2.0 RC1 Testnet": "common:testnetRc1",
} as const;

type BuiltInName = keyof typeof BUILT_IN;
type DisplayKey = (typeof BUILT_IN)[BuiltInName];

const ENGLISH: Record<DisplayKey, string> = {
  "common:mainnetFull": englishCommon.mainnetFull,
  "common:testnetFull": englishCommon.testnetFull,
  "common:testnetV3": englishCommon.testnetV3,
  "common:testnetRc1": englishCommon.testnetRc1,
};

function isBuiltIn(name: string): name is BuiltInName {
  return Object.prototype.hasOwnProperty.call(BUILT_IN, name);
}

/** Preserve configured identities while localizing the built-in display names. */
export function networkName(
  name: string,
  t: (key: DisplayKey) => string,
): string {
  return isBuiltIn(name) ? t(BUILT_IN[name]) : name;
}

/** English display name, for text that is English by contract (answers sent to dApps). */
export function englishNetworkName(name: string): string {
  return isBuiltIn(name) ? ENGLISH[BUILT_IN[name]] : name;
}
