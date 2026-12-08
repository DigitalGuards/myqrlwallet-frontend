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
} as const;

type BuiltInName = keyof typeof BUILT_IN;
type DisplayKey = (typeof BUILT_IN)[BuiltInName];
type EnglishKey<K> = K extends `common:${infer Key}` ? Key : never;

function isBuiltIn(name: string): name is BuiltInName {
  return Object.prototype.hasOwnProperty.call(BUILT_IN, name);
}

function englishKey<K extends DisplayKey>(key: K): EnglishKey<K> {
  return key.slice("common:".length) as EnglishKey<K>;
}

/** Preserve configured identities while localizing the built-in display names. */
export function networkName(name: string, t: (key: DisplayKey) => string): string {
  return isBuiltIn(name) ? t(BUILT_IN[name]) : name;
}

/** English display name, for text that is English by contract (answers sent to dApps). */
export function englishNetworkName(name: string): string {
  return isBuiltIn(name) ? englishCommon[englishKey(BUILT_IN[name])] : name;
}
