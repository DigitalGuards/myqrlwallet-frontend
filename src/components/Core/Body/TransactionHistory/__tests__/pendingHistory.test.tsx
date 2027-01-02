/** @jest-environment jsdom */

// The page Back has its own tests; this one renders the page without a router.
jest.mock("@/components/Core/Layout/PageBack", () => ({
  PageBack: () => null,
  RouteBack: () => null,
}));
jest.mock("@/components/SEO/SEO", () => ({ SEO: () => null }));
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import axios from "axios";
import { deferred } from "@/test-utils/deferred";
import TransactionHistory from "../TransactionHistory";
import { TransactionHistoryPopup } from "../../AccountList/ActiveAccount/TransactionHistoryPopup";
import { transactionHistoryStore } from "@/stores/transactionHistoryStore";
import { displayAddress } from "@/utils/historyRow";
import { copyToClipboard, openExternalUrl } from "@/utils/nativeApp";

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
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
jest.mock("@/config", () => ({
  SERVER_URL: "https://wallet.example/api",
  getExplorerAddressUrl: () => "https://explorer.example/address",
  getExplorerTxUrl: (txHash: string) => `https://explorer.example/tx/${txHash}`,
}));
jest.mock("@/utils/formatting", () => ({
  formatBalance: (value: string) => value,
}));
jest.mock("@/components/UI/QrlAddress", () => ({
  QrlAddress: ({ address }: { address: string }) => address,
  CompactAddressText: ({ address }: { address: string }) => address,
}));
jest.mock("@/utils/nativeApp", () => ({
  copyToClipboard: jest.fn(),
  openExternalUrl: jest.fn(),
}));
jest.mock("@/utils", () => ({
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));

beforeEach(() => {
  jest.resetAllMocks();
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
  expect(screen.getByText("Pending")).toBeTruthy();
  expect(screen.getByText("1.25")).toBeTruthy();
  expect(screen.getByText(to)).toBeTruthy();
  expect(screen.getByText(hash)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "View" }));
  expect(screen.getByText("Transaction Details")).toBeTruthy();
  expect(screen.getAllByText("Pending")).toHaveLength(2);
});

it("immediately renders a new broadcast while history is already open and survives reopening", async () => {
  const view = render(<TransactionHistory />);
  await screen.findByRole("button", { name: "No more transactions" });
  act(() => {
    transactionHistoryStore.record(details);
  });
  expect(screen.getByText("Pending")).toBeTruthy();
  view.unmount();
  transactionHistoryStore.reload();
  render(<TransactionHistory />);
  expect(screen.getByText("Pending")).toBeTruthy();
  await screen.findByRole("button", { name: "No more transactions" });
});

it.each([
  ["0x1", "Confirmed"],
  ["0x0", "Failed"],
])(
  "reconciles a reloaded broadcast into %s and deduplicates backend catch-up",
  async (status, label) => {
    transactionHistoryStore.record(details);
    mockRpc.mockResolvedValue({
      transactionHash: hash,
      blockNumber: "0x42",
      status,
    });
    const view = render(<TransactionHistory />);
    await screen.findByText(label);
    expect(screen.queryByText("Pending")).toBeNull();
    view.unmount();
    jest.mocked(axios).post.mockResolvedValue({
      data: {
        transactions: [
          {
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
            Status: status,
          },
        ],
      },
    });
    render(<TransactionHistory />);
    await screen.findByRole("button", { name: "No more transactions" });
    expect(screen.getAllByRole("button", { name: "View" })).toHaveLength(1);
    expect(screen.getByText(label)).toBeTruthy();
  },
);

it("keeps recent local transactions visible when the backend is unavailable", async () => {
  transactionHistoryStore.record(details);
  jest.mocked(axios).post.mockRejectedValue(new Error("offline"));
  render(
    <TransactionHistoryPopup
      accountAddress={from}
      blockchain="TEST_NET"
      isOpen
      onClose={() => undefined}
    />,
  );
  await screen.findByRole("alert");
  expect(screen.getByText("Pending")).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.getByText("Sent")).toBeTruthy();
  expect(screen.getByText("-1.25 Quanta")).toBeTruthy();
  expect(screen.getByText(`To ${displayAddress(to)}`)).toBeTruthy();
  expect(screen.queryByText("No transactions found")).toBeNull();
});

describe("the rows of the history popup", () => {
  const second = `0x${"d".repeat(128)}`;
  const show = (sentHash?: string) =>
    render(
      <TransactionHistoryPopup
        accountAddress={from}
        blockchain="TEST_NET"
        isOpen
        sentHash={sentHash}
        onClose={() => undefined}
      />,
    );
  const rows = () =>
    screen.getAllByRole("listitem").map((item) => within(item));
  const states = () =>
    rows().map((row) =>
      row.getByRole("button", { name: /^Sent/ }).getAttribute("aria-expanded"),
    );

  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    transactionHistoryStore.record(details);
    jest.spyOn(Date, "now").mockReturnValue(1_800_000_060_000);
    transactionHistoryStore.record({ ...details, hash: second });
  });

  it("starts folded and folds open one at a time", async () => {
    show();
    await screen.findAllByRole("listitem");
    expect(states()).toEqual(["false", "false"]);
    for (const [index, expected] of [
      [0, ["true", "false"]],
      [1, ["false", "true"]],
      [1, ["false", "false"]],
    ] as const) {
      const row = rows()[index];
      if (!row) throw new Error("Missing row");
      fireEvent.click(row.getByRole("button", { name: /^Sent/ }));
      expect(states()).toEqual(expected);
    }
  });

  it("opens with the details of the payment that was just sent", async () => {
    show(second);
    await screen.findAllByRole("listitem");
    expect(states()).toEqual(["true", "false"]);
    const button = screen.getByRole("button", { expanded: true });
    const region = button.getAttribute("aria-controls");
    expect(region && document.getElementById(region)?.textContent).toContain(
      "Waiting for the next one",
    );
  });

  it("copies the whole hash and opens the explorer page of the transaction", async () => {
    jest.mocked(copyToClipboard).mockResolvedValue(true);
    show(second);
    fireEvent.click(
      await screen.findByRole("button", { name: "Copy transaction hash" }),
    );
    expect(copyToClipboard).toHaveBeenCalledWith(second);
    expect(
      await screen.findByRole("button", { name: "Transaction hash copied" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "View transaction on Explorer" }),
    );
    expect(openExternalUrl).toHaveBeenCalledWith(
      `https://explorer.example/tx/${second}`,
    );
  });

  it("keeps the payment open when the explorer's entry replaces the local one", async () => {
    const backend = deferred<unknown>();
    jest.mocked(axios).post.mockReturnValue(backend.promise);
    show(second);
    await screen.findByText("Waiting for the next one");
    await act(() => {
      backend.resolve({
        data: {
          transactions: [
            {
              ID: "backend-id",
              InOut: 0,
              TxType: "0x2",
              Address: from,
              From: from,
              To: to,
              TxHash: second,
              TimeStamp: "0x6b49d23c",
              Amount: "1.25",
              BlockNumber: "30521",
              PaidFees: "0.000315",
              Status: "0x1",
            },
          ],
        },
      });
      return backend.promise;
    });
    const open = within(
      screen.getByRole("dialog"),
    ).getByRole("button", { expanded: true });
    expect(open.textContent).toContain("Confirmed");
    expect(screen.getByText("30,521")).toBeTruthy();
    expect(screen.getByText("0.000315 Quanta")).toBeTruthy();
    expect(screen.getByTitle(second)).toBeTruthy();
  });
});

it("fails closed on malformed history and retains the local send", async () => {
  transactionHistoryStore.record(details);
  jest
    .mocked(axios)
    .post.mockResolvedValue({ data: { transactions: [{ Amount: {} }] } });
  render(<TransactionHistory />);
  await screen.findByRole("alert");
  expect(screen.getByText("Pending")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "View" })).toHaveLength(1);
});

it("isolates account and network switches and ignores an old in-flight receipt", async () => {
  transactionHistoryStore.record(details);
  const receipt = deferred<unknown>();
  mockRpc.mockReturnValueOnce(receipt.promise);
  const view = render(<TransactionHistory />);
  await screen.findByRole("button", { name: "No more transactions" });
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

it.each(["page", "popup"])(
  "shares one poller across views when %s unmounts first",
  async (first) => {
    jest.useFakeTimers();
    transactionHistoryStore.record(details);
    const page = render(<TransactionHistory />);
    const popup = render(
      <TransactionHistoryPopup
        accountAddress={from}
        blockchain="TEST_NET"
        isOpen
        onClose={() => undefined}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockRpc).toHaveBeenCalledTimes(2);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10000);
    });
    expect(mockRpc).toHaveBeenCalledTimes(4);
    (first === "page" ? page : popup).unmount();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10000);
    });
    expect(mockRpc).toHaveBeenCalledTimes(6);
    (first === "page" ? popup : page).unmount();
    await jest.advanceTimersByTimeAsync(20000);
    expect(mockRpc).toHaveBeenCalledTimes(6);
  },
);

it("keeps one request in flight across views and discards it after both close", async () => {
  jest.useFakeTimers();
  transactionHistoryStore.record(details);
  const receipt = deferred<unknown>();
  mockRpc.mockReturnValueOnce(receipt.promise);
  const page = render(<TransactionHistory />);
  const popup = render(
    <TransactionHistoryPopup
      accountAddress={from}
      blockchain="TEST_NET"
      isOpen
      onClose={() => undefined}
    />,
  );
  await act(async () => {
    await jest.advanceTimersByTimeAsync(30000);
  });
  expect(mockRpc).toHaveBeenCalledTimes(1);
  page.unmount();
  popup.unmount();
  await act(() => {
    receipt.resolve({ transactionHash: hash, blockNumber: "0x42", status: "0x1" });
    return receipt.promise;
  });
  expect(transactionHistoryStore.getSnapshot().entries[0]?.state).toBe(
    "pending",
  );
});

it("keeps local entries searchable and displays persistence failures", async () => {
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
  fireEvent.change(
    screen.getByPlaceholderText("Search loaded transactions..."),
    { target: { value: to } },
  );
  expect(screen.getByText("Pending")).toBeTruthy();
});

it("closes the history popup with Escape and returns focus to the opener", async () => {
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setOpen(true);
          }}
        >
          History
        </button>
        <TransactionHistoryPopup
          accountAddress={from}
          blockchain="TEST_NET"
          isOpen={open}
          onClose={() => {
            setOpen(false);
          }}
        />
      </>
    );
  }
  render(<Host />);
  const opener = screen.getByRole("button", { name: "History" });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole("dialog");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(document.activeElement).toBe(opener);
});
