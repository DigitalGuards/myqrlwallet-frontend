import { getQrlWeb3 } from "./web3Lazy";
import { contractMethods } from "./contractFactory";
import { customERC20ABI as CustomERC20ABI } from "@/abi/CustomERC20ABI";
import { erc721ABI } from "@/abi/ERC721ABI";
import { isRecord } from "@/utils/guards";

/**
 * Reads used to re-check a saved list entry against the current chain. Each
 * one throws when the node cannot answer, so a caller can tell a network
 * error apart from a real "no contract here" or a different symbol.
 */

/** `ERR_CONTRACT_EXECUTION_REVERTED` and `ERR_ABI_ENCODING` in @theqrl/web3. */
const EXECUTION_REVERTED_CODE = 310;
const ABI_DECODING_CODE = 205;

/** The node's words (go-qrl core/vm/errors.go) for a call that the contract's own code ended. */
const CONTRACT_FAILURE_PATTERN =
  /execution reverted|invalid opcode|out of gas|stack underflow|stack limit reached|invalid jump destination|return data out of bounds|write protection|gas uint64 overflow|max call depth exceeded/i;

/** True when the contract's own code ended the call: it reverted or failed while it ran. */
export function contractFailed(error: unknown): boolean {
  if (!isRecord(error)) return false;
  if (error["code"] === EXECUTION_REVERTED_CODE) return true;
  const inner = error["cause"] ?? error["innerError"];
  return (
    isRecord(inner) &&
    typeof inner["code"] === "number" &&
    typeof inner["message"] === "string" &&
    CONTRACT_FAILURE_PATTERN.test(inner["message"])
  );
}

/**
 * True when the contract itself gave the answer: it reverted, its code failed,
 * or it returned something that is no string. Everything else says nothing
 * about the contract, for example a node that is still syncing ("header not
 * found") or a proxy that refuses the method. A saved entry is removed on the
 * strength of this answer, so an error nobody recognises is no answer.
 */
export function contractAnswered(error: unknown): boolean {
  return contractFailed(error) || (isRecord(error) && error["code"] === ABI_DECODING_CODE);
}

/** The contracts of an untagged list are weeks old: a node whose head is one day old shows them all. */
const MAX_HEAD_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Throws when the node is still catching up. Such a node has no code yet for a
 * contract above its own head, and that looks the same as "no contract here".
 */
export async function assertNodeCaughtUp(rpcUrl: string): Promise<void> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  const head = await web3.qrl.getBlock("latest");
  const age = Date.now() - Number(head.timestamp) * 1000;
  if (!(age <= MAX_HEAD_AGE_MS)) throw new Error("The node is still catching up");
}

/** True when the address holds contract code. Throws on an RPC failure. */
export async function hasContractCode(address: string, rpcUrl: string): Promise<boolean> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  const code = await web3.qrl.getCode(address);
  return !!code && code !== "0x" && code !== "0x0";
}

/**
 * The on-chain ERC-20 symbol(). Returns undefined when the contract answered
 * with a revert or a value that cannot be decoded (a definitive answer).
 * Throws when the contract gave no answer.
 */
export async function fetchTokenSymbol(
  address: string,
  rpcUrl: string,
): Promise<string | undefined> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  const methods = contractMethods(web3, CustomERC20ABI, address);
  try {
    return await methods.symbol().call();
  } catch (error) {
    if (!contractAnswered(error)) throw error;
    return undefined;
  }
}

/**
 * The on-chain collection name(). Returns undefined when the contract has no
 * readable name() (name is optional in ERC-721). Throws when the contract gave
 * no answer.
 */
export async function fetchNftCollectionName(
  address: string,
  rpcUrl: string,
): Promise<string | undefined> {
  const { default: Web3 } = await getQrlWeb3();
  const web3 = new Web3(new Web3.providers.HttpProvider(rpcUrl));
  const methods = contractMethods(web3, erc721ABI, address);
  try {
    return await methods.name().call();
  } catch (error) {
    if (!contractAnswered(error)) throw error;
    return undefined;
  }
}
