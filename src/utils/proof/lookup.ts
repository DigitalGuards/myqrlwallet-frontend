/**
 * Asks the contract about a fingerprint. There are three answers: sealed, not
 * sealed, and "could not check". Whatever goes wrong on the way ends in the
 * third one: the wallet must never say "not sealed" without knowing it.
 */
import {
  verifyNetworkIdentity,
  type NetworkConfig,
} from "@/config/deploymentProfile";
import { getErrorMessage } from "@/utils/errors";
import { isRecord } from "@/utils/guards";
import {
  PAGE,
  readCount,
  readMark,
  readSeals,
  sealCountData,
  sealOfData,
  sealsOfData,
  type Seal,
} from "./calls";
import { ask, type Reply } from "./rpc";

export type Answer =
  /** `seals` holds the oldest ones (at most 100), `mine` the one of the address asked for. */
  | {
      kind: "sealed";
      count: number;
      seals: readonly [Seal, ...Seal[]];
      mine: Seal | null;
    }
  /** `block` and `time` say how far the network had come when it said so. */
  | { kind: "none"; block: number; time: number }
  | { kind: "unknown"; why: string };

/**
 * Where the contract is, and the chain that has to answer for it. A chain that
 * was started anew can keep its id, so its first block counts as well.
 */
export interface ProofNetwork {
  contract: string;
  chainId: string;
  genesisHash: string;
  url: string;
}

export type Ask = (
  method: string,
  params: readonly unknown[],
) => Promise<Reply>;

/** A network whose newest block is older than this has stopped, and may be missing a seal. */
const STALE = 15 * 60;

/** What the look-up needs of a network, or null when the network has no contract. */
export function proofNetwork(
  network: NetworkConfig | undefined,
  contract: string,
): ProofNetwork | null {
  if (contract === "" || !network?.url) return null;
  const { url, expectedChainId: chainId, genesisHash } = network;
  return chainId && genesisHash ? { contract, chainId, genesisHash, url } : null;
}

/** Throws unless the network that answers is the one the wallet knows. */
const assertNetwork = (
  { chainId, genesisHash }: ProofNetwork,
  request: Ask,
): Promise<void> =>
  verifyNetworkIdentity(
    {
      request: async ({ method, params }) =>
        (await request(method, params)).result,
    },
    { expectedChainId: chainId, genesisHash },
  );

const sameAddress = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

const quantity = (value: unknown): number => {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value))
    throw new Error("Unexpected answer");
  return Number(BigInt(value));
};

export async function lookUp(
  network: ProofNetwork,
  fingerprint: string,
  me: string | null = null,
  request: Ask = (method, params) => ask(network.url, method, params),
): Promise<Answer> {
  const call = async (data: string): Promise<unknown> =>
    (await request("qrl_call", [{ to: network.contract, data }, "latest"]))
      .result;
  try {
    const [page] = await Promise.all([
      call(sealsOfData(fingerprint, 0, PAGE)),
      assertNetwork(network, request),
    ]);
    const [first, ...others] = readSeals(page);
    if (first) {
      const seals = [first, ...others] as const;
      const count =
        seals.length < PAGE
          ? seals.length
          : readCount(await call(sealCountData(fingerprint)));
      let mine =
        me === null
          ? null
          : (seals.find((seal) => sameAddress(seal.by, me)) ?? null);
      if (me !== null && mine === null && count > seals.length) {
        const mark = readMark(await call(sealOfData(fingerprint, me)));
        mine = mark && { by: me, ...mark };
      }
      return { kind: "sealed", count, seals: [...seals], mine };
    }

    const head = await request("qrl_getBlockByNumber", ["latest", false]);
    if (!isRecord(head.result)) throw new Error("Unexpected answer");
    const time = quantity(head.result["timestamp"]);
    if (head.now / 1000 - time > STALE)
      throw new Error("The network has stopped making blocks");
    return { kind: "none", block: quantity(head.result["number"]), time };
  } catch (error) {
    return { kind: "unknown", why: getErrorMessage(error) };
  }
}

/** The seal of one address, or null when it has none. Throws when the network does not answer. */
export async function sealBy(
  network: ProofNetwork,
  fingerprint: string,
  by: string,
  request: Ask = (method, params) => ask(network.url, method, params),
): Promise<Omit<Seal, "by"> | null> {
  const [{ result }] = await Promise.all([
    request("qrl_call", [
      { to: network.contract, data: sealOfData(fingerprint, by) },
      "latest",
    ]),
    assertNetwork(network, request),
  ]);
  return readMark(result);
}
