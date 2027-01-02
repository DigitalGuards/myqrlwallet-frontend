import {
  displayAddress,
  historyDays,
  historyRowKey,
  historyRowView,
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
      amount: "+1.5",
      amountTone: "success",
      unit: "Quanta",
    });
    expect(historyRowView(row({ InOut: 0 }))).toMatchObject({
      title: "Sent",
      amount: "-1.5",
      amountTone: "plain",
    });
  });

  it.each([
    ["nothing was moved", { Amount: "0" }, "0"],
    ["nothing was moved to this account", { Amount: "0", InOut: 1 }, "0"],
    ["the payment failed", { state: "failed" }, "-1.5"],
    ["the payment was dropped", { state: "dropped" }, "-1.5"],
  ] satisfies [string, Partial<HistoryRow>, string][])(
    "holds the amount back when %s",
    (_reason, patch, amount) => {
      expect(historyRowView(row(patch))).toMatchObject({
        amount,
        amountTone: "muted",
      });
    },
  );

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

  it.each([
    [undefined, "Quanta", "quanta", "Q"],
    ["Quanta", "Quanta", "quanta", "Q"],
    ["MQW", "MQW", "token", "M"],
    ["usdq", "usdq", "token", "U"],
    ["\u{1F98A} coin", "\u{1F98A} coin", "token", "\u{1F98A}"],
    ["NFT #2", "NFT #2", "nft", "N"],
  ])("names and draws the asset %j", (asset, unit, assetKind, initial) => {
    expect(historyRowView(row({ asset }))).toMatchObject({
      unit,
      assetKind,
      initial,
    });
  });

  it("handles a missing counterparty", () => {
    expect(historyRowView(row({ To: "" })).counterparty).toBeNull();
  });

  it.each([
    ["0.100000000000000000", "-0.1", "0.1"],
    ["40", "-40", "40"],
    ["0", "0", "0"],
    ["no number", "0", "0"],
    // Up to six decimals below 1, four below 1,000, and two above. What is
    // left out is cut off, so the list never names more than was moved.
    ["0.0060929", "-0.006092", "0.0060929"],
    ["0.99999999", "-0.999999", "0.99999999"],
    ["1.98769", "-1.9876", "1.98769"],
    ["999.99999", "-999.9999", "999.99999"],
    ["1234.5", "-1,234.5", "1,234.5"],
    ["1234.567", "-1,234.56", "1,234.567"],
    ["0.000001", "-0.000001", "0.000001"],
    ["0.00000012", "<0.000001", "0.00000012"],
  ])("writes %s short in the list and in full on its card", (...values) => {
    const [amount, short, exact] = values;
    expect(historyRowView(row({ Amount: amount }))).toMatchObject({
      amount: short,
      exactAmount: exact,
    });
  });

  it("writes the moment of a transaction, and its time of day alone", () => {
    const { time, clock } = historyRowView(row({}));
    expect(clock).toMatch(/\d/);
    expect(time).toContain(clock);
    expect(time).toContain("2025");
    expect(historyRowView(row({ TimeStamp: "" }))).toMatchObject({
      time: null,
      clock: null,
    });
  });

  it.each([
    ["0x7739", "30521"],
    ["30521", "30521"],
    ["", null],
  ])("reads block %j as %j", (value, block) => {
    expect(historyRowView(row({ BlockNumber: value })).block).toBe(block);
  });

  it("names the block by its hash only when this wallet knows it", () => {
    const blockHash = `0x${"b".repeat(128)}`;
    expect(historyRowView(row({ blockHash })).blockHash).toBe(blockHash);
    expect(historyRowView(row({})).blockHash).toBeNull();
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
    expect(historyRowKey(local)).toBe(hash);
    expect(historyRowKey(indexed)).toBe(hash);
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

describe("historyDays", () => {
  it("puts the rows under their dates, in the order they come in", () => {
    const rows = [
      row({ ID: "late", TimeStamp: "0x6800003c" }),
      row({ ID: "early", TimeStamp: "0x68000000" }),
      row({ ID: "days before", TimeStamp: "0x67fc0000" }),
      row({ ID: "no time", TimeStamp: "" }),
    ];
    const days = historyDays(rows);
    expect(days.map(({ rows: ofDay }) => ofDay.map(({ ID }) => ID))).toEqual([
      ["late", "early"],
      ["days before"],
      ["no time"],
    ]);
    expect(days[0]?.day).toContain("2025");
    expect(days[1]?.day).not.toBe(days[0]?.day);
    expect(days[2]?.day).toBeNull();
  });

  it("has no day without a row", () => {
    expect(historyDays([])).toEqual([]);
  });
});
