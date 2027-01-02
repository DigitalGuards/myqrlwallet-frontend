import type { HistoryRow } from "@/utils/transactionHistory";

export function historyStatusKey(row: HistoryRow) {
  switch (row.state) {
    case "confirmed":
      return "history:confirmed";
    case "pending":
      return "history:pending";
    case "failed":
      return "history:failed";
    case "dropped":
      return "history:dropped";
    default:
      return "history:unknown";
  }
}

/** The title of a transaction's card. */
export function transactionTitleKey(row: HistoryRow) {
  switch (row.state) {
    case "confirmed":
      return "transfer:completed";
    case "pending":
      return "transfer:signedSent";
    case "failed":
      return "transfer:failed";
    case "dropped":
      return "history:dropped";
    default:
      return "history:detailsTitle";
  }
}
