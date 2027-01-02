/** @jest-environment jsdom */

// A payment from the Send page to its entry in the history, with the real
// store, the real pages and the real Back. Only the signer, the node and the
// router are stand-ins.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import axios from "axios";
import { configure } from "mobx";
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
  useFakeLocation,
} from "@/test-utils/fakeRouterHistory";
import RouteMonitor from "@/components/Core/RouteMonitor/RouteMonitor";
import QrlStore from "@/stores/qrlStore";
import { transactionHistoryStore } from "@/stores/transactionHistoryStore";
import { createQrlRpc } from "@/test-utils/web3";
import { resetNativeBackForTests } from "@/utils/nativeBack";
import Home from "../../Home/Home";
import TransactionHistory from "../../TransactionHistory/TransactionHistory";
import Transfer from "../Transfer";

const FROM = `Q${"1".repeat(128)}`;
const mockTo = `Q${"2".repeat(128)}`;
const FIRST = `0x${"a".repeat(128)}`;
const SECOND = `0x${"c".repeat(128)}`;
const BLOCK = `0x${"b".repeat(128)}`;
const mockTokens = {
  visibleTokenList: [],
  refreshTokenBalances: () => Promise.resolve(),
};
let mockStore: { qrlStore: QrlStore; tokenStore: typeof mockTokens };
/** The page a reload comes back to, as the wallet remembers it. */
let mockActivePage: string;

jest.mock("axios");
jest.mock("react-router", () => mockRouterModule());
jest.mock("@/router/router", () => ({
  ROUTES:
    jest.requireActual<typeof import("@/router/routes")>("@/router/routes")
      .ROUTES,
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
  getExplorerBlockUrl: () => "https://explorer.example/block",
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
    getActivePage: () => Promise.resolve(mockActivePage),
    setActivePage: (page: string) => {
      mockActivePage = page;
      return Promise.resolve();
    },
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
  return (
    <>
      <RouteMonitor />
      {pathname === "/transfer" ? (
        <Transfer />
      ) : pathname === "/tx-history" ? (
        <TransactionHistory />
      ) : (
        <Home />
      )}
    </>
  );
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
  resetNativeBackForTests();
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
  jest.spyOn(QrlStore.prototype, "fetchQrlPrice").mockResolvedValue(undefined);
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
  mockActivePage = "/";
  fakeHistory.reset("/");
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
    blockHash: BLOCK,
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

/** Home, and from there the Send page. */
async function openSend() {
  const view = render(<Wallet />);
  await settle();
  fireEvent.click(screen.getByRole("link", { name: "Send" }));
  return view;
}

const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const rows = () => screen.getAllByRole("link", { name: /^Sent/ });
const texts = () => rows().map((row) => row.textContent);
function openRow(position: number) {
  const row = rows()[position];
  if (!row) throw new Error(`No row at ${position}`);
  fireEvent.click(row);
}
/** The fields of the open card, in order. */
function fields() {
  const values = screen.getAllByRole("definition");
  return screen
    .getAllByRole("term")
    .map((term, index) => [term.textContent, values[index]?.textContent]);
}
function pressBack() {
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
}

it.each([
  [1n, "Transaction Completed", "Confirmed"],
  [0n, "Transaction failed", "Failed"],
])(
  "opens the history with the payment and follows it to its receipt (status %s)",
  async (status, outcome, label) => {
    const view = await openSend();
    await pay("1.987654");

    // The history took the place of the form, and Home is right behind it.
    expect(fakeHistory.current()).toMatchObject({
      pathname: "/tx-history",
      search: "",
      state: null,
    });
    expect(fakeHistory.length()).toBe(2);
    expect(title()).toBe("Transaction History");
    expect(texts()).toEqual([
      expect.stringMatching(/^Sent-1\.9876 QuantaTo Q.*Pending$/),
    ]);

    openRow(0);
    expect(title()).toBe("Signed and sent");
    const sent = [
      ["Amount", "1.987654 Quanta"],
      ["Recipient", mockTo],
      ["Transaction Hash", FIRST],
    ];
    expect(fields()).toEqual(sent);

    const refreshes = fetchAccounts.mock.calls.length;
    getReceipt.mockResolvedValue(receiptOf(FIRST, status));
    await nextLook();
    expect(title()).toBe(outcome);
    expect(fields()).toEqual([
      ...sent,
      ["Block hash", BLOCK],
      ["Block number", "30521"],
      ["Network fee", "0.000315 Quanta"],
    ]);
    expect(fetchAccounts.mock.calls.length).toBe(refreshes + 1);

    pressBack();
    expect(title()).toBe("Transaction History");
    expect(texts()).toEqual([expect.stringMatching(new RegExp(`${label}$`))]);

    // A reload shows the history again, with the payment in it.
    view.unmount();
    resetNativeBackForTests();
    render(<Wallet />);
    await settle();
    expect(texts()).toEqual([expect.stringMatching(/^Sent-1\.9876 /)]);
  },
);

it("leads back from the payment to the list, and from the list to Home", async () => {
  await openSend();
  await pay("1");
  openRow(0);
  pressBack();
  expect(title()).toBe("Transaction History");
  pressBack();
  // The form is not in between: the payment cannot be sent twice by Back.
  expect(fakeHistory.current().pathname).toBe("/");
  expect(fakeHistory.index()).toBe(0);
  await settle();
  fireEvent.click(screen.getByRole("link", { name: "History" }));
  await settle();
  expect(title()).toBe("Transaction History");
  expect(rows()).toHaveLength(1);
});

it("goes on waiting for the receipt while the next form is opened and cancelled", async () => {
  await openSend();
  await pay("1");
  fakeHistory.navigate("/transfer");
  expect(screen.getByPlaceholderText("Enter amount")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await settle();
  expect(fakeHistory.current().pathname).toBe("/");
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

it("lists the second of two payments in a row above the first", async () => {
  await openSend();
  await pay("1");
  act(() => {
    jest.advanceTimersByTime(1000);
  });
  fakeHistory.navigate("/transfer");
  await pay("2");
  expect(title()).toBe("Transaction History");
  expect(texts()).toEqual([
    expect.stringMatching(/^Sent-2 .*Pending$/),
    expect.stringMatching(/^Sent-1 .*Pending$/),
  ]);
  openRow(0);
  expect(fields()).toContainEqual(["Transaction Hash", SECOND]);
  pressBack();
  openRow(1);
  expect(fields()).toContainEqual(["Transaction Hash", FIRST]);
});
