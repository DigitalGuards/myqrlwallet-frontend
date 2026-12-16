import { getQrlWeb3 } from "./web3Lazy";
import { contractMethods } from "./contractFactory";
import { customERC20ABI as CustomERC20ABI } from "@/abi/CustomERC20ABI";
import { erc721ABI } from "@/abi/ERC721ABI";
import { isTransientRpcError } from "./nft";

/**
 * Reads used to re-check a saved list entry against the current chain. Each
 * one throws when the node cannot answer, so a caller can tell a network
 * error apart from a real "no contract here" or a different symbol.
 */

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
 * Throws when the node could not answer (a transport failure).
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
    if (isTransientRpcError(error)) throw error;
    return undefined;
  }
}

/**
 * The on-chain collection name(). Returns undefined when the contract has no
 * readable name() (name is optional in ERC-721). Throws on a transport failure.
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
    if (isTransientRpcError(error)) throw error;
    return undefined;
  }
}
