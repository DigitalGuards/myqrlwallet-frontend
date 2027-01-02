/** @jest-environment jsdom */
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
} from "@/test-utils/fakeRouterHistory";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import axios from "axios";
import { OtherAccounts } from "../OtherAccounts/OtherAccounts";
import { ActiveAccount } from "../ActiveAccount/ActiveAccount";
import TransactionHistory from "../../TransactionHistory/TransactionHistory";
import QRView from "../../QRView/QRView";
import AccountImportSuccess from "../../ImportAccount/AccountImportSuccess/AccountImportSuccess";
import { FooterLinks } from "@/components/Core/Layout/Footer";

// A network may have no explorer (an optional mainnet setting). The helpers
// then return "" and every control that would open or encode it stays hidden.
let mockExplorer = "";
const mockAddress = `Q${"12".repeat(64)}`;
const mockOther = `Q${"34".repeat(64)}`;
let mockActiveNetwork: { explorer: string } | undefined;
const mockStore = {
  qrlStore: {
    activeAccount: { accountAddress: mockAddress },
    activeAccountSource: "seed",
    qrlAccounts: {
      accounts: [
        { accountAddress: mockAddress, source: "seed" },
        { accountAddress: mockOther, source: "seed" },
      ],
    },
    qrlConnection: { blockchain: "TEST_NET" },
    get activeNetwork() {
      return mockActiveNetwork;
    },
  },
};

jest.mock("axios");
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
jest.mock("@/config", () => ({
  SERVER_URL: "https://wallet.example/api",
  EXPLORER_BASE: "https://build-explorer.example",
  getExplorerAddressUrl: (address: string) =>
    mockExplorer ? `${mockExplorer}/address/${address}` : "",
  getExplorerTxUrl: (hash: string) =>
    mockExplorer ? `${mockExplorer}/tx/${hash}` : "",
  getExplorerBlockUrl: (block: string) =>
    mockExplorer ? `${mockExplorer}/block/${block}` : "",
}));
jest.mock("@/router/router", () => ({
  ROUTES: {
    HOME: "/",
    TRANSFER: "/transfer",
    PRIVACY: "/privacy",
    TERMS: "/terms",
    LEGAL: "/legal",
    TRANSACTION_HISTORY: "/tx-history",
  },
}));
jest.mock("react-router", () => mockRouterModule());
jest.mock("@/components/Core/Layout/PageShell", () => ({
  PageShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@/components/UI/QrlAddress", () => ({
  QrlAddress: () => null,
}));
jest.mock("@/utils/nativeApp", () => ({
  openExternalUrl: jest.fn(),
  copyToClipboard: jest.fn(() => Promise.resolve(true)),
}));
jest.mock("@/utils/mobileConnect/mobileConnection", () => ({
  disconnectMobile: jest.fn(),
}));
jest.mock("@/utils", () => ({
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));
jest.mock("../AccountId/AccountId", () => ({ AccountId: () => null }));
jest.mock("../AccountBalance/AccountBalance", () => ({
  AccountBalance: () => null,
}));
jest.mock("../CopyAddressButton/CopyAddressButton", () => ({
  CopyAddressButton: () => null,
}));

const post = jest.spyOn(axios, "post");
const historyRow = {
  ID: "row",
  InOut: 1,
  TxType: "0x2",
  Address: mockAddress,
  From: mockOther,
  To: mockAddress,
  TxHash: `0x${"ab".repeat(64)}`,
  TimeStamp: "0x1",
  Amount: "1",
  BlockNumber: "0x7739",
};

beforeEach(() => {
  jest.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  fakeHistory.reset("/");
  mockExplorer = "";
  mockActiveNetwork = undefined;
  mockStore.qrlStore.qrlConnection.blockchain = "TEST_NET";
});
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe.each([
  ["without an explorer", "", false],
  ["with an explorer", "https://explorer.example", true],
])("account explorer controls %s", (_label, explorer, shown) => {
  beforeEach(() => {
    mockExplorer = explorer;
  });

  it("shows the active account's explorer button and QR code only with a URL", () => {
    const view = render(<ActiveAccount />);
    expect(
      view.container.querySelector("button:has(.lucide-external-link)") !==
        null,
    ).toBe(shown);
    expect(screen.queryByText("Scan to open in Explorer") !== null).toBe(shown);
  });

  it("shows another account's explorer button only with a URL", () => {
    const view = render(<OtherAccounts />);
    expect(
      view.container.querySelector("button:has(.lucide-external-link)") !==
        null,
    ).toBe(shown);
  });

  it("encodes the explorer URL in the QR page only when there is one", () => {
    const view = render(<QRView />);
    expect(view.container.querySelector("svg") !== null).toBe(shown);
    expect(screen.queryByText("Scan to open in Explorer") !== null).toBe(shown);
  });

  it("offers View on Explorer after an import only with a URL", () => {
    render(
      <AccountImportSuccess account={{ address: mockAddress }} />,
    );
    expect(
      screen.queryByRole("button", { name: "View on Explorer" }) !== null,
    ).toBe(shown);
  });

  it("links a transaction, its block and View All only with a URL, and keeps the values", async () => {
    post.mockResolvedValueOnce({ data: { transactions: [historyRow] } });
    render(<TransactionHistory />);
    const row = await screen.findByRole("link", { name: /^Received/ });
    expect(
      screen.queryByRole("button", { name: "View All in Explorer" }) !== null,
    ).toBe(shown);
    fireEvent.click(row);
    // The card keeps its content either way; only the links go.
    expect(screen.getByText(historyRow.TxHash)).toBeTruthy();
    expect(screen.getByText("30521")).toBeTruthy();
    expect(
      screen.queryAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual(
      shown
        ? [`${explorer}/tx/${historyRow.TxHash}`, `${explorer}/block/30521`]
        : [],
    );
  });
});

it("leads from the active account to its history", () => {
  render(<ActiveAccount />);
  fireEvent.click(screen.getByRole("link", { name: "History" }));
  expect(fakeHistory.current().pathname).toBe("/tx-history");
});

describe("footer explorer link", () => {
  function explorerLink(): string | null {
    return (
      screen.queryByRole("link", { name: "Explorer" })?.getAttribute("href") ??
      null
    );
  }

  it("follows the active network's explorer", () => {
    mockActiveNetwork = { explorer: "https://mainnet.example" };
    render(<FooterLinks />);
    expect(explorerLink()).toBe("https://mainnet.example");
  });

  it("hides the link on a network without an explorer", () => {
    mockActiveNetwork = { explorer: "" };
    render(<FooterLinks />);
    expect(explorerLink()).toBeNull();
  });

  it("uses the build's starting network before the wallet connects", () => {
    render(<FooterLinks />);
    expect(explorerLink()).toBe("https://build-explorer.example");
  });
});
