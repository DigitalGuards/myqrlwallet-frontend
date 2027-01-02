import {
  displayAddress,
  historyRowKey,
  historyRowView,
  sentRowKey,
} from "@/utils/historyRow";
import type { HistoryRow } from "@/utils/transactionHistory";

const body = "599f6618".repeat(16);
const lower = `Q${body}`;
const upper = `Q${body.toUpperCase()}`;
const other = `Q${"ab12cd34".repeat(16)}`;
const hash = `0x${"c".repeat(64)}`;

const row = (patch: Partial<HistoryRow>): HistoryRow => ({
  ID: "1",
  InOut: 0,
  TxType: "0x2",
  Address: lower,
  From: lower,
  To: other,
  TxHash: hash,
  TimeStamp: "0x68000000",
  Amount: "1.5",
  BlockNumber: "0x1",
  state: "confirmed",
  ...patch,
});

describe("displayAddress", () => {
  it("renders every casing of one address identically", () => {
    expect(displayAddress(lower)).toBe(displayAddress(upper));
    expect(displayAddress(lower).startsWith("Q")).toBe(true);
  });

  it("leaves non-addresses untouched", () => {
    expect(displayAddress("not-an-address")).toBe("not-an-address");
  });
});

describe("historyRowView", () => {
  it("shows the same casing for the sender of a received row and the recipient of a sent row", () => {
    const received = historyRowView(row({ InOut: 1, From: lower, To: other }));
    const sent = historyRowView(row({ InOut: 0, From: other, To: upper }));
    expect(received.counterparty).toBe(sent.counterparty);
    expect(received.counterpartyLabel).toBe("From");
    expect(sent.counterpartyLabel).toBe("To");
  });

  it("signs amounts and tones by direction", () => {
    expect(historyRowView(row({ InOut: 1 }))).toMatchObject({
      title: "Received",
      amountTone: "success",
      unit: "Quanta",
    });
    expect(historyRowView(row({ InOut: 0 }))).toMatchObject({
      title: "Sent",
      amountTone: "danger",
    });
    expect(historyRowView(row({ Amount: "0" })).amount).toBe("0");
  });

  it("maps states to status text and tone", () => {
    expect(historyRowView(row({ state: "pending" }))).toMatchObject({
      status: "Pending",
      statusTone: "warning",
    });
    expect(historyRowView(row({ state: "failed" })).statusTone).toBe("danger");
    expect(historyRowView(row({ state: "dropped" })).status).toBe(
      "Failed (dropped or replaced)",
    );
    expect(historyRowView(row({ state: "confirmed" })).statusTone).toBe(
      "success",
    );
  });

  it("uses the token symbol and handles a missing counterparty", () => {
    expect(historyRowView(row({ asset: "MQW" })).unit).toBe("MQW");
    expect(historyRowView(row({ To: "" })).counterparty).toBeNull();
  });

  it.each([
    ["0.100000000000000000", "-0.10", null],
    ["1234.5", "-1,234.50", null],
    ["0", "0", null],
    ["no number", "0", null],
    ["1.987654", "-1.98", "1.987654"],
    ["1234.567", "-1,234.56", "1,234.567"],
    ["0.00000012", "<0.000001", "0.00000012"],
  ])("gives every digit of %s only when some are left out", (...values) => {
    const [amount, short, exact] = values;
    expect(historyRowView(row({ Amount: amount }))).toMatchObject({
      amount: short,
      exactAmount: exact,
    });
  });

  it.each([
    ["0x7739", "30,521"],
    ["30521", "30,521"],
    ["", null],
  ])("reads block %j as %j", (value, block) => {
    expect(historyRowView(row({ BlockNumber: value })).block).toBe(block);
  });

  it.each([
    ["0.000315000000147000", "0.000315"],
    ["1234.5", "1,234.5"],
    ["0.000000001", "<0.00000001"],
    ["0", null],
    [undefined, null],
  ])("reads the fee %j as %j", (value, fee) => {
    expect(historyRowView(row({ PaidFees: value })).fee).toBe(fee);
  });

  it("names a fee only on what this account sent itself", () => {
    const PaidFees = "0.000315";
    expect(historyRowView(row({ InOut: 1, PaidFees })).fee).toBeNull();
    expect(historyRowView(row({ IsInternal: true, PaidFees })).fee).toBeNull();
  });
});

describe("historyRowKey", () => {
  it("keeps an own payment the same row when the explorer's entry replaces the local one", () => {
    const local = row({ ID: hash, BlockNumber: "", state: "pending" });
    const indexed = row({ ID: "17", TxHash: `0x${"C".repeat(64)}` });
    expect(historyRowKey(local)).toBe(sentRowKey(hash));
    expect(historyRowKey(indexed)).toBe(historyRowKey(local));
  });

  it("tells the other rows with the same hash apart", () => {
    const keys = [
      row({ ID: "17" }),
      row({ ID: "18", InOut: 1 }),
      row({ ID: "19", IsInternal: true }),
      row({ ID: "20", IsInternal: true }),
    ].map(historyRowKey);
    expect(new Set(keys).size).toBe(4);
  });
});
