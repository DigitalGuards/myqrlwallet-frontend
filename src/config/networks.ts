import type { BlockchainSelection } from "@/utils/storage/storage";
import { IS_NATIVE_BUILD, IS_V3_PROFILE, setV3TestnetChain } from "./runtimeProfile";
import { MAINNET_V3_ID, NO_MAINNET_BUILD, TESTNET_V3_ID, v3Profile } from "./deploymentProfile";
import type { NetworkConfig } from "./deploymentProfile";

const IS_PRODUCTION = import.meta.env.PROD;

// Every key is read by name. Handing `import.meta.env` itself to a function
// makes Vite give up on static replacement and inline the ENTIRE environment
// object into the public bundle: every VITE_ variable present at build time,
// including ones this profile never reads. That is how the published
// qrlwallet.com bundle came to carry VITE_SEED (empty, so nothing leaked, but
// any value ever placed there would have shipped to every visitor). Any
// bracket lookup has the same effect, even a literal `import.meta.env["KEY"]`
// on this Vite 8 build, so every key below is read with dot access and
// declared in src/env.d.ts.
const v3Env = {
  VITE_V3_CHAIN_ID: import.meta.env.VITE_V3_CHAIN_ID,
  VITE_V3_GENESIS_HASH: import.meta.env.VITE_V3_GENESIS_HASH,
  VITE_V3_QNS_REGISTRY: import.meta.env.VITE_V3_QNS_REGISTRY,
  VITE_V3_FACTORY_ADDRESS: import.meta.env.VITE_V3_FACTORY_ADDRESS,
  VITE_V3_PROOF_ADDRESS: import.meta.env.VITE_V3_PROOF_ADDRESS,
  VITE_V3_EXPLORER_URL: import.meta.env.VITE_V3_EXPLORER_URL,
  VITE_V3_RPC_URL: import.meta.env.VITE_V3_RPC_URL,
  VITE_V3_SERVER_URL: import.meta.env.VITE_V3_SERVER_URL,
  VITE_V3_NATIVE_NETWORK: import.meta.env.VITE_V3_NATIVE_NETWORK,
  VITE_DEFAULT_NETWORK: import.meta.env.VITE_DEFAULT_NETWORK,
  // The app-embedded document reads no mainnet keys (see NO_MAINNET_BUILD).
  ...(NO_MAINNET_BUILD
    ? {}
    : {
        VITE_MAINNET_CHAIN_ID: import.meta.env.VITE_MAINNET_CHAIN_ID,
        VITE_MAINNET_GENESIS_HASH: import.meta.env.VITE_MAINNET_GENESIS_HASH,
        VITE_MAINNET_RPC_URL: import.meta.env.VITE_MAINNET_RPC_URL,
        VITE_MAINNET_SERVER_URL: import.meta.env.VITE_MAINNET_SERVER_URL,
        VITE_MAINNET_EXPLORER_URL: import.meta.env.VITE_MAINNET_EXPLORER_URL,
        VITE_MAINNET_QNS_REGISTRY: import.meta.env.VITE_MAINNET_QNS_REGISTRY,
        VITE_MAINNET_FACTORY_ADDRESS: import.meta.env.VITE_MAINNET_FACTORY_ADDRESS,
        VITE_MAINNET_PROOF_ADDRESS: import.meta.env.VITE_MAINNET_PROOF_ADDRESS,
      }),
};

const profile = IS_V3_PROFILE ? v3Profile(v3Env, IS_NATIVE_BUILD) : null;
// Transaction history follows the chain the v3 test network is pinned to.
if (profile) setV3TestnetChain(profile.testnet.network.expectedChainId ?? "");
// The deployment the build starts on. Build-wide values (the wallet API for
// the relay and IPFS, the footer explorer link) follow it.
const v3 = profile?.initial ?? null;
export const TOKEN_FACTORY_ADDRESS = IS_V3_PROFILE
  ? v3?.tokenFactory || ""
  : import.meta.env.VITE_CUSTOMERC20FACTORY_ADDRESS || "";

const RPC_API_BASE = IS_PRODUCTION
  ? import.meta.env.VITE_RPC_URL_PRODUCTION ||
    "https://qrlwallet.com/api/qrl-rpc"
  : import.meta.env.VITE_RPC_URL_DEVELOPMENT || "http://localhost:8545";

export const SERVER_URL =
  v3?.serverUrl ??
  (IS_PRODUCTION
    ? import.meta.env.VITE_SERVER_URL_PRODUCTION ||
      "https://qrlwallet.com/api"
    : import.meta.env.VITE_SERVER_URL_DEVELOPMENT ||
      "http://localhost:3000/api");

export const EXPLORER_BASE =
  v3?.network.explorer ??
  ((IS_PRODUCTION
    ? import.meta.env.VITE_EXPLORER_URL_PRODUCTION
    : import.meta.env.VITE_EXPLORER_URL_DEVELOPMENT) ||
    "https://shorscan.com");

/** A network slot with no endpoint and no name: never listed, never selectable. */
function noNetwork(id: string): NetworkConfig {
  return {
    id,
    name: "",
    url: "",
    explorer: "",
    expectedChainId: "",
    genesisHash: "",
    qrns: { expectedChainId: "", registry: "" },
    tokenFactory: "",
    proofContract: "",
  };
}

export const QRL_PROVIDER: Record<
  "TEST_NET_V3" | "MAIN_NET_V3" | "TEST_NET" | "MAIN_NET",
  NetworkConfig
> = {
  TEST_NET_V3: profile?.testnet.network ?? {
    id: TESTNET_V3_ID,
    name: "QRL Testnet v3 (Private)",
    url: "",
    explorer: "",
    expectedChainId: "",
    genesisHash: "",
    qrns: { expectedChainId: "", registry: "" },
    tokenFactory: "",
    proofContract: "",
  },
  // Dormant until both mainnet pins are configured: no endpoint, no identity,
  // and absent from AVAILABLE_NETWORKS, so nothing can select or sign for it.
  // The app-embedded document has no mainnet entry at all (see
  // MAINNET_DEFAULT_RPC_URL): a blank placeholder keeps the type whole.
  MAIN_NET_V3: profile?.mainnet?.network ?? (NO_MAINNET_BUILD ? noNetwork(MAINNET_V3_ID) : {
    id: MAINNET_V3_ID,
    name: "QRL 2.0 Mainnet",
    url: "",
    explorer: "",
    expectedChainId: "",
    genesisHash: "",
    qrns: { expectedChainId: "", registry: "" },
    tokenFactory: "",
    proofContract: "",
  }),
  TEST_NET: {
    id: "TEST_NET",
    url: `${RPC_API_BASE}/testnet`,
    name: "QRL 2.0 Testnet",
    explorer: EXPLORER_BASE,
    qrns: {
      expectedChainId: import.meta.env.VITE_QRNS_CHAIN_ID_TEST_NET || "",
      registry: import.meta.env.VITE_QRNS_REGISTRY_TEST_NET || "",
    },
  },
  MAIN_NET: NO_MAINNET_BUILD ? noNetwork("MAIN_NET") : {
    id: "MAIN_NET",
    url: `${RPC_API_BASE}/mainnet`,
    name: "QRL 2.0 Mainnet",
    explorer: EXPLORER_BASE,
    qrns: {
      expectedChainId: import.meta.env.VITE_QRNS_CHAIN_ID_MAIN_NET || "",
      registry: import.meta.env.VITE_QRNS_REGISTRY_MAIN_NET || "",
    },
  },
};

// The legacy MAIN_NET entry has no identity pins, so no build lists it: a
// legacy build offers its testnet alone, and QRL 2.0 mainnet arrives as the
// pinned MAIN_NET_V3 of the v3 profile.
export const AVAILABLE_NETWORKS: NetworkConfig[] = profile
  ? profile.available
  : [QRL_PROVIDER.TEST_NET];
export const DEFAULT_NETWORK_ID = profile ? profile.initial.network.id : "TEST_NET";
export const isAvailableNetwork = (id: string): boolean =>
  AVAILABLE_NETWORKS.some((network) => network.id === id);

export function getNetworkConfig(blockchain: BlockchainSelection): NetworkConfig | undefined {
  return Object.values(QRL_PROVIDER).find((network) => network.id === blockchain);
}

function requireNetworkConfig(blockchain: BlockchainSelection): NetworkConfig {
  const network = getNetworkConfig(blockchain);
  if (!network) throw new Error("Unknown wallet network");
  return network;
}

// A network without an explorer (an optional mainnet setting) gets no link:
// the helpers below return an empty string, which openExternalUrl refuses and
// the link sites hide.
export const getExplorerAddressUrl = (address: string, blockchain: BlockchainSelection) => {
  const provider = requireNetworkConfig(blockchain);
  return provider.explorer ? `${provider.explorer}/address/${address}` : "";
};

// New function to get explorer URL for a transaction hash
export const getExplorerTxUrl = (txHash: string, blockchain: BlockchainSelection) => {
  const provider = requireNetworkConfig(blockchain);
  // Assuming the explorer path for transactions is /tx/
  return provider.explorer ? `${provider.explorer}/tx/${txHash}` : "";
};

export const getExplorerBlockUrl = (block: string, blockchain: BlockchainSelection) => {
  const provider = requireNetworkConfig(blockchain);
  return provider.explorer ? `${provider.explorer}/block/${block}` : "";
};

// Get API endpoint for token discovery by address. Phase 3b on zondscan
// added a `?standard=` filter; we scope to ERC-20 so this endpoint only
// returns fungibles. Without the filter the response also includes one
// row per (NFT contract, tokenID) the address holds, and the wallet's
// ERC-20-aware renderer treats those as 18-decimal fungibles and shows
// "Amount: 0" for every NFT row.
export const getTokenDiscoveryApiUrl = (
  address: string,
  blockchain: BlockchainSelection,
) => {
  const provider = requireNetworkConfig(blockchain);
  return provider.explorer
    ? `${provider.explorer}/api/address/${address}/tokens?standard=ERC-20`
    : "";
};

// Get API endpoint for NFT discovery by address. The /nfts endpoint
// returns per-(contract, tokenID) rows joined with collection-level
// metadata (collectionName / collectionSymbol) AND per-token metadata
// from Phase 3b (name / image / description / attributes), so a single
// call powers the wallet's NFT picker with thumbnails and names.
export const getNFTDiscoveryApiUrl = (address: string, blockchain: BlockchainSelection) => {
  const provider = requireNetworkConfig(blockchain);
  return provider.explorer ? `${provider.explorer}/api/address/${address}/nfts` : "";
};
