import { integerArgument, stringValue, toBigInt, toTemplateString } from "@/utils/guards";
import type { default as Web3Type } from "@theqrl/web3";
import { getQrlWeb3 } from "./web3Lazy";
import { contractFailed } from "./contractChecks";
import { contractMethods } from "./contractFactory";
import { erc165ABI, ERC165_INTERFACE_IDS } from "@/abi/ERC165ABI";
import { erc721ABI } from "@/abi/ERC721ABI";
import { erc1155ABI } from "@/abi/ERC1155ABI";
import { SERVER_URL } from "@/config";
import { isArray, isObject, isRecord } from "@/utils/guards";
import { logger } from "@/utils/log";

export type NftStandard = "ERC721" | "ERC1155";

export interface NftCollectionInfo {
  standard: NftStandard;
  name?: string;
  symbol?: string;
  supportsEnumerable: boolean;
}

export interface NftMetadata {
  name?: string;
  description?: string;
  image?: string;
  external_url?: string;
  attributes?: unknown[];
}

// IPFS gateway: route through the wallet's own backend (`/api/ipfs/:cid`)
// instead of a public gateway. Two reasons:
//   1. Same-origin satisfies the wallet's strict `img-src 'self'` CSP, so
//      `<img src={ipfsResolved}>` renders without allowlisting external
//      hosts.
//   2. Public gateways don't reliably set `Access-Control-Allow-Origin`,
//      so a direct browser `fetch()` of an `ipfs://...` metadata JSON
//      would frequently fail CORS. The proxy is same-origin, so CORS is
//      a non-issue.
// Trailing slash is required: callers concatenate the CID + optional path.
export const IPFS_GATEWAY = `${SERVER_URL}/ipfs/`;

const METADATA_FETCH_TIMEOUT_MS = 8000;

// Try ERC-165 supportsInterface(0x...). Returns false on any RPC revert
// (very common: pre-ERC-165 contracts revert instead of returning false).
async function safeSupportsInterface(
  web3: Web3Type,
  contractAddress: string,
  interfaceId: string,
): Promise<boolean> {
  try {
    const methods = contractMethods(web3, erc165ABI, contractAddress);
    const result: unknown = await methods.supportsInterface(interfaceId).call();
    return Boolean(result);
  } catch {
    return false;
  }
}

/**
 * Detect whether an address is an ERC-721 or ERC-1155 contract, or
 * neither (returns null; caller falls through to ERC-20 / unsupported).
 */
export async function detectTokenStandard(
  contractAddress: string,
  rpcUrl: string,
): Promise<NftStandard | null> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));

  // No code at address → not a contract.
  const code = await web3.qrl.getCode(contractAddress);
  if (!code || code === "0x" || code === "0x0") {
    return null;
  }

  if (await safeSupportsInterface(web3, contractAddress, ERC165_INTERFACE_IDS.ERC721)) {
    return "ERC721";
  }
  if (await safeSupportsInterface(web3, contractAddress, ERC165_INTERFACE_IDS.ERC1155)) {
    return "ERC1155";
  }
  return null;
}

export async function fetchNftCollectionInfo(
  contractAddress: string,
  rpcUrl: string,
  standard: NftStandard,
): Promise<NftCollectionInfo> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));

  if (standard === "ERC721") {
    const methods = contractMethods(web3, erc721ABI, contractAddress);
    let name: string | undefined;
    let symbol: string | undefined;
    try {
      name = await methods.name().call();
    } catch {
      // Optional in ERC-721; some implementations omit it.
    }
    try {
      symbol = await methods.symbol().call();
    } catch {
      // Optional in ERC-721; some implementations omit it.
    }
    const supportsEnumerable = await safeSupportsInterface(
      web3,
      contractAddress,
      ERC165_INTERFACE_IDS.ERC721_ENUMERABLE,
    );
    return { standard, name, symbol, supportsEnumerable };
  }

  // ERC-1155: no collection-level name/symbol on-chain.
  return { standard, supportsEnumerable: false };
}

/**
 * Transport-level failures that say nothing about the contract: the RPC
 * was unreachable, slow, rate limited or returned a gateway error, or the
 * client refused to trust the reply ("Invalid JSON-RPC response" in
 * @theqrl/web3 2.0.0, matched with or without the hyphen). A contract-level
 * failure (revert, empty return data that will not decode) is a real answer
 * and is deliberately absent from this list.
 */
const TRANSIENT_RPC_ERROR_PATTERN =
  /(failed to fetch|fetch failed|network\s*error|load failed|timeout|timed out|etimedout|econnrefused|econnreset|enotfound|eai_again|epipe|socket hang up|socket disconnected|connection (?:refused|reset|closed|error|terminated)|request aborted|the operation was aborted|invalid json[- ]?rpc response|invalid response|service unavailable|bad gateway|gateway time-?out|too many requests|internal server error|rate limit)/i;

const TRANSIENT_RPC_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * `ERR_INVALID_RESPONSE` in @theqrl/web3: the code of an InvalidResponseError,
 * and the code the client gives the inner error when the client itself raised
 * the error about a reply. A literal keeps web3 out of this module's static
 * imports, so the library still loads lazily.
 */
const INVALID_RESPONSE_CODE = 101;

/**
 * True for an InvalidResponseError that carries no error from the node. Since
 * @theqrl/web3 2.0.0 the client raises one for a reply it will not trust: an
 * envelope with neither `result` nor `error`, a reply carrying another
 * request's id, or a `qrl_call` result that is not hex bytes. Nothing in such
 * a reply comes from the contract. The node's own error arrives as the inner
 * error with the node's code, and stays an answer. This is the test
 * isNodeRefusal in dappBroadcastOutcome.ts applies; the message prefix it also
 * checks is in TRANSIENT_RPC_ERROR_PATTERN.
 */
function isUntrustedReply(candidate: Record<string, unknown>): boolean {
  if (candidate["code"] !== INVALID_RESPONSE_CODE) return false;
  const inner = candidate["innerError"];
  return !(
    isRecord(inner) &&
    typeof inner["code"] === "number" &&
    inner["code"] !== INVALID_RESPONSE_CODE
  );
}

/**
 * True when an RPC call failed for a reason that may resolve on its own.
 * Callers use it to keep a failed read out of a negative cache, so a
 * blip does not become a permanent "this contract has no name".
 * Unwraps `cause` / `innerError` chains because @theqrl/web3 nests the
 * original transport error inside its own error classes.
 */
export function isTransientRpcError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    if (typeof current === "string") {
      if (TRANSIENT_RPC_ERROR_PATTERN.test(current)) return true;
      break;
    }
    if (!isObject(current)) break;
    const candidate = current;
    for (const field of [candidate["name"], candidate["message"], candidate["code"]]) {
      if (typeof field === "string" && TRANSIENT_RPC_ERROR_PATTERN.test(field)) {
        return true;
      }
    }
    for (const field of [candidate["statusCode"], candidate["status"]]) {
      if (typeof field === "number" && TRANSIENT_RPC_STATUS.has(field)) {
        return true;
      }
    }
    if (isUntrustedReply(candidate)) return true;
    current = candidate["cause"] ?? candidate["innerError"];
  }
  return false;
}

export interface CollectionNameSymbol {
  name?: string;
  symbol?: string;
  /**
   * True when the node answered both reads, whether with a value or with
   * a revert. False when at least one read failed in transport, so the
   * empty result is unknown rather than "this contract has no name".
   */
  definitive: boolean;
}

/**
 * Best-effort collection name()/symbol() read for any NFT contract.
 * Both are optional metadata extensions: ERC-721 implementations may
 * omit them and ERC-1155 has no such thing in the standard, so a revert
 * is expected and resolves to an empty result. Used as the fallback for
 * collections the explorer index carries no metadata for.
 *
 * Transport failures are reported through `definitive: false` so the
 * caller can retry them later instead of caching a permanent negative.
 */
export async function fetchCollectionNameSymbol(
  contractAddress: string,
  rpcUrl: string,
): Promise<CollectionNameSymbol> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  const methods = contractMethods(
    web3,
    erc721ABI,
    contractAddress,
  );

  let name: string | undefined;
  let symbol: string | undefined;
  let definitive = true;
  try {
    name = await methods.name().call();
  } catch (error) {
    // Contract exposes no name(), or the node could not be reached.
    if (isTransientRpcError(error)) definitive = false;
  }
  try {
    symbol = await methods.symbol().call();
  } catch (error) {
    // Contract exposes no symbol(), or the node could not be reached.
    if (isTransientRpcError(error)) definitive = false;
  }
  return { name: name || undefined, symbol: symbol || undefined, definitive };
}

/**
 * For ERC-721 contracts that implement Enumerable, list owned token IDs.
 * Returns null if the contract doesn't support Enumerable; callers
 * must then prompt the user for a tokenId.
 */
export async function fetchOwned721Ids(
  contractAddress: string,
  ownerAddress: string,
  rpcUrl: string,
): Promise<string[] | null> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  const supportsEnumerable = await safeSupportsInterface(
    web3,
    contractAddress,
    ERC165_INTERFACE_IDS.ERC721_ENUMERABLE,
  );
  if (!supportsEnumerable) return null;

  const methods = contractMethods(web3, erc721ABI, contractAddress);
  const checksum = web3.utils.toChecksumAddress(ownerAddress);
  const balanceRaw = await methods.balanceOf(checksum).call();
  const balance = BigInt(balanceRaw);
  if (balance === 0n) return [];

  const ids: string[] = [];
  for (let i = 0n; i < balance; i++) {
    try {
      const id = await methods.tokenOfOwnerByIndex(checksum, i).call();
      ids.push(BigInt(id).toString());
    } catch (err) {
      logger.error(`tokenOfOwnerByIndex(${i}) failed:`, err);
      break;
    }
  }
  return ids;
}

/**
 * Confirm `owner` still holds an ERC-721 tokenId. False when another account
 * holds it or the contract refuses the id (burned, never minted). Throws
 * without such an answer, because the gallery removes a saved NFT on "false".
 * Empty return data is no answer: a node that is still syncing gives it for
 * every contract.
 */
export async function isErc721Owner(
  contractAddress: unknown,
  ownerAddress: string,
  tokenId: unknown,
  rpcUrl: string,
): Promise<boolean> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  try {
    const methods = contractMethods(web3, erc721ABI, contractAddress);
    const actual = await methods.ownerOf(integerArgument(tokenId)).call();
    return actual.toLowerCase() === web3.utils.toChecksumAddress(ownerAddress).toLowerCase();
  } catch (error) {
    if (!contractFailed(error)) throw error;
    return false;
  }
}

/** Fetch ERC-1155 balance for (owner, id). */
export async function fetchErc1155Balance(
  contractAddress: unknown,
  ownerAddress: string,
  tokenId: unknown,
  rpcUrl: string,
): Promise<bigint> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  const methods = contractMethods(web3, erc1155ABI, contractAddress);
  const checksum = web3.utils.toChecksumAddress(ownerAddress);
  const raw = await methods.balanceOf(checksum, integerArgument(tokenId)).call();
  return BigInt(raw);
}

/**
 * Resolve the on-chain tokenURI (721) or uri (1155) for a token.
 * Per ERC-1155 spec the URI may contain a `{id}` placeholder that
 * clients substitute with the 64-char zero-padded hex token id.
 */
export async function fetchTokenUri(
  contractAddress: unknown,
  tokenId: unknown,
  rpcUrl: string,
  standard: unknown,
): Promise<string | null> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  try {
    if (standard === "ERC721") {
      const methods = contractMethods(web3, erc721ABI, contractAddress);
      const uri = await methods.tokenURI(integerArgument(tokenId)).call();
      return uri || null;
    }
    const methods = contractMethods(web3, erc1155ABI, contractAddress);
    let uri = await methods.uri(integerArgument(tokenId)).call();
    if (uri && uri.includes("{id}")) {
      const hexId = toBigInt(tokenId).toString(16).padStart(64, "0");
      uri = uri.replace(/\{id\}/g, hexId);
    }
    return uri || null;
  } catch (err) {
    logger.error("Failed to fetch tokenURI:", err);
    return null;
  }
}

/** Rewrite `ipfs://CID/path` → public gateway URL.
 * Scheme match is case-insensitive (RFC 3986 §3.1) so `IPFS://...` and
 * mixed-case variants from older metadata producers also resolve. */
export function resolveIpfsUri(uri: string): string {
  const lower = uri.toLowerCase();
  if (lower.startsWith("ipfs://ipfs/")) {
    return `${IPFS_GATEWAY}${uri.slice("ipfs://ipfs/".length)}`;
  }
  if (lower.startsWith("ipfs://")) {
    return `${IPFS_GATEWAY}${uri.slice("ipfs://".length)}`;
  }
  return uri;
}

// These optional reads also work on arrays and boxed JSON primitives.
function hasMetadataFields(value: unknown): value is {
  image?: unknown;
  name?: unknown;
  description?: unknown;
  external_url?: unknown;
  attributes?: unknown;
} {
  return value !== null && value !== undefined;
}

/**
 * Fetch + parse NFT JSON metadata. Returns null on any failure (timeout,
 * 404, JSON parse error). Sanitizes the `image` field to proxied IPFS
 * (same-origin via `/api/ipfs/...`) or inline `data:image/...` only.
 * Raw http(s):// image URLs are dropped on purpose: tokenURI content
 * is attacker-controlled and would otherwise leak the wallet user's IP
 * to any host the JSON points at.
 */
export async function fetchNftMetadata(uri: string): Promise<NftMetadata | null> {
  const resolved = resolveIpfsUri(uri);

  // Only allow http(s) for the metadata document itself. data: URIs are
  // valid in spec but rare and add a parser surface we don't need yet.
  if (!resolved.startsWith("http://") && !resolved.startsWith("https://")) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, METADATA_FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(resolved, { signal: controller.signal });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    if (!hasMetadataFields(json)) {
      throw new TypeError(`Cannot read properties of ${String(json)} (reading 'image')`);
    }

    let image = typeof json.image === "string" ? json.image : undefined;
    if (image) {
      const rawImage = image;
      const resolvedImage = resolveIpfsUri(image);
      // Only allow images that are either (a) proxied IPFS, `ipfs://`
      // resolves to same-origin `/api/ipfs/...` so the browser fetches
      // through the wallet backend and CSP `img-src 'self'` permits it,
      // or (b) inline `data:image/...`. Reject raw http(s):// images:
      // attacker-controlled tokenURI JSON could otherwise point `image`
      // at a tracker host and leak the user's IP + a per-wallet
      // correlation token on render. Widening `img-src` to `https:` to
      // accommodate that case was the original cause of the leak.
      const rawLower = rawImage.toLowerCase();
      const isProxiedIpfs =
        rawLower.startsWith("ipfs://") &&
        resolvedImage.startsWith(IPFS_GATEWAY);
      const isInlineImage = rawLower.startsWith("data:image/");
      image = isProxiedIpfs || isInlineImage ? resolvedImage : undefined;
    }

    return {
      name: typeof json.name === "string" ? json.name : undefined,
      description:
        typeof json.description === "string" ? json.description : undefined,
      image,
      external_url:
        typeof json.external_url === "string" ? json.external_url : undefined,
      attributes: isArray(json.attributes) ? json.attributes : undefined,
    };
  } catch (err) {
    logger.error("fetchNftMetadata failed:", err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Composite key for an NFT (contract + tokenId). Used as the persistence
 * key in `hiddenNfts` and as the React list key in the gallery.
 */
export function nftKey(contractAddress: unknown, tokenId: unknown): string {
  return `${stringValue(contractAddress).toLowerCase()}:${toTemplateString(tokenId)}`;
}
