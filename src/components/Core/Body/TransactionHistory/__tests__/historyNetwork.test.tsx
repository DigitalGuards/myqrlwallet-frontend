/** @jest-environment jsdom */

// What the page asks the explorer for, and what it makes of the answers.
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
import { createRoot } from "react-dom/client";
import { deferred } from "@/test-utils/deferred";
import TransactionHistory from "../TransactionHistory";

const mockStore = {
  qrlStore: {
    activeAccount: { accountAddress: "Q" + "1".repeat(128) },
    qrlConnection: { blockchain: "TEST_NET" },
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
  QrlAddress: () => null,
}));
jest.mock("@/utils/nativeApp", () => ({ openExternalUrl: jest.fn() }));
jest.mock("@/utils", () => ({
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));

const post = jest.spyOn(axios, "post");
/** A received row, which the list names by its sender. */
const row = (id: string) => ({
  ID: id,
  InOut: 1,
  TxType: "0x2",
  Address: "Q1",
  From: id,
  To: "Q1",
  TxHash: id,
  TimeStamp: "0x1",
  Amount: "1",
  BlockNumber: "0x1",
});
const page = (name: string, length = 20) =>
  Array.from({ length }, (_, index) => row(`${name}-${index}`));
const answer = (transactions: unknown) => ({ data: { transactions } });
const shown = () =>
  screen.queryAllByRole("listitem").map((item) => item.textContent);
/** The request with this number, counted from one. */
const request = (number: number) => {
  const [, body, options] = post.mock.calls[number - 1] ?? [];
  return { body, signal: options?.signal };
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  fakeHistory.reset("/tx-history");
  mockStore.qrlStore.qrlConnection.blockchain = "TEST_NET";
  mockStore.qrlStore.activeAccount.accountAddress = "Q" + "1".repeat(128);
});
afterEach(cleanup);

it("resets network pagination and prevents an old network response replacing new history", async () => {
  const oldResponse = deferred<unknown>();
  post.mockReturnValueOnce(oldResponse.promise);
  post.mockResolvedValueOnce(answer([row("mainnet-history")]));
  const view = render(<TransactionHistory />);
  expect(request(1).body).toMatchObject({ network: "testnet", page: 1 });
  mockStore.qrlStore.qrlConnection.blockchain = "MAIN_NET";
  view.rerender(<TransactionHistory />);
  await screen.findByText(/mainnet-history/);
  expect(request(2).body).toMatchObject({ network: "mainnet", page: 1 });
  expect(request(1).signal?.aborted).toBe(true);
  await act(() => {
    oldResponse.resolve(answer([row("obsolete-history")]));
    return oldResponse.promise;
  });
  expect(screen.queryByText(/obsolete-history/)).toBeNull();
  expect(shown()).toHaveLength(1);
});

it("lists nothing of the account before, and is silent about its request", async () => {
  const late = deferred<unknown>();
  post.mockResolvedValueOnce(answer(page("first")));
  post.mockReturnValueOnce(late.promise);
  const view = render(<TransactionHistory />);
  fireEvent.click(await screen.findByRole("button", { name: "Load More" }));
  expect(shown()).toHaveLength(20);

  const next = deferred<unknown>();
  post.mockReturnValueOnce(next.promise);
  mockStore.qrlStore.activeAccount.accountAddress = "Q" + "2".repeat(128);
  view.rerender(<TransactionHistory />);
  expect(shown()).toHaveLength(0);
  expect(request(2).signal?.aborted).toBe(true);
  // A stopped request ends with an error.
  await act(async () => {
    late.reject(new Error("canceled"));
    await late.promise.catch(() => undefined);
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("Loading...");

  await act(() => {
    next.resolve(answer([row("second")]));
    return next.promise;
  });
  expect(shown()).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

// The helpers of these tests run all steps of React as one. A person sees what
// stands on the page between them.
it("never calls the list empty before it has asked", async () => {
  post.mockReturnValueOnce(new Promise(() => undefined));
  const view = document.body.appendChild(document.createElement("div"));
  const seen: (string | null)[] = [];
  new MutationObserver(() => seen.push(view.textContent)).observe(view, {
    childList: true,
    subtree: true,
  });
  const root = createRoot(view);
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  try {
    root.render(<TransactionHistory />);
    await waitFor(() => {
      expect(seen.join()).toContain("Loading...");
    });
  } finally {
    root.unmount();
    view.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  }
  expect(seen.join()).not.toContain("No transactions found");
});

it("stops its request when the page is left", async () => {
  post.mockReturnValueOnce(new Promise(() => undefined));
  const view = render(<TransactionHistory />);
  await screen.findByText("Loading...");
  expect(request(1).signal?.aborted).toBe(false);
  view.unmount();
  expect(request(1).signal?.aborted).toBe(true);
});

it("resets exhausted pagination for a different account and retries the failed page", async () => {
  post.mockResolvedValueOnce(answer([]));
  const view = render(<TransactionHistory />);
  await screen.findByText("No transactions found");
  expect(screen.queryByRole("button", { name: "Load More" })).toBeNull();

  post.mockResolvedValueOnce(answer(page("new")));
  const other = "Q" + "2".repeat(128);
  mockStore.qrlStore.activeAccount.accountAddress = other;
  view.rerender(<TransactionHistory />);
  const more = await screen.findByRole("button", { name: "Load More" });
  expect(more).toHaveProperty("disabled", false);
  expect(request(2).body).toMatchObject({ address: other, page: 1 });
  expect(shown()).toHaveLength(20);

  post.mockRejectedValueOnce(new Error("temporary failure"));
  fireEvent.click(more);
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByRole("alert").textContent).toBe(
    "Unable to load transaction history. Please try again.",
  );
  // What was listed stays.
  expect(shown()).toHaveLength(20);

  post.mockResolvedValueOnce(answer([row("retried-page")]));
  fireEvent.click(retry);
  await screen.findByText(/retried-page/);
  expect(request(3).body).toMatchObject({ page: 2 });
  expect(request(4).body).toMatchObject({ page: 2 });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(shown()).toHaveLength(21);
});

it("loads one page after the other, and lists a row that moved along once", async () => {
  const first = page("first");
  // A payment that came in meanwhile moved the last row to the next page.
  const second = [...first.slice(-1), ...page("second", 19)];
  post.mockResolvedValueOnce(answer(first));
  post.mockResolvedValueOnce(answer(second));
  post.mockResolvedValueOnce(answer(page("third", 3)));
  render(<TransactionHistory />);
  fireEvent.click(await screen.findByRole("button", { name: "Load More" }));
  await screen.findByText(/second-18/);
  fireEvent.click(screen.getByRole("button", { name: "Load More" }));
  await screen.findByText(/third-2/);

  expect([1, 2, 3].map((number) => request(number).body)).toEqual([
    expect.objectContaining({ page: 1, limit: 20 }),
    expect.objectContaining({ page: 2, limit: 20 }),
    expect.objectContaining({ page: 3, limit: 20 }),
  ]);
  const rows = shown();
  expect(rows).toHaveLength(20 + 19 + 3);
  expect(new Set(rows).size).toBe(rows.length);
  // The last page was not full, so there is no more to load.
  expect(screen.queryByRole("button", { name: "Load More" })).toBeNull();
});

it("says that it is loading, and holds the button meanwhile", async () => {
  post.mockResolvedValueOnce(answer(page("first")));
  render(<TransactionHistory />);
  expect(screen.getByRole("status").textContent).toBe("Loading...");
  expect(screen.queryByRole("button", { name: /Load/ })).toBeNull();
  const more = await screen.findByRole("button", { name: "Load More" });
  post.mockReturnValueOnce(new Promise(() => undefined));
  fireEvent.click(more);
  await waitFor(() => {
    expect(screen.getByRole("button", { name: "Loading..." })).toHaveProperty(
      "disabled",
      true,
    );
  });
  expect(shown()).toHaveLength(20);
});

it("shows unavailable history explicitly and does not relabel it as empty", async () => {
  mockStore.qrlStore.qrlConnection.blockchain = "MAIN_NET";
  jest.mocked(axios.isAxiosError).mockReturnValue(true);
  post.mockRejectedValueOnce({ response: { status: 501 } });
  render(<TransactionHistory />);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Transaction history is unavailable for this network.",
  );
  expect(screen.queryByText("No transactions found")).toBeNull();
  // Asking again would not help.
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(request(1).body).toMatchObject({ network: "mainnet" });
});

it("offers another try when the first load fails, and calls nothing empty", async () => {
  post.mockRejectedValueOnce(new Error("offline"));
  render(<TransactionHistory />);
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByText("No transactions found")).toBeNull();
  post.mockResolvedValueOnce(answer([]));
  fireEvent.click(retry);
  await screen.findByText("No transactions found");
  expect(request(2).body).toMatchObject({ page: 1 });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("labels counterparties by direction, with contract creation only for outgoing", async () => {
  post.mockResolvedValueOnce(
    answer([
      { ...row("in"), From: "Qsender" },
      { ...row("out"), InOut: 0, To: "Qrecipient" },
      { ...row("in-no-from"), From: "" },
      { ...row("out-create"), InOut: 0, To: "" },
    ]),
  );
  render(<TransactionHistory />);
  await screen.findAllByText("Received");
  const rows = shown();
  expect(rows[0]).toMatch(/Received.*From Qsender/);
  expect(rows[1]).toMatch(/Sent.*To Qrecipient/);
  expect(rows[2]).toContain("Unknown sender");
  expect(rows[2]).not.toContain("From");
  expect(rows[3]).toContain("Contract creation");
});
