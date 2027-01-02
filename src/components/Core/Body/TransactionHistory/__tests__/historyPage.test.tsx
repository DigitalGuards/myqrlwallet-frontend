/** @jest-environment jsdom */

// The history page with the real Back and the real route trail: the list under
// its days, and the card that a row opens.
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
  useFakeLocation,
} from "@/test-utils/fakeRouterHistory";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import axios from "axios";
import RouteMonitor from "@/components/Core/RouteMonitor/RouteMonitor";
import { transactionHistoryStore } from "@/stores/transactionHistoryStore";
import { displayAddress } from "@/utils/historyRow";
import {
  copyToClipboard,
  isInNativeApp,
  openExternalUrl,
} from "@/utils/nativeApp";
import { resetNativeBackForTests } from "@/utils/nativeBack";
import TransactionHistory from "../TransactionHistory";

const ACCOUNT = `Q${"a".repeat(128)}`;
const OTHER = `Q${"b".repeat(128)}`;
const hashOf = (digit: string) => `0x${digit.repeat(128)}`;
const PAYMENT = hashOf("c");
const NEWER = hashOf("d");
const BLOCK = hashOf("e");
/** 15 January 2027, 8:00 in the morning. The tests run in UTC. */
const START = 1_800_000_000;
const DAY = 24 * 60;

const mockRpc = jest.fn<Promise<unknown>, [unknown]>();
const mockStore = {
  qrlStore: {
    activeAccount: { accountAddress: ACCOUNT },
    qrlConnection: { blockchain: "TEST_NET", isConnected: false },
    qrlInstance: { requestManager: { send: mockRpc } },
  },
};
/** The network's explorer, or none. */
let mockExplorer: string;

jest.mock("axios");
jest.mock("react-router", () => mockRouterModule());
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
jest.mock("@/components/SEO/SEO", () => ({ SEO: () => null }));
jest.mock("@/config", () => ({
  SERVER_URL: "https://wallet.example/api",
  getExplorerAddressUrl: (address: string) =>
    mockExplorer && `${mockExplorer}/address/${address}`,
  getExplorerTxUrl: (hash: string) =>
    mockExplorer && `${mockExplorer}/tx/${hash}`,
  getExplorerBlockUrl: (block: string) =>
    mockExplorer && `${mockExplorer}/block/${block}`,
}));
jest.mock("@/utils", () =>
  jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn"),
);
jest.mock("@/utils/nativeApp", () => ({
  copyToClipboard: jest.fn(),
  openExternalUrl: jest.fn(),
  isInNativeApp: jest.fn(),
}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: { setActivePage: () => Promise.resolve() },
}));
jest.mock("@/router/router", () => ({
  ROUTES:
    jest.requireActual<typeof import("@/router/routes")>("@/router/routes")
      .ROUTES,
}));

/** The wallet around the page: the scroll container, and the page shown. */
function Wallet() {
  const { pathname } = useFakeLocation();
  return (
    <>
      <RouteMonitor />
      {pathname === "/tx-history" ? (
        <TransactionHistory />
      ) : (
        <h1>Page {pathname}</h1>
      )}
    </>
  );
}

let root: HTMLElement;
function show() {
  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  return render(<Wallet />, { container: root });
}

const stamp = (minutes: number) => `0x${(START + minutes * 60).toString(16)}`;
/** What the explorer lists for a payment of this account. */
const indexed = (patch: Record<string, unknown> = {}) => ({
  ID: "1",
  InOut: 0,
  TxType: "0x2",
  Address: ACCOUNT,
  From: ACCOUNT,
  To: OTHER,
  TxHash: hashOf("1"),
  TimeStamp: stamp(0),
  Amount: "1.5",
  BlockNumber: "30521",
  PaidFees: "0.000315",
  Status: "0x1",
  ...patch,
});
const explorerLists = (...rows: unknown[]) => {
  jest
    .mocked(axios)
    .post.mockResolvedValueOnce({ data: { transactions: rows } });
};
/** A full page of the explorer, so there may be more: one row a minute. */
const fullPage = (from: number) =>
  Array.from({ length: 20 }, (_, index) =>
    indexed({
      ID: `row ${from - index}`,
      TxHash: `0x${(from - index).toString(16).padStart(128, "0")}`,
      TimeStamp: stamp(from - index),
      Amount: String(from - index),
    }),
  );

/** A payment this wallet saved itself when it was sent. */
function pay(
  patch: { hash?: string; asset?: string; amount?: string } = {},
  minutes = 0,
) {
  jest.spyOn(Date, "now").mockReturnValue((START + minutes * 60) * 1000);
  const saved = transactionHistoryStore.record({
    blockchain: "TEST_NET",
    from: ACCOUNT,
    to: OTHER,
    hash: PAYMENT,
    amount: "1.987654",
    ...patch,
  });
  if (!saved) throw new Error("fixture: the payment was not saved");
}
/** Its receipt arrives. */
function receive(hash = PAYMENT, status = "0x1") {
  act(() => {
    transactionHistoryStore.settle("TEST_NET", ACCOUNT, hash, {
      transactionHash: hash,
      blockHash: BLOCK,
      blockNumber: "0x7739",
      status,
      gasUsed: "0x5208",
      effectiveGasPrice: 15000000007n,
    });
  });
}

/** The rows that can be reached: none while a card is open. */
const links = () => screen.queryAllByRole("link", { name: /^(Sent|Received)/ });
const link = (position = 0) => {
  const found = links()[position];
  if (!found) throw new Error(`No row at ${position}`);
  return found;
};
const texts = () => links().map((row) => row.textContent);
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
/** The fields of the open card, in order. */
const fields = () => {
  const values = screen.queryAllByRole("definition");
  return screen
    .queryAllByRole("term")
    .map((term, index) => [term.textContent, values[index]?.textContent]);
};
const here = () => {
  const { pathname, search } = fakeHistory.current();
  return `${pathname}${search}`;
};
const pressBack = () => {
  const back = screen.getByRole("button", { name: "Back" });
  // A click in a browser gives the button the focus first; fireEvent does not.
  back.focus();
  expect(document.activeElement).toBe(back);
  fireEvent.click(back);
};
/** The first answer of the explorer is in. */
const loaded = () =>
  waitFor(() => {
    expect(screen.queryByText("Loading...")).toBeNull();
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  resetNativeBackForTests();
  localStorage.clear();
  transactionHistoryStore.reload();
  fakeHistory.reset("/tx-history");
  mockExplorer = "https://explorer.example";
  mockStore.qrlStore.activeAccount.accountAddress = ACCOUNT;
  mockStore.qrlStore.qrlConnection.blockchain = "TEST_NET";
  jest.mocked(axios).post.mockResolvedValue({ data: { transactions: [] } });
  jest.mocked(copyToClipboard).mockResolvedValue(true);
  jest.mocked(isInNativeApp).mockReturnValue(false);
  mockRpc.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("the list", () => {
  it("puts the transactions under their days, the newest first", async () => {
    explorerLists(
      indexed({ ID: "1", TimeStamp: stamp(5) }),
      indexed({ ID: "2", TxHash: hashOf("2"), InOut: 1, From: OTHER }),
      indexed({ ID: "3", TxHash: hashOf("3"), TimeStamp: stamp(-DAY) }),
    );
    show();
    await loaded();
    const to = displayAddress(OTHER).slice(0, 3);
    const days = screen.getAllByRole("heading", { level: 2 });
    expect(days.map((day) => day.textContent)).toEqual([
      "Jan 15, 2027",
      "Jan 14, 2027",
    ]);
    const ofDay = days.map((day) => {
      const section = day.closest("section");
      if (!section) throw new Error("No section");
      return within(section)
        .getAllByRole("link")
        .map((row) => row.textContent);
    });
    expect(ofDay).toEqual([
      [
        expect.stringMatching(
          new RegExp(`^Sent-1.5 QuantaTo ${to}.*8:05\\sAM$`),
        ),
        expect.stringMatching(
          new RegExp(`^Received\\+1.5 QuantaFrom ${to}.*8:00\\sAM$`),
        ),
      ],
      [expect.stringMatching(/^Sent-1.5 Quanta.*8:00\sAM$/)],
    ]);
  });

  it.each([
    ["a received payment", { InOut: 1, From: OTHER }, "+1.5", "text-success"],
    ["a sent payment", {}, "-1.5", "text-foreground"],
    ["a failed payment", { Status: "0x0" }, "-1.5", "text-muted-foreground"],
    [
      "a call that moved nothing",
      { Amount: "0" },
      "0",
      "text-muted-foreground",
    ],
    ["dust", { Amount: "0.00000012" }, "<0.000001", "text-foreground"],
    [
      "an amount below 1",
      { Amount: "0.00609291" },
      "-0.006092",
      "text-foreground",
    ],
    [
      "an amount below 1,000",
      { Amount: "512.987654" },
      "-512.9876",
      "text-foreground",
    ],
    [
      "a large amount",
      { Amount: "1234567.899" },
      "-1,234,567.89",
      "text-foreground",
    ],
  ])("writes %s", async (_name, patch, text, tone) => {
    explorerLists(indexed(patch));
    show();
    await loaded();
    const amount = within(link()).getByText(text);
    expect(amount.parentElement?.textContent).toBe(`${text} Quanta`);
    expect(amount.parentElement?.className.split(" ")).toContain(tone);
  });

  it.each([
    ["a token", "MQW", "5", "M", null],
    ["a collectible", "NFT #2", "1", "", "lucide-images"],
    ["Quanta", "Quanta", "5", "", null],
  ])(
    "draws %s, and names it in words only once",
    async (_name, asset, amount, letter, icon) => {
      pay({ asset, amount });
      show();
      await loaded();
      const coin = link().querySelector('[aria-hidden="true"]');
      expect(coin?.textContent).toBe(letter);
      if (icon) expect(coin?.querySelector(`.${icon}`)).not.toBeNull();
      // What a screen reader gets starts with the words of the row.
      expect(
        screen.getByRole("link", {
          name: new RegExp(`^Sent -${amount} ${asset} To `),
        }),
      ).toBe(link());
      fireEvent.click(link());
      expect(fields()[0]).toEqual(["Amount", `${amount} ${asset}`]);
    },
  );

  it("says in words what did not go well, and nothing for an unknown end", async () => {
    explorerLists(
      indexed({ ID: "1", Status: "0x0" }),
      indexed({ ID: "2", TxHash: hashOf("2"), Status: undefined }),
    );
    show();
    await loaded();
    expect(texts()).toEqual([
      expect.stringMatching(/Failed$/),
      expect.stringMatching(/8:00\sAM$/),
    ]);
  });

  it("keeps saying Confirmed while the page is open, whatever comes above it", async () => {
    pay();
    const view = show();
    await loaded();
    const state = () => {
      const item = screen.getByText("-1.9876").closest("li");
      if (!item) throw new Error("No row");
      // The second one is for a screen reader, which gets each change.
      return [
        within(item).getByRole("link").textContent.slice(-9),
        within(item).getByRole("status").textContent,
      ];
    };
    expect(state()).toEqual([expect.stringMatching(/Pending$/), "Pending"]);
    receive();
    expect(state()).toEqual(["Confirmed", "Confirmed"]);

    act(() => {
      pay({ hash: NEWER, amount: "2" }, 1);
    });
    expect(texts()).toEqual([
      expect.stringMatching(/^Sent-2 .*Pending$/),
      expect.stringMatching(/^Sent-1.9876 .*Confirmed$/),
    ]);
    act(() => {
      pay({ hash: hashOf("f"), amount: "3" }, DAY);
    });
    expect(links()).toHaveLength(3);
    expect(state()).toEqual(["Confirmed", "Confirmed"]);

    // The next visit shows its time, as for every other payment.
    view.unmount();
    show();
    await loaded();
    expect(texts()[2]).toMatch(/^Sent-1.9876 .*8:00\sAM$/);
  });

  it("leaves a saved payment out until the explorer's rows reach its time", async () => {
    pay({}, 50);
    receive();
    explorerLists(...fullPage(100));
    explorerLists(
      indexed({
        ID: "60",
        TxHash: hashOf("6"),
        TimeStamp: stamp(60),
        Amount: "60",
      }),
      indexed({ ID: "50", TxHash: PAYMENT, TimeStamp: stamp(50) }),
      indexed({
        ID: "40",
        TxHash: hashOf("4"),
        TimeStamp: stamp(40),
        Amount: "40",
      }),
    );
    show();
    await loaded();
    // It was there before the explorer answered, and would stand under rows
    // it does not follow.
    expect(links()).toHaveLength(20);
    expect(texts().filter((row) => row.includes("1.9876"))).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    await waitFor(() => {
      expect(links()).toHaveLength(23);
    });
    expect(texts().slice(20)).toEqual([
      expect.stringMatching(/^Sent-60 /),
      expect.stringMatching(/^Sent-1.9876 /),
      expect.stringMatching(/^Sent-40 /),
    ]);
  });
});

describe("the card", () => {
  const PENDING = [
    ["Amount", "1.987654 Quanta"],
    ["Recipient", displayAddress(OTHER)],
    ["Transaction Hash", PAYMENT],
  ];
  const SETTLED = [
    ...PENDING,
    ["Block hash", BLOCK],
    ["Block number", "30521"],
    ["Network fee", "0.000315 Quanta"],
  ];

  it("opens from its row, and turns into the completed payment while it is open", async () => {
    jest.useFakeTimers();
    pay();
    show();
    await act(() => jest.advanceTimersByTimeAsync(0));
    fireEvent.click(link());
    expect(here()).toBe(`/tx-history?tx=${PAYMENT}`);
    expect(title()).toBe("Signed and sent");
    expect(screen.getByText("Jan 15, 2027, 8:00 AM")).toBeTruthy();
    expect(
      screen.getByText(
        "Your transaction was signed and broadcast. It is waiting to be included in a block.",
      ),
    ).toBeTruthy();
    expect(fields()).toEqual(PENDING);
    // The list is out of reach while the card is open.
    expect(links()).toEqual([]);

    mockRpc.mockResolvedValue({
      transactionHash: PAYMENT,
      blockHash: BLOCK,
      blockNumber: "0x7739",
      status: "0x1",
      gasUsed: "0x5208",
      effectiveGasPrice: 15000000007n,
    });
    await act(() => jest.advanceTimersByTimeAsync(10000));
    expect(title()).toBe("Transaction Completed");
    expect(screen.queryByText(/waiting to be included/)).toBeNull();
    expect(fields()).toEqual(SETTLED);
    expect(
      screen.getByText("Transaction Completed").closest("[aria-live]"),
    ).not.toBeNull();
    pressBack();
    expect(texts()).toEqual([expect.stringMatching(/Confirmed$/)]);
  });

  it.each([
    ["failed", "0x0", "Transaction failed", ["Amount", "1.5 Quanta"]],
    ["unknown", undefined, "Transaction Details", ["Status", "Unavailable"]],
  ])(
    "names a payment whose end is %s",
    async (_name, Status, heading, firstField) => {
      explorerLists(indexed({ Status }));
      show();
      await loaded();
      fireEvent.click(link());
      expect(title()).toBe(heading);
      expect(fields()[0]).toEqual(firstField);
    },
  );

  it("names a payment that was dropped or replaced", async () => {
    pay();
    const key = `qrl:transaction-history:v1:TEST_NET:${ACCOUNT.toLowerCase()}:${PAYMENT}`;
    localStorage.setItem(
      key,
      (localStorage.getItem(key) ?? "").replace('"pending"', '"dropped"'),
    );
    show();
    await loaded();
    expect(texts()).toEqual([expect.stringMatching(/Failed$/)]);
    fireEvent.click(link());
    expect(title()).toBe("Failed (dropped or replaced)");
    expect(fields()).toEqual(PENDING);
  });

  it("shows a payment as an older release saved it, without the block hash", async () => {
    pay();
    receive();
    const key = `qrl:transaction-history:v1:TEST_NET:${ACCOUNT.toLowerCase()}:${PAYMENT}`;
    const saved = localStorage.getItem(key) ?? "";
    const older = saved.replace(`,"blockHash":"${BLOCK}"`, "");
    expect(older).not.toBe(saved);
    localStorage.setItem(key, older);
    show();
    await loaded();
    expect(texts()).toEqual([expect.stringMatching(/8:00\sAM$/)]);
    fireEvent.click(link());
    expect(title()).toBe("Transaction Completed");
    expect(fields()).toEqual(
      SETTLED.filter(([label]) => label !== "Block hash"),
    );
  });

  it("names the sender of a received payment, and no fee", async () => {
    explorerLists(
      indexed({ InOut: 1, From: OTHER, To: ACCOUNT }),
      indexed({ ID: "2", InOut: 1, From: "", To: ACCOUNT }),
    );
    show();
    await loaded();
    fireEvent.click(link());
    expect(fields()).toEqual([
      ["Amount", "1.5 Quanta"],
      ["From", displayAddress(OTHER)],
      ["Transaction Hash", hashOf("1")],
      ["Block number", "30521"],
    ]);
    pressBack();
    fireEvent.click(link(1));
    expect(fields()[1]).toEqual(["From", "Unknown sender"]);
    expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();
  });

  it("names a contract creation, and leaves out a fee nobody knows", async () => {
    explorerLists(indexed({ To: "", PaidFees: undefined }));
    show();
    await loaded();
    fireEvent.click(link());
    expect(fields()).toEqual([
      ["Amount", "1.5 Quanta"],
      ["Recipient", "Contract creation"],
      ["Transaction Hash", hashOf("1")],
      ["Block number", "30521"],
    ]);
  });

  it("opens the right one of two rows with the same hash", async () => {
    explorerLists(
      indexed({ ID: "sent", To: ACCOUNT }),
      indexed({ ID: "received", InOut: 1, To: ACCOUNT }),
    );
    show();
    await loaded();
    fireEvent.click(link(0));
    expect(fields().map(([label]) => label)).toContain("Recipient");
    pressBack();
    fireEvent.click(link(1));
    expect(fields().map(([label]) => label)).toContain("From");
  });

  it("links to the explorer, and copies each value whole", async () => {
    pay();
    receive();
    show();
    await loaded();
    fireEvent.click(link());
    const targets = screen
      .getAllByRole("link")
      .map((anchor) => [
        anchor.getAttribute("aria-label") ?? anchor.textContent,
        anchor.getAttribute("href"),
        anchor.getAttribute("target"),
        anchor.getAttribute("rel"),
      ]);
    const outside = ["_blank", "noopener noreferrer"];
    expect(targets).toEqual([
      [
        `View transaction ${PAYMENT} on explorer`,
        `https://explorer.example/tx/${PAYMENT}`,
        ...outside,
      ],
      ["30521", "https://explorer.example/block/30521", ...outside],
    ]);

    for (const [name, value, copied] of [
      ["Copy address", displayAddress(OTHER), "Address copied"],
      ["Copy transaction hash", PAYMENT, "Transaction hash copied"],
      ["Copy block hash", BLOCK, "Block hash copied"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(await screen.findByRole("button", { name: copied })).toBeTruthy();
      expect(copyToClipboard).toHaveBeenLastCalledWith(value);
    }
  });

  it("links nowhere on a network without an explorer, and keeps the values", async () => {
    mockExplorer = "";
    pay();
    receive();
    show();
    await loaded();
    expect(screen.queryByRole("button", { name: /Explorer/ })).toBeNull();
    fireEvent.click(link());
    // Nor an empty link, which a search by role does not find.
    expect(root.querySelector("dd a")).toBeNull();
    expect(fields()).toEqual(SETTLED);
  });
});

it("opens the account's page on the explorer", async () => {
  show();
  await loaded();
  fireEvent.click(screen.getByRole("button", { name: "View All in Explorer" }));
  expect(openExternalUrl).toHaveBeenCalledWith(
    `https://explorer.example/address/${ACCOUNT}`,
  );
});

describe("the way back", () => {
  const openSecond = async () => {
    explorerLists(
      indexed({ ID: "1" }),
      indexed({ ID: "2", TxHash: hashOf("2"), Amount: "7" }),
    );
    fakeHistory.reset("/");
    show();
    fakeHistory.navigate("/tx-history");
    await loaded();
    const row = link(1);
    root.scrollTop = 640;
    fireEvent.click(row);
    expect(title()).toBe("Transaction Completed");
    expect(fields()[0]).toEqual(["Amount", "7 Quanta"]);
    // The card starts at its top, with Back in view.
    expect(root.scrollTop).toBe(0);
    return row;
  };
  const expectListAt = (row: HTMLElement) => {
    expect(here()).toBe("/tx-history");
    expect(title()).toBe("Transaction History");
    expect(link(1)).toBe(row);
    expect(root.scrollTop).toBe(640);
    expect(document.activeElement).toBe(row);
  };

  it.each([
    ["web wallet", false],
    ["phone app", true],
  ])(
    "leads from the card to its row, and from the list to Home, in the %s",
    async (_name, inApp) => {
      jest.mocked(isInNativeApp).mockReturnValue(inApp);
      const row = await openSecond();
      pressBack();
      expectListAt(row);
      pressBack();
      expect(here()).toBe("/");
      // On the web each Back was the browser's own, so nothing is left behind.
      if (!inApp) expect(fakeHistory.index()).toBe(0);
    },
  );

  it("is the same with the browser's own Back, and Forward opens the card again", async () => {
    const row = await openSecond();
    fakeHistory.back();
    expectListAt(row);
    fakeHistory.forward();
    expect(title()).toBe("Transaction Completed");
    expect(root.scrollTop).toBe(0);
    fakeHistory.back();
    fakeHistory.back();
    expect(here()).toBe("/");
  });

  it("leads to the list, then Home, when the address itself names the payment", async () => {
    explorerLists(indexed());
    fakeHistory.load(["/", "/tx-history", `/tx-history?tx=${hashOf("1")}`]);
    show();
    await loaded();
    expect(title()).toBe("Transaction Completed");
    pressBack();
    expect(here()).toBe("/tx-history");
    expect(title()).toBe("Transaction History");
    expect(links()).toHaveLength(1);
    pressBack();
    expect(here()).toBe("/");
  });

  it("shows the list for an address that names an unknown payment", async () => {
    explorerLists(indexed());
    fakeHistory.reset(`/tx-history?tx=${hashOf("9")}`);
    show();
    await loaded();
    expect(title()).toBe("Transaction History");
    expect(links()).toHaveLength(1);
    expect(fields()).toEqual([]);
    pressBack();
    expect(here()).toBe("/");
  });

  it("opens no card by itself when a later page lists that payment", async () => {
    explorerLists(...fullPage(100));
    explorerLists(indexed({ ID: "9", TxHash: hashOf("9") }));
    fakeHistory.reset(`/tx-history?tx=${hashOf("9")}`);
    show();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Load More" }));
    await waitFor(() => {
      expect(links()).toHaveLength(21);
    });
    expect(title()).toBe("Transaction History");
    expect(here()).toBe("/tx-history");
    expect(fakeHistory.length()).toBe(1);
  });

  it.each([
    ["account", OTHER, "TEST_NET"],
    ["network", ACCOUNT, "MAIN_NET"],
  ])("closes the card when the %s changes", async (_name, account, network) => {
    pay();
    const view = show();
    await loaded();
    fireEvent.click(link());
    expect(title()).toBe("Signed and sent");
    mockStore.qrlStore.activeAccount.accountAddress = account;
    mockStore.qrlStore.qrlConnection.blockchain = network;
    view.rerender(<Wallet />);
    await screen.findByText("No transactions found");
    expect(title()).toBe("Transaction History");
    expect(fields()).toEqual([]);
  });

  it("starts another account's list at its top after a card of the first", async () => {
    explorerLists(...fullPage(100));
    const view = show();
    await loaded();
    root.scrollTop = 640;
    fireEvent.click(link(9));
    expect(title()).toBe("Transaction Completed");
    explorerLists(...fullPage(50));
    mockStore.qrlStore.activeAccount.accountAddress = OTHER;
    view.rerender(<Wallet />);
    await screen.findByText("-50");
    expect(title()).toBe("Transaction History");
    expect(links()).toHaveLength(20);
    expect(root.scrollTop).toBe(0);
  });
});
