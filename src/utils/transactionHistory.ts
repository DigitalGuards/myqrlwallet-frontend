import { z } from "zod";
import { isRecord } from "@/utils/guards";
import { maxUtf16Length } from "@/utils/zodLength";
import { receiptExecutionStatus } from "@/utils/web3/txPolling";
import { formatUnits } from "@/utils/web3/units";
import { QRL_ADDRESS_PATTERN } from "@/utils/web3/address";
import { normalizeChainHash } from "@/utils/web3/chainHash";

/** The longest asset name an entry holds, in UTF-16 units. */
export const MAX_ASSET_LENGTH = 100;

const text = z.string().superRefine(maxUtf16Length(512));
const decimal = z
  .string()
  .max(100)
  .regex(/^\d+(?:\.\d*)?$/)
  .transform((value) => (value.endsWith(".") ? value.slice(0, -1) : value));
const address = z.string().regex(QRL_ADDRESS_PATTERN);
const quantity = z
  .string()
  .max(80)
  .regex(/^(?:0x[0-9a-f]+|\d+)$/i);

/**
 * Entries saved on the previous test network carry 32-byte hashes. They stay
 * readable in History, and are never polled again: that network is gone.
 * Everything new is a 64-byte hash, see {@link historyHash}.
 */
const STORED_HASH_PATTERN = /^0x(?:[0-9a-f]{64}|[0-9a-f]{128})$/i;

const isBlockHash = (value: string) => historyHash(value) === value;

export const localTransactionSchema = z
  .object({
    blockchain: z.enum(["TEST_NET", "TEST_NET_V3", "MAIN_NET", "MAIN_NET_V3"]),
    from: address,
    to: z.union([address, z.literal("")]),
    hash: z
      .string()
      .regex(STORED_HASH_PATTERN)
      .transform((hash) => hash.toLowerCase()),
    amount: decimal,
    asset: z.string().min(1).superRefine(maxUtf16Length(MAX_ASSET_LENGTH)),
    submittedAt: z.number().int().nonnegative().max(8640000000000000),
    nonce: quantity.nullable(),
    state: z.enum(["pending", "confirmed", "failed", "dropped"]),
    blockNumber: z.union([quantity, z.literal("")]),
    // Saved since the history shows it. Without one the entry still counts.
    blockHash: z.string().refine(isBlockHash).nullable().catch(null),
    paidFees: decimal.nullable(),
  })
  .refine((tx) =>
    tx.state === "confirmed" || tx.state === "failed"
      ? tx.blockNumber !== ""
      : tx.blockNumber === "",
  );

export type LocalTransaction = z.infer<typeof localTransactionSchema>;

const historyRowSchema = z.object({
  ID: text.min(1),
  InOut: z.union([z.literal(0), z.literal(1)]),
  TxType: text,
  Address: text,
  From: text,
  To: text,
  TxHash: text.min(1),
  TimeStamp: quantity,
  Amount: decimal,
  PaidFees: decimal.optional(),
  BlockNumber: quantity,
  Status: z.unknown().optional(),
  IsInternal: z.boolean().optional(),
});

export type HistoryRow = z.infer<typeof historyRowSchema> & {
  state?: LocalTransaction["state"];
  asset?: string;
  blockHash?: string;
};

export function parseHistoryResponse(value: unknown): HistoryRow[] {
  const result = z
    .object({ transactions: z.array(historyRowSchema) })
    .safeParse(value);
  if (!result.success) throw new Error("Invalid transaction history response");
  return result.data.transactions.map((row) => {
    const succeeded = receiptExecutionStatus(row.Status);
    return {
      ...row,
      ...(succeeded === undefined
        ? {}
        : { state: succeeded ? "confirmed" : "failed" }),
    };
  });
}

export function unsignedQuantity(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  return quantity.safeParse(value).success && typeof value === "string"
    ? BigInt(value)
    : null;
}

/** A 64-byte block or transaction hash as lowercase hex, or null for anything else. */
export function historyHash(value: unknown): string | null {
  return normalizeChainHash(value);
}

export function receiptUpdate(
  value: unknown,
  hash: string,
): Pick<
  LocalTransaction,
  "state" | "blockNumber" | "blockHash" | "paidFees"
> | null {
  if (
    !isRecord(value) ||
    historyHash(value["transactionHash"]) !== hash.toLowerCase()
  )
    return null;
  const succeeded = receiptExecutionStatus(value["status"]);
  const block = unsignedQuantity(value["blockNumber"]);
  if (succeeded === undefined || block === null) return null;
  const gas = unsignedQuantity(value["gasUsed"]);
  const price = unsignedQuantity(value["effectiveGasPrice"]);
  return {
    state: succeeded ? "confirmed" : "failed",
    blockNumber: block.toString(),
    blockHash: historyHash(value["blockHash"]),
    paidFees: gas === null || price === null ? null : formatUnits(gas * price),
  };
}

/**
 * Preserve indexed row identities and match local broadcasts by hash.
 *
 * With `more`, the explorer has older rows that are not listed yet. A settled
 * payment of that time waits for its page: shown before, it would stand there
 * without what came in between. Without any row of the explorer, the saved
 * payments are all there is, and all of them show.
 */
export function mergeHistory(
  backend: HistoryRow[],
  local: LocalTransaction[],
  more = false,
): HistoryRow[] {
  const rows = new Map(backend.map((row) => [`backend:${row.ID}`, row]));
  const listedSince = more
    ? backend.reduce<bigint | null>((oldest, row) => {
        const time = BigInt(row.TimeStamp);
        return oldest === null || time < oldest ? time : oldest;
      }, null)
    : null;
  for (const tx of local) {
    // A 32-byte hash was saved on the previous test network. It stays in
    // storage but is not shown: that network is gone, so the entry can never
    // settle and its explorer link leads nowhere.
    if (historyHash(tx.hash) !== tx.hash) continue;
    const matches = [...rows].filter(
      ([, row]) =>
        row.IsInternal !== true && row.TxHash.toLowerCase() === tx.hash,
    );
    const localRow: HistoryRow = {
      ID: tx.hash,
      InOut: 0,
      TxType: "0x2",
      Address: tx.from,
      From: tx.from,
      TxHash: tx.hash,
      TimeStamp: `0x${Math.floor(tx.submittedAt / 1000).toString(16)}`,
      BlockNumber: tx.blockNumber,
      ...(tx.paidFees === null ? {} : { PaidFees: tx.paidFees }),
      Amount: tx.amount,
      To: tx.to,
      state: tx.state,
      asset: tx.asset,
      ...(tx.blockHash === null ? {} : { blockHash: tx.blockHash }),
    };
    if (
      matches.length === 0 &&
      (tx.state === "pending" ||
        listedSince === null ||
        BigInt(localRow.TimeStamp) >= listedSince)
    )
      rows.set(`local:${tx.hash}`, localRow);
    for (const [key, indexed] of matches) {
      rows.set(key, {
        ...localRow,
        ...indexed,
        // Preserve the reviewed amount and recipient from the broadcast.
        Amount: tx.amount,
        To: tx.to,
        state: indexed.state ?? tx.state,
        asset: tx.asset,
      });
    }
  }
  return [...rows.values()].sort((a, b) =>
    Number(BigInt(b.TimeStamp) - BigInt(a.TimeStamp)),
  );
}

export function historyStatus(row: HistoryRow): string {
  switch (row.state) {
    case "pending":
      return "Pending";
    case "confirmed":
      return "Confirmed";
    case "failed":
      return "Failed";
    case "dropped":
      return "Failed (dropped or replaced)";
    default:
      return "Unavailable";
  }
}
