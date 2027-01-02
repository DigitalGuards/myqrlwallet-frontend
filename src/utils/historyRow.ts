import { BigNumber } from "bignumber.js";
import type { HistoryRow } from "@/utils/transactionHistory";
import { historyStatus, unsignedQuantity } from "@/utils/transactionHistory";
import { formatBalance } from "@/utils/formatting";
import { normalizeQrlAddress } from "@/utils/web3/address";

const DUST_DISPLAY_FLOOR = new BigNumber("0.000001");
const FEE_DECIMALS = 8;

export type HistoryTone = "success" | "danger" | "warning" | "muted";

export interface HistoryRowView {
  title: "Received" | "Sent";
  counterpartyLabel: string;
  /** Address in its canonical QIP-55 checksum casing, or null when absent. */
  counterparty: string | null;
  amount: string;
  amountTone: HistoryTone;
  unit: string;
  status: string;
  statusTone: HistoryTone;
  time: string;
  hash: string;
  /** The amount with every digit, where `amount` leaves some out. */
  exactAmount: string | null;
  /** The number of its block, or null while it is in none. */
  block: string | null;
  /** What this account paid the network, or null when unknown or paid by others. */
  fee: string | null;
}

/** One canonical casing for every address the popup shows. */
export function displayAddress(address: string): string {
  return normalizeQrlAddress(address) ?? address;
}

export function formatTxAmount(amount: string): string {
  const bn = new BigNumber(amount);
  if (bn.isNaN() || bn.isZero()) return "0";
  if (bn.abs().lt(DUST_DISPLAY_FLOOR)) return "<0.000001";
  return formatBalance(amount);
}

function exactTxAmount(amount: string): string | null {
  const bn = new BigNumber(amount);
  if (bn.isNaN() || bn.isZero()) return null;
  // The dust text is no number, so it never equals the amount.
  return bn.eq(formatTxAmount(amount).replace(/,/g, ""))
    ? null
    : bn.toFormat();
}

function formatFee(fee: string | undefined): string | null {
  const bn = new BigNumber(fee ?? 0);
  if (!bn.gt(0)) return null;
  const shown = bn.dp(FEE_DECIMALS, BigNumber.ROUND_DOWN);
  return shown.isZero() ? "<0.00000001" : shown.toFormat();
}

export function formatHistoryTime(timestamp: string): string {
  const date = new Date(parseInt(timestamp, 16) * 1000);
  return Number.isNaN(date.getTime())
    ? "Unknown time"
    : date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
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

/** The `historyRowKey` of a payment this account sent. */
export function sentRowKey(hash: string): string {
  return `sent:${hash.toLowerCase()}`;
}

/**
 * Names a row for as long as the history is open. An own payment goes by its
 * hash, so it stays the same row when the explorer's entry replaces the local
 * one. Received and internal rows can share that hash and go by their ID.
 */
export function historyRowKey(row: HistoryRow): string {
  return isOwnSend(row) ? sentRowKey(row.TxHash) : `row:${row.ID}`;
}

export function historyRowView(row: HistoryRow): HistoryRowView {
  const incoming = row.InOut === 1;
  const raw = incoming ? row.From : row.To;
  const amountText = formatTxAmount(row.Amount);
  const isZero = amountText === "0";
  const block = unsignedQuantity(row.BlockNumber);
  const sign = isZero || amountText.startsWith("<") ? "" : incoming ? "+" : "-";
  return {
    title: incoming ? "Received" : "Sent",
    counterpartyLabel: incoming ? "From" : "To",
    counterparty: raw ? displayAddress(raw) : null,
    amount: `${sign}${amountText}`,
    amountTone: isZero ? "muted" : incoming ? "success" : "danger",
    unit: row.asset ?? "Quanta",
    status: historyStatus(row),
    statusTone: statusTone(row),
    time: formatHistoryTime(row.TimeStamp),
    hash: row.TxHash,
    exactAmount: exactTxAmount(row.Amount),
    // Grouped like the amounts beside it, which read the same in every language.
    block: block === null ? null : block.toLocaleString("en-US"),
    fee: isOwnSend(row) ? formatFee(row.PaidFees) : null,
  };
}
