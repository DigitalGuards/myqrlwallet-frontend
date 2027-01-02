/** @jest-environment jsdom */

// A payment from the Send page to its entry in the history, with the real
// store, the real history and the real pages. Only the signer, the node and
// the router are stand-ins.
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
import { configure } from "mobx";
import type { ReactNode } from "react";
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
  useFakeLocation,
} from "@/test-utils/fakeRouterHistory";
import QrlStore from "@/stores/qrlStore";
import { transactionHistoryStore } from "@/stores/transactionHistoryStore";
import { createQrlRpc } from "@/test-utils/web3";
import Home from "../../Home/Home";
import Transfer from "../Transfer";

const FROM = `Q${"1".repeat(128)}`;
const mockTo = `Q${"2".repeat(128)}`;
const FIRST = `0x${"a".repeat(128)}`;
const SECOND = `0x${"c".repeat(128)}`;
const mockTokens = {
  visibleTokenList: [],
  refreshTokenBalances: () => Promise.resolve(),
};
let mockStore: { qrlStore: QrlStore; tokenStore: typeof mockTokens };

jest.mock("axios");
jest.mock("react-router", () => ({
  ...mockRouterModule(),
  Link: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/router/router", () => ({
  ROUTES: { HOME: "/", TRANSFER: "/transfer", IMPORT_ACCOUNT: "/import" },
}));
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("@/config/runtimeProfile", () => ({
  IS_V3_PROFILE: false,
  historyNetwork: () => "testnet",
  profileStorageKey: (key: string) => key,
  assertSupportedAccountSource: jest.fn(),
}));
jest.mock("@/config", () => ({
  SERVER_URL: "https://wallet.example/api",
  EXPLORER_BASE: "",
  QRL_PROVIDER: { TEST_NET: { url: "https://rpc.example", explorer: "" } },
  getExplorerAddressUrl: () => "",
  getExplorerTxUrl: (hash: string) => `https://explorer.example/tx/${hash}`,
}));
jest.mock("@/utils", () => ({
  log: jest.fn(),
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));
jest.mock("@/utils/react", () => ({ withSuspense: () => () => null }));
jest.mock("@/desktop/bridge", () => ({ isDesktop: false }));
jest.mock("@/desktop/walletHydration", () => ({}));
jest.mock("@/utils/crypto", () => ({
  DeviceCredentialUnavailableError: class extends Error {},
}));
jest.mock("@/utils/nativeWalletMutation", () => ({
  walletMutations: { captureGeneration: () => 0, isCurrent: () => true },
}));
jest.mock("@/utils/nativeApp", () => ({
  copyToClipboard: jest.fn(() => Promise.resolve(true)),
  openExternalUrl: jest.fn(),
  isInNativeApp: () => false,
  isIPhone: () => false,
  requestQRScan: jest.fn(),
  subscribeToNativeMessages: () => jest.fn(),
  triggerHaptic: jest.fn(),
}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: {
    getBlockChain: () => Promise.resolve("TEST_NET"),
    getWalletSettings: () => Promise.resolve({}),
  },
  STORAGE_EVENT_WALLET_SETTINGS: "test:wallet-settings-changed",
}));
jest.mock("@/hooks/useNetworkQrnsRecipient", () => ({
  useNetworkQrnsRecipient: () => ({
    status: "success",
    address: mockTo,
    bindingKey: "recipient",
    captureSubmission: (input: string) => ({
      input,
      address: mockTo,
      bindingKey: "recipient",
    }),
    revalidateSubmission: () => mockTo,
  }),
}));
jest.mock("../../AddressBook/AddressBookPicker", () => ({
  AddressBookPicker: () => null,
}));
jest.mock("@/components/SEO/SEO", () => ({ SEO: () => null }));
jest.mock("../../Home/ConnectionFailed/ConnectionFailed", () => () => null);
jest.mock("../../Home/ConnectionBadge/ConnectionBadge", () => () => null);
jest.mock("../../Home/DecorativeAccountVideo", () => () => null);
jest.mock(
  "../../Home/AccountCreateImport/ActiveAccountDisplay/ActiveAccountDisplay",
  () => ({ ActiveAccountDisplay: () => null }),
);
jest.mock("../../Home/ReceivePopup", () => ({ ReceivePopup: () => null }));

function Wallet() {
  const { pathname } = useFakeLocation();
  return pathname === "/transfer" ? <Transfer /> : <Home />;
}

const getReceipt = jest.fn<Promise<unknown>, [string]>();
const fetchAccounts = jest.spyOn(QrlStore.prototype, "fetchAccounts");

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  configure({ enforceActions: "never" });
  jest.useFakeTimers();
  localStorage.clear();
  transactionHistoryStore.reload();
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: MockResizeObserver,
  });
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: jest.fn(),
  });
  jest.mocked(axios).post.mockResolvedValue({ data: { transactions: [] } });
  getReceipt.mockResolvedValue(null);
  jest
    .spyOn(QrlStore.prototype, "initializeBlockchain")
    .mockResolvedValue(undefined);
  fetchAccounts.mockResolvedValue(undefined);
  jest
    .spyOn(QrlStore.prototype, "fetchQrlPrice")
    .mockResolvedValue(undefined);
  jest
    .spyOn(QrlStore.prototype, "getAccountBalance")
    .mockReturnValue("10.0 Quanta");
  const qrlStore = new QrlStore();
  const rpc = createQrlRpc();
  Object.assign(rpc, { getTransactionReceipt: getReceipt });
  Object.assign(qrlStore, {
    qrlInstance: rpc,
    mobileProvider: {
      request: jest
        .fn<Promise<unknown>, []>()
        .mockResolvedValueOnce(FIRST)
        .mockResolvedValueOnce(SECOND),
    },
  });
  qrlStore.qrlConnection = {
    ...qrlStore.qrlConnection,
    blockchain: "TEST_NET",
    isConnected: true,
    isLoading: false,
  };
  qrlStore.activeAccount = {
    accountAddress: FROM,
    lastSeen: 0,
    source: "mobile",
  };
  mockStore = { qrlStore, tokenStore: mockTokens };
  fakeHistory.reset("/");
  fakeHistory.navigate("/transfer");
});
afterEach(() => {
  cleanup();
  mockStore.qrlStore.cancelReceiptPoller();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.clearAllMocks();
});

function receiptOf(hash: string, status: bigint) {
  return {
    transactionHash: hash,
    blockHash: `0x${"b".repeat(128)}`,
    blockNumber: 30521n,
    gasUsed: 21000n,
    effectiveGasPrice: 15000000007n,
    status,
  };
}

/** Lets everything that is already due finish. */
async function settle() {
  await act(() => jest.advanceTimersByTimeAsync(0));
}

async function pay(amount: string) {
  fireEvent.change(screen.getByPlaceholderText("QRL address or QNS name"), {
    target: { value: mockTo },
  });
  fireEvent.change(screen.getByPlaceholderText("Enter amount"), {
    target: { value: amount },
  });
  const send = screen.getByRole("button", { name: "Send Quanta" });
  await waitFor(() => {
    expect(send.hasAttribute("disabled")).toBe(false);
  });
  fireEvent.click(send);
  await settle();
}

/** The next look of the store at the receipt. */
async function nextLook() {
  await act(() => jest.advanceTimersByTimeAsync(5000));
}

function openRow() {
  const row = within(screen.getByRole("dialog"))
    .getByRole("button", { expanded: true })
    .closest("li");
  if (!row) throw new Error("No open row");
  return within(row);
}

it.each([
  [1n, "Confirmed"],
  [0n, "Failed"],
])(
  "opens the history with the payment and follows it to its receipt (status %s)",
  async (status, label) => {
    const view = render(<Wallet />);
    await settle();
    await pay("1.987654");

    expect(fakeHistory.current()).toMatchObject({ pathname: "/", state: null });
    expect(fakeHistory.length()).toBe(2);
    expect(
      screen.getByRole("heading", { name: "Recent Transactions" }),
    ).toBeTruthy();
    expect(openRow().getByRole("status").textContent).toBe("Pending");
    expect(openRow().getByText("Waiting for the next one")).toBeTruthy();
    expect(openRow().getByText("1.987654 Quanta")).toBeTruthy();
    expect(openRow().getByTitle(FIRST)).toBeTruthy();
    expect(openRow().queryByText("Network fee")).toBeNull();

    const refreshes = fetchAccounts.mock.calls.length;
    getReceipt.mockResolvedValue(receiptOf(FIRST, status));
    await nextLook();
    expect(openRow().getByRole("status").textContent).toBe(label);
    expect(openRow().getByText("30,521")).toBeTruthy();
    expect(openRow().getByText("0.000315 Quanta")).toBeTruthy();
    expect(fetchAccounts.mock.calls.length).toBe(refreshes + 1);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByRole("button", { expanded: true })).toBeNull();

    // A reload shows Home with the state the browser kept: none.
    view.unmount();
    render(<Wallet />);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

it.each([null, "sent", { sentHash: 7 }, { receiverAddress: mockTo }])(
  "opens Home without the history for any other state of the page (%j)",
  async (state) => {
    fakeHistory.navigate("/", { state });
    render(<Wallet />);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fakeHistory.current().state).toBe(state);
  },
);

it("goes on waiting for the receipt while the next form is opened and cancelled", async () => {
  render(<Wallet />);
  await settle();
  await pay("1");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fakeHistory.navigate("/transfer");
  expect(screen.getByPlaceholderText("Enter amount")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await settle();
  expect(fakeHistory.current().pathname).toBe("/");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(transactionHistoryStore.getSnapshot().entries[0]?.state).toBe(
    "pending",
  );

  const refreshes = fetchAccounts.mock.calls.length;
  getReceipt.mockResolvedValue(receiptOf(FIRST, 1n));
  await nextLook();
  expect(transactionHistoryStore.getSnapshot().entries[0]?.state).toBe(
    "confirmed",
  );
  expect(fetchAccounts.mock.calls.length).toBe(refreshes + 1);
});

it("opens the second of two payments in a row and leaves the first one folded", async () => {
  render(<Wallet />);
  await settle();
  await pay("1");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  act(() => {
    jest.advanceTimersByTime(1000);
  });
  fakeHistory.navigate("/transfer");
  await pay("2");
  expect(within(screen.getByRole("dialog")).getAllByRole("listitem")).toHaveLength(
    2,
  );
  expect(openRow().getByTitle(SECOND)).toBeTruthy();
  expect(screen.queryByTitle(FIRST)).toBeNull();
});
