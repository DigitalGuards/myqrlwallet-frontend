/**
 * The production configuration the embedded build ships with.
 *
 * The embedded document is bundled into the mobile app, so it has to carry its
 * own settings. The hosted builds get theirs from a `.env` on the deployment
 * host; a build from a clean checkout has none and silently falls back to the
 * default v2 profile. That is not a theoretical gap: a device test of the first
 * embedded document ran the v2 profile, so `SEED_STORED` arrived with
 * blockchain `TEST_NET` while the native app requires `TEST_NET_V3`, and PIN
 * setup failed.
 *
 * Every value here is public configuration that the live qrlwallet.com bundle
 * already publishes to every visitor. Nothing secret belongs in this file, and
 * nothing secret can be added to it by accident: `VITE_SEED` and the rest of
 * the forbidden key names are rejected by `envExposureGuard` in the base Vite
 * config, and `assertEmbeddedProfile` below rejects anything that is not the
 * v3 profile this build is meant to ship.
 *
 * Only `config/vite.config.embedded.ts` consumes this. The web and desktop
 * builds keep reading their deployment's environment.
 */

/**
 * Chain identity of the QRL 2.0 test network this build is pinned to: the
 * network with Keccak-512 (64-byte) block and transaction hashes. The previous
 * test network (chain 3151909) answers with 32-byte hashes, which the wallet's
 * @theqrl/web3 6 refuses.
 */
export const EMBEDDED_CHAIN_ID = "0x301826";
export const EMBEDDED_CHAIN_ID_DECIMAL = 3151910;
export const EMBEDDED_GENESIS_HASH =
  "0xf0866f8b77f56b0cc5e179300fd361a97e066df706f131a57dbb062f6f8a05ad3ccb7c4b3373565e75a8e5efff0d7d3fe06c6f3484058945d885e18b71089d10";
export const EMBEDDED_NETWORK_ID = "TEST_NET_V3";

/**
 * Exactly the `VITE_*` values the embedded build is compiled with.
 *
 * Keys the application never reads are deliberately absent: an unread value
 * inlined into a shipped document is published for no reason. The DEVELOPMENT
 * endpoints are absent for the same reason, since this is always a production
 * build.
 */
export const EMBEDDED_PROFILE_ENV: Readonly<Record<string, string>> = {
  // v3 profile selection. Without this the wallet runs the default v2 profile.
  VITE_WALLET_PROFILE: "v3-private",

  // v3 deployment: the five keys `v3Deployment()` requires and the two
  // contracts. The wallet API serves this network at /api/qrl-rpc/testnet512
  // while the previous test network is still served at /api/qrl-rpc/testnet.
  //
  // The token factory and the name registry were deployed on this network on
  // 8 Dec 2026 by the faucet account. The factory sits at the address the name
  // registry had on the previous network (same deployer, same nonce): never
  // pair an address from one network with the other.
  VITE_V3_CHAIN_ID: EMBEDDED_CHAIN_ID,
  VITE_V3_GENESIS_HASH: EMBEDDED_GENESIS_HASH,
  VITE_V3_RPC_URL: "https://qrlwallet.com/api/qrl-rpc/testnet512",
  VITE_V3_SERVER_URL: "https://qrlwallet.com/api",
  VITE_V3_EXPLORER_URL: "https://shorscan.com",
  VITE_V3_FACTORY_ADDRESS:
    "Qcfc5f3242cE7d413F308D4181fd45D441d535298d78fd2d26833c2650408f636B46590dc10D23221480eFac958705Ba6C266eEB16B5aeafA64202715Adc84424",
  VITE_V3_QNS_REGISTRY:
    "Q71D5194EaaBF33e753b9F5ae7375C9c77F063Ed0CB2908De65D0ba00354da0bf40403Eb0247A536760625Ca6AB9bBB58B875A72c8DCdB67FEDA2266580D05405",

  // Non-v3 production endpoints. The v3 profile overrides these at runtime, so
  // they are the fallbacks a profile misconfiguration would land on, and they
  // still have to point at production rather than localhost.
  VITE_RPC_URL_PRODUCTION: "https://qrlwallet.com/api/qrl-rpc",
  VITE_SERVER_URL_PRODUCTION: "https://qrlwallet.com/api",
  VITE_EXPLORER_URL_PRODUCTION: "https://shorscan.com",
};

/**
 * What the embedded document must resolve to once built.
 *
 * The profile reaches the bundle through the build environment, so a mistake
 * there shows up as a wallet quietly running the wrong network rather than as
 * a build error. This turns it into a build error.
 */
export interface EmbeddedResolvedProfile {
  readonly isV3Profile: boolean;
  readonly networkId: string;
  readonly chainId: string;
  readonly genesisHash: string;
  /** The RPC endpoint the wallet will actually call. */
  readonly rpcUrl: string;
  /** The wallet API base, which also serves the relay and the IPFS proxy. */
  readonly serverUrl: string;
  readonly explorerUrl: string;
}

/** The endpoints a shippable embedded document must be pinned to. */
const EXPECTED_ENDPOINTS: ReadonlyArray<
  readonly [keyof EmbeddedResolvedProfile, string]
> = [
  ["rpcUrl", "VITE_V3_RPC_URL"],
  ["serverUrl", "VITE_V3_SERVER_URL"],
  ["explorerUrl", "VITE_V3_EXPLORER_URL"],
];

export function assertEmbeddedProfile(resolved: EmbeddedResolvedProfile): void {
  const problems: string[] = [];
  if (!resolved.isV3Profile) {
    problems.push(
      "the wallet profile is not v3-private, so the document would run the default v2 profile",
    );
  }
  if (resolved.networkId !== EMBEDDED_NETWORK_ID) {
    problems.push(
      `the selected network is ${resolved.networkId}, expected ${EMBEDDED_NETWORK_ID}`,
    );
  }
  if (resolved.chainId !== EMBEDDED_CHAIN_ID) {
    problems.push(
      `the chain id is ${resolved.chainId}, expected ${EMBEDDED_CHAIN_ID} (${EMBEDDED_CHAIN_ID_DECIMAL})`,
    );
  }
  if (resolved.genesisHash.toLowerCase() !== EMBEDDED_GENESIS_HASH) {
    problems.push(
      `the genesis hash is ${resolved.genesisHash}, expected ${EMBEDDED_GENESIS_HASH}`,
    );
  }
  // Chain identity alone does not say where the wallet sends its traffic. An
  // injected VITE_V3_RPC_URL keeps the chain id and genesis intact while
  // pointing every request at somewhere else, so the endpoints are pinned too.
  for (const [field, envKey] of EXPECTED_ENDPOINTS) {
    const expected = EMBEDDED_PROFILE_ENV[envKey];
    const actual = resolved[field];
    if (actual !== expected) {
      problems.push(
        `${envKey} resolved to ${actual || "nothing"}, expected ${expected}`,
      );
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `embedded build: wrong wallet profile:\n  ${problems.join("\n  ")}`,
    );
  }
}
