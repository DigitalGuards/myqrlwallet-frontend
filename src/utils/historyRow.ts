import { BigNumber } from "bignumber.js";
import type { HistoryRow } from "@/utils/transactionHistory";
import { historyStatus, unsignedQuantity } from "@/utils/transactionHistory";
import { normalizeQrlAddress } from "@/utils/web3/address";

const DUST_DISPLAY_FLOOR = new BigNumber("0.000001");
const FEE_DECIMALS = 8;

export type HistoryTone = "plain" | "success" | "danger" | "warning" | "muted";

/** What was moved: the network's own coin, a token, or a collectible. */
export type AssetKind = "quanta" | "token" | "nft";

export interface HistoryRowView {
  title: "Received" | "Sent";
  counterpartyLabel: string;
  /** Address in its canonical QIP-55 checksum casing, or null when absent. */
  counterparty: string | null;
  amount: string;
  amountTone: HistoryTone;
  unit: string;
  assetKind: AssetKind;
  /** The first letter of a token's name. */
  initial: string;
  status: string;
  statusTone: HistoryTone;
  /** Date and time, or null when unknown. */
  time: string | null;
  /** The time of day alone, which the list shows under its date. */
  clock: string | null;
  hash: string;
  /** The amount with every digit, and without the sign. */
  exactAmount: string;
  /** The number of its block, or null while it is in none. */
  block: string | null;
  /** Known for payments of this wallet, whose receipt it has seen. */
  blockHash: string | null;
  /** What this account paid the network, or null when unknown or paid by others. */
  fee: string | null;
}

/** One canonical casing for every address the history shows. */
export function displayAddress(address: string): string {
  return normalizeQrlAddress(address) ?? address;
}

/** The amount for the list: short, and never more than was moved. */
export function formatTxAmount(amount: string): string {
  const bn = new BigNumber(amount);
  if (bn.isNaN() || bn.isZero()) return "0";
  if (bn.lt(DUST_DISPLAY_FLOOR)) return "<0.000001";
  return bn
    .dp(bn.lt(1) ? 6 : bn.lt(1000) ? 4 : 2, BigNumber.ROUND_DOWN)
    .toFormat();
}

function formatFee(fee: string | undefined): string | null {
  const bn = new BigNumber(fee ?? 0);
  if (!bn.gt(0)) return null;
  const shown = bn.dp(FEE_DECIMALS, BigNumber.ROUND_DOWN);
  return shown.isZero() ? "<0.00000001" : shown.toFormat();
}

/** A row's moment in the browser's own way of writing it, or null when unknown. */
function formatHistoryTime(
  timestamp: string,
  format: Intl.DateTimeFormatOptions,
): string | null {
  const date = new Date(parseInt(timestamp, 16) * 1000);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString(undefined, format);
}

/** The rows under their dates, in the order they come in. */
export function historyDays(
  rows: readonly HistoryRow[],
): { day: string | null; rows: [HistoryRow, ...HistoryRow[]] }[] {
  const days: { day: string | null; rows: [HistoryRow, ...HistoryRow[]] }[] =
    [];
  for (const row of rows) {
    const day = formatHistoryTime(row.TimeStamp, { dateStyle: "medium" });
    const last = days[days.length - 1];
    if (last?.day === day) last.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  return days;
}

function statusTone(row: HistoryRow): HistoryTone {
  switch (row.state) {
    case "confirmed":
      return "success";
    case "failed":
    case "dropped":
      return "danger";
    case "pending":
      return "warning";
    default:
      return "muted";
  }
}

/** True for a transaction this account signed: it knows the hash and paid the fee. */
function isOwnSend(row: HistoryRow): boolean {
  return row.InOut === 0 && row.IsInternal !== true;
}

/**
 * Names a row for as long as the history is open. An own payment goes by its
 * hash, so it stays the same row when the explorer's entry replaces the local
 * one. Received and internal rows can share that hash and go by their ID.
 */
export function historyRowKey(row: HistoryRow): string {
  return isOwnSend(row) ? row.TxHash.toLowerCase() : row.ID;
}

export function historyRowView(row: HistoryRow): HistoryRowView {
  const incoming = row.InOut === 1;
  const raw = incoming ? row.From : row.To;
  const unit = row.asset ?? "Quanta";
  const amountText = formatTxAmount(row.Amount);
  const isZero = amountText === "0";
  const sign = isZero || amountText.startsWith("<") ? "" : incoming ? "+" : "-";
  return {
    title: incoming ? "Received" : "Sent",
    counterpartyLabel: incoming ? "From" : "To",
    counterparty: raw ? displayAddress(raw) : null,
    amount: `${sign}${amountText}`,
    amountTone:
      isZero || row.state === "failed" || row.state === "dropped"
        ? "muted"
        : incoming
          ? "success"
          : "plain",
    unit,
    assetKind:
      unit === "Quanta" ? "quanta" : unit.startsWith("NFT #") ? "nft" : "token",
    initial: Array.from(unit)[0]?.toUpperCase() ?? "",
    status: historyStatus(row),
    statusTone: statusTone(row),
    time: formatHistoryTime(row.TimeStamp, {
      dateStyle: "medium",
      timeStyle: "short",
    }),
    clock: formatHistoryTime(row.TimeStamp, { timeStyle: "short" }),
    hash: row.TxHash,
    exactAmount:
      amountText === "0" ? "0" : new BigNumber(row.Amount).toFormat(),
    block: unsignedQuantity(row.BlockNumber)?.toString() ?? null,
    blockHash: row.blockHash ?? null,
    fee: isOwnSend(row) ? formatFee(row.PaidFees) : null,
  };
}
