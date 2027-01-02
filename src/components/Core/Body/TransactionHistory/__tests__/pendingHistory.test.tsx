/** @jest-environment jsdom */

// The payments this wallet saved itself: from waiting to settled, beside what
// the explorer lists.
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
} from "@/test-utils/fakeRouterHistory";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import axios from "axios";
import { deferred } from "@/test-utils/deferred";
import TransactionHistory from "../TransactionHistory";
import { transactionHistoryStore } from "@/stores/transactionHistoryStore";
import { displayAddress } from "@/utils/historyRow";

const from = `Q${"a".repeat(128)}`;
const to = `Q${"b".repeat(128)}`;
const hash = `0x${"c".repeat(128)}`;
const details = { blockchain: "TEST_NET", from, to, hash, amount: "1.25" };
const mockRpc = jest.fn<Promise<unknown>, [unknown]>();
const mockStore = {
  qrlStore: {
    activeAccount: { accountAddress: from },
    qrlConnection: { blockchain: "TEST_NET" },
    qrlInstance: { requestManager: { send: mockRpc } },
  },
};

jest.mock("axios");
jest.mock("react-router", () => mockRouterModule());
// Back has its own tests.
jest.mock("@/components/Core/Layout/PageBack", () => ({
  PageBack: () => null,
  RouteBack: () => null,
}));
jest.mock("@/components/SEO/SEO", () => ({ SEO: () => null }));
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
jest.mock("@/config", () => ({
  SERVER_URL: "https://wallet.example/api",
  getExplorerAddressUrl: () => "https://explorer.example/address",
  getExplorerTxUrl: () => "https://explorer.example/tx",
  getExplorerBlockUrl: () => "https://explorer.example/block",
}));
jest.mock("@/components/UI/QrlAddress", () => ({
  QrlAddress: ({ address }: { address: string }) => address,
}));
jest.mock("@/utils/nativeApp", () => ({
  copyToClipboard: jest.fn(),
  openExternalUrl: jest.fn(),
}));
jest.mock("@/utils", () => ({
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));

const rows = () =>
  screen.getAllByRole("link", { name: /^Sent/ }).map((row) => row.textContent);
/** Opens the card of the only payment. */
const openCard = () => {
  fireEvent.click(screen.getByRole("link", { name: /^Sent/ }));
};
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
/** The entry with which the explorer catches up with the payment. */
const indexed = (status: string) => ({
  ID: "backend-id",
  InOut: 0,
  TxType: "0x2",
  Address: from,
  From: from,
  To: to,
  TxHash: hash,
  TimeStamp: "0x42",
  Amount: "1.25",
  BlockNumber: "0x42",
  PaidFees: "0.000315",
  Status: status,
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  fakeHistory.reset("/tx-history");
  localStorage.clear();
  transactionHistoryStore.reload();
  mockStore.qrlStore.activeAccount.accountAddress = from;
  mockStore.qrlStore.qrlConnection.blockchain = "TEST_NET";
  jest.mocked(axios).post.mockResolvedValue({ data: { transactions: [] } });
  mockRpc.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("shows amount, recipient, hash and plain pending status while backend history is loading", () => {
  jest.mocked(axios).post.mockReturnValue(new Promise(() => undefined));
  transactionHistoryStore.record(details);
  render(<TransactionHistory />);
  expect(rows()).toEqual(["Sent-1.25 QuantaTo QBbBbbBBb...BbbBbbBbPending"]);
  openCard();
  expect(title()).toBe("Signed and sent");
  expect(screen.getByText(/waiting to be included in a block/)).toBeTruthy();
  expect(screen.getByText("1.25 Quanta")).toBeTruthy();
  expect(screen.getByText(displayAddress(to))).toBeTruthy();
  expect(screen.getByText(hash)).toBeTruthy();
});

it("immediately renders a new broadcast while history is already open and survives reopening", async () => {
  const view = render(<TransactionHistory />);
  await screen.findByText("No transactions found");
  act(() => {
    transactionHistoryStore.record(details);
  });
  expect(rows()).toEqual([expect.stringMatching(/Pending$/)]);
  expect(screen.queryByText("No transactions found")).toBeNull();
  view.unmount();
  transactionHistoryStore.reload();
  render(<TransactionHistory />);
  expect(rows()).toEqual([expect.stringMatching(/Pending$/)]);
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Loading..." })).toBeNull();
  });
});

it.each([
  ["0x1", "Confirmed", "Transaction Completed"],
  ["0x0", "Failed", "Transaction failed"],
])(
  "reconciles a reloaded broadcast into %s and deduplicates backend catch-up",
  async (status, label, cardTitle) => {
    transactionHistoryStore.record(details);
    mockRpc.mockResolvedValue({
      transactionHash: hash,
      blockNumber: "0x42",
      status,
    });
    const view = render(<TransactionHistory />);
    await waitFor(() => {
      expect(rows()).toEqual([expect.stringMatching(new RegExp(`${label}$`))]);
    });
    expect(screen.queryByText("Pending")).toBeNull();
    view.unmount();
    jest
      .mocked(axios)
      .post.mockResolvedValue({ data: { transactions: [indexed(status)] } });
    render(<TransactionHistory />);
    // The fee and the block are on the card, and one of each.
    openCard();
    await screen.findByText("0.000315 Quanta");
    expect(screen.getByText("66")).toBeTruthy();
    expect(title()).toBe(cardTitle);
    expect(
      screen.getAllByRole("link", { name: /^Sent/, hidden: true }),
    ).toHaveLength(1);
  },
);

it("keeps recent local transactions visible when the backend is unavailable", async () => {
  transactionHistoryStore.record(details);
  jest.mocked(axios).post.mockRejectedValue(new Error("offline"));
  render(<TransactionHistory />);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Unable to load transaction history. Please try again.",
  );
  expect(rows()).toEqual(["Sent-1.25 QuantaTo QBbBbbBBb...BbbBbbBbPending"]);
  expect(screen.queryByText("No transactions found")).toBeNull();
});

it("keeps the card open when the explorer's entry replaces the local one", async () => {
  const backend = deferred<unknown>();
  jest.mocked(axios).post.mockReturnValue(backend.promise);
  transactionHistoryStore.record(details);
  render(<TransactionHistory />);
  openCard();
  const opened = fakeHistory.current();
  expect(title()).toBe("Signed and sent");
  await act(() => {
    backend.resolve({ data: { transactions: [indexed("0x1")] } });
    return backend.promise;
  });
  expect(title()).toBe("Transaction Completed");
  expect(screen.queryByText(/waiting to be included in a block/)).toBeNull();
  expect(screen.getByText("66")).toBeTruthy();
  expect(screen.getByText("0.000315 Quanta")).toBeTruthy();
  expect(screen.getByText(hash)).toBeTruthy();
  expect(fakeHistory.current()).toBe(opened);
});

it("fails closed on malformed history and retains the local send", async () => {
  transactionHistoryStore.record(details);
  jest
    .mocked(axios)
    .post.mockResolvedValue({ data: { transactions: [{ Amount: {} }] } });
  render(<TransactionHistory />);
  await screen.findByRole("alert");
  expect(rows()).toEqual([expect.stringMatching(/Pending$/)]);
});

it("isolates account and network switches and ignores an old in-flight receipt", async () => {
  transactionHistoryStore.record(details);
  const receipt = deferred<unknown>();
  mockRpc.mockReturnValueOnce(receipt.promise);
  const view = render(<TransactionHistory />);
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Loading..." })).toBeNull();
  });
  expect(rows()).toEqual([expect.stringMatching(/Pending$/)]);
  mockStore.qrlStore.activeAccount.accountAddress = to;
  view.rerender(<TransactionHistory />);
  expect(screen.queryByText("Pending")).toBeNull();
  mockStore.qrlStore.activeAccount.accountAddress = from;
  mockStore.qrlStore.qrlConnection.blockchain = "MAIN_NET";
  view.rerender(<TransactionHistory />);
  await act(() => {
    receipt.resolve({ transactionHash: hash, blockNumber: "0x42", status: "0x1" });
    return receipt.promise;
  });
  expect(screen.queryByText("Pending")).toBeNull();
  expect(transactionHistoryStore.getSnapshot().entries[0]?.state).toBe(
    "pending",
  );
});

it("continues pending receipt checks and stops when the view unmounts", async () => {
  jest.useFakeTimers();
  transactionHistoryStore.record(details);
  const view = render(<TransactionHistory />);
  await act(async () => {
    await Promise.resolve();
  });
  const initial = mockRpc.mock.calls.length;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(10000);
  });
  expect(mockRpc.mock.calls.length).toBeGreaterThan(initial);
  view.unmount();
  const stopped = mockRpc.mock.calls.length;
  await jest.advanceTimersByTimeAsync(20000);
  expect(mockRpc).toHaveBeenCalledTimes(stopped);
});

// The wallet can show the history twice for a moment, as in a change of pages.
it.each(["first", "second"])(
  "shares one poller across views when the %s unmounts first",
  async (gone) => {
    jest.useFakeTimers();
    transactionHistoryStore.record(details);
    const first = render(<TransactionHistory />);
    const second = render(<TransactionHistory />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockRpc).toHaveBeenCalledTimes(2);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10000);
    });
    expect(mockRpc).toHaveBeenCalledTimes(4);
    (gone === "first" ? first : second).unmount();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10000);
    });
    expect(mockRpc).toHaveBeenCalledTimes(6);
    (gone === "first" ? second : first).unmount();
    await jest.advanceTimersByTimeAsync(20000);
    expect(mockRpc).toHaveBeenCalledTimes(6);
  },
);

it("keeps one request in flight across views and discards it after both close", async () => {
  jest.useFakeTimers();
  transactionHistoryStore.record(details);
  const receipt = deferred<unknown>();
  mockRpc.mockReturnValueOnce(receipt.promise);
  const first = render(<TransactionHistory />);
  const second = render(<TransactionHistory />);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(30000);
  });
  expect(mockRpc).toHaveBeenCalledTimes(1);
  first.unmount();
  second.unmount();
  await act(() => {
    receipt.resolve({ transactionHash: hash, blockNumber: "0x42", status: "0x1" });
    return receipt.promise;
  });
  expect(transactionHistoryStore.getSnapshot().entries[0]?.state).toBe(
    "pending",
  );
});

it("shows a payment that could not be saved, and says so", async () => {
  jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  act(() => {
    transactionHistoryStore.record(details);
  });
  render(<TransactionHistory />);
  await waitFor(() => {
    expect(screen.getByRole("alert").textContent).toContain(
      "could not be saved",
    );
  });
  expect(rows()).toEqual([expect.stringMatching(/Pending$/)]);
});
