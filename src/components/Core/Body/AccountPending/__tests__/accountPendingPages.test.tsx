/** @jest-environment jsdom */
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
} from "@/test-utils/fakeRouterHistory";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import AccountList from "@/components/Core/Body/AccountList/AccountList";
import CreateToken from "@/components/Core/Body/CreateToken/CreateToken";
import Home from "@/components/Core/Body/Home/Home";
import TransactionHistory from "@/components/Core/Body/TransactionHistory/TransactionHistory";
import Transfer from "@/components/Core/Body/Transfer/Transfer";
import type { AccountPendingState } from "@/stores/qrlStore";

/**
 * The pages that have something to say to a user without an account. They may
 * say it only when it is certain that none is stored: the stored accounts are
 * read after the network has answered, so a slow or missing network used to
 * greet the owner of a wallet as a new user.
 */

jest.mock("react-router", () => ({
  ...mockRouterModule(),
  Link: ({ children }: { children?: ReactNode }) => children,
}));
jest.mock("@/components/Core/Layout/PageShell", () => ({
  PageShell: ({
    title,
    subtitle,
    children,
  }: {
    title: ReactNode;
    subtitle?: ReactNode;
    children?: ReactNode;
  }) => (
    <section>
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {children}
    </section>
  ),
}));
jest.mock("@/router/router", () => ({
  ROUTES: jest.requireActual<typeof import("@/router/routes")>(
    "@/router/routes",
  ).ROUTES,
}));
jest.mock("@/config", () => ({
  QRL_PROVIDER: { TEST_NET: {} },
  getExplorerAddressUrl: () => "https://explorer.invalid/address",
  getExplorerTxUrl: () => "https://explorer.invalid/tx",
}));
jest.mock("@/utils", () => ({
  cn: jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn").cn,
  log: jest.fn(),
}));
jest.mock("@/utils/crypto", () => ({
  DeviceCredentialUnavailableError: class extends Error {},
  decryptStoredSeedWithPin: jest.fn(),
  getAddressFromMnemonicAsync: jest.fn(),
}));
jest.mock("@/utils/crypto/verifyPinWithLimit", () => ({
  PinVerificationError: class extends Error {},
  verifyPinWithLimit: jest.fn(),
}));
jest.mock("@/utils/nativeWalletMutation", () => ({
  walletMutations: { captureGeneration: jest.fn(), isCurrent: () => true },
}));
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => false,
  copyToClipboard: jest.fn(() => Promise.resolve(true)),
  openExternalUrl: jest.fn(),
  requestQRScan: jest.fn(),
  subscribeToNativeMessages: jest.fn(() => () => undefined),
  triggerHaptic: jest.fn(),
}));
let mockDesktop = false;
const mockListWallets = jest.fn<Promise<unknown>, []>();
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  desktopSigner: { listWallets: () => mockListWallets() },
}));
jest.mock("@/utils/web3", () => ({
  fetchBalance: jest.fn(),
  isValidQrlAddress: () => true,
  QRL_ZERO_ADDRESS: "Q0",
}));
jest.mock("@/utils/storage", () => ({
  STORAGE_EVENT_WALLET_SETTINGS: "test:wallet-settings-changed",
  StorageUtil: {
    getWalletSettings: () =>
      Promise.resolve({ showTokensCard: true, showNftsCard: true }),
    getBlockChain: () => Promise.resolve("TEST_NET"),
  },
}));
let mockStored = { walletCount: 0, isLoading: false };
jest.mock("@/hooks/useWalletLimit", () => ({
  useWalletLimit: () => ({
    isWalletLimitReached: false,
    maxWallets: 10,
    ...mockStored,
  }),
}));
jest.mock("@/hooks/useNetworkQrnsRecipient", () => ({
  useNetworkQrnsRecipient: () => ({
    status: "idle",
    source: null,
    input: "",
    normalizedName: null,
    address: null,
    message: null,
    bindingKey: "",
    captureSubmission: () => null,
    revalidateSubmission: () => null,
  }),
}));
jest.mock("@/components/SEO/SEO", () => ({ SEO: () => null }));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
// The setup buttons load on demand; here they answer at once.
jest.mock("@/utils/react", () => ({
  withSuspense: () => () => <p>Setup buttons</p>,
}));
jest.mock("@/components/Core/Body/Home/ConnectionBadge/ConnectionBadge", () =>
  () => null,
);

const mockRetry = jest.fn(() => Promise.resolve());
let mockPending: AccountPendingState | null = null;
let mockConnection = { isConnected: true, isLoading: false };
const createStore = () => ({
  qrlStore: {
    activeAccount: { accountAddress: "" },
    activeAccountSource: "seed",
    accountPending: mockPending,
    qrlConnection: { blockchain: "TEST_NET", ...mockConnection },
    qrlInstance: undefined,
    transactionStatus: { state: "idle" },
    getAccountBalance: () => "0",
    resetTransactionStatus: jest.fn(),
    fetchQrlConnection: mockRetry,
    estimateNativeTransferFee: jest.fn(() => Promise.resolve("0")),
  },
  tokenStore: { visibleTokenList: [], createToken: jest.fn() },
});
/** One store for the whole life of a page, as in the wallet. */
let mockStore = createStore();
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));

const START = "Let's start";
const PAGES: readonly {
  readonly page: ComponentType;
  readonly path: string;
  /** The title while nothing is known, which is the word of the menu. */
  readonly title: string;
  /** What the page tells a user who has no account. */
  readonly noAccount: string;
}[] = [
  { page: Home, path: "/", title: "Home", noAccount: START },
  {
    page: AccountList,
    path: "/account-list",
    title: "Accounts",
    noAccount: START,
  },
  {
    page: Transfer,
    path: "/transfer",
    title: "Send",
    noAccount: "You need to import an account before making transfers.",
  },
  {
    page: CreateToken,
    path: "/create-token",
    title: "Create a token",
    noAccount: "You need to import an account before creating tokens.",
  },
  {
    page: TransactionHistory,
    path: "/tx-history",
    title: "Transaction History",
    noAccount: "No transactions found",
  },
];

async function show(Page: ComponentType, path: string): Promise<void> {
  mockStore = createStore();
  fakeHistory.load([path]);
  await act(async () => {
    render(<Page />);
    await Promise.resolve();
  });
}

function expectNothingAboutAccounts(): void {
  for (const { noAccount } of PAGES) {
    expect(screen.queryByText(noAccount)).toBeNull();
  }
  expect(screen.queryByText("Setup buttons")).toBeNull();
  expect(screen.queryByText(/You are connected/)).toBeNull();
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPending = null;
  mockConnection = { isConnected: true, isLoading: false };
  mockDesktop = false;
  mockStored = { walletCount: 0, isLoading: false };
});
afterEach(cleanup);

describe.each(PAGES)("$path without an active account", (row) => {
  // Fails without the code: the page greets the owner of a wallet as a new
  // user for as long as the balances take.
  it("waits while the stored accounts are being read", async () => {
    mockPending = "loading";
    await show(row.page, row.path);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      row.title,
    );
    expect(screen.getByRole("status").textContent).toBe("Loading...");
    expectNothingAboutAccounts();
  });

  // Fails without the code on every page but Home.
  it("says that the network did not answer, and offers Retry", async () => {
    mockPending = "unreachable";
    mockConnection = { isConnected: false, isLoading: false };
    await show(row.page, row.path);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      row.title,
    );
    expect(screen.getByText("Connection failed")).toBeTruthy();
    expectNothingAboutAccounts();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockRetry).toHaveBeenCalledTimes(1);
  });

  it("speaks to a new user once it is certain that none is stored", async () => {
    await show(row.page, row.path);
    expect(screen.getByText(row.noAccount)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("Connection failed")).toBeNull();
  });
});

describe("Accounts on the desktop without a network", () => {
  const empty = () => Promise.resolve({ wallets: [], active: null });
  beforeEach(() => {
    mockDesktop = true;
    mockPending = "unreachable";
    mockConnection = { isConnected: false, isLoading: false };
    mockListWallets.mockImplementation(empty);
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // Fails without the code: the signer needs no network to create or import a
  // wallet, and Accounts is the only page that offered it offline.
  it("still offers to set up a wallet when the signer holds none", async () => {
    await show(AccountList, "/account-list");
    expect(screen.getByText("Connection failed")).toBeTruthy();
    expect(screen.getByText("Setup buttons")).toBeTruthy();
    expect(screen.queryByText(START)).toBeNull();
    expect(screen.queryByText(/You are connected/)).toBeNull();
  });

  it.each([
    ["the page lists a wallet", { walletCount: 1, isLoading: false }],
    ["the listed wallets are being counted", { walletCount: 0, isLoading: true }],
  ])("offers no setup while %s", async (_name, stored) => {
    mockStored = stored;
    await show(AccountList, "/account-list");
    expect(screen.getByText("Connection failed")).toBeTruthy();
    expectNothingAboutAccounts();
  });

  // Fails without the code: the list of the page expires after six hours and is
  // empty then, while the signer still holds the wallet.
  it.each<[string, () => Promise<unknown>]>([
    ["the signer holds a wallet", () => Promise.resolve({ wallets: [{}] })],
    ["the signer has not answered yet", () => new Promise(() => undefined)],
    ["the signer cannot answer", () => Promise.reject(new Error("no signer"))],
    ["the signer answers nothing", () => Promise.resolve(null)],
    ["the answer names no list", () => Promise.resolve({ wallets: null })],
  ])("offers no setup when %s", async (_name, answer) => {
    mockListWallets.mockImplementation(answer);
    await show(AccountList, "/account-list");
    expect(mockListWallets).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Connection failed")).toBeTruthy();
    expectNothingAboutAccounts();
  });

  it("does not ask the signer outside the desktop wallet", async () => {
    mockDesktop = false;
    await show(AccountList, "/account-list");
    expect(mockListWallets).not.toHaveBeenCalled();
    expectNothingAboutAccounts();
  });
});
