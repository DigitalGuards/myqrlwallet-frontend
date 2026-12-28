/** @jest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import Settings from "../Settings";
import { ExportWalletFile } from "../ExportWalletFile";
import { NetworkSettings } from "../NetworkSettings/NetworkSettings";
import { DONATION_ADDRESS } from "@/config/donation";
import { StorageUtil } from "@/utils/storage";
import {
  decryptStoredSeedAsync,
  getAddressFromMnemonicAsync,
  WalletEncryptionUtil,
} from "@/utils/crypto";
import { rotateStoredSeedPin } from "@/utils/crypto/pinRotation";
import { deferred } from "@/test-utils/deferred";
import { logger } from "@/utils/log";
import { recordFailedAttempt, clearAttemptTracker } from "@/utils/crypto/pinAttemptTracker";

const address = `Q${"1".repeat(128)}`;
const mockNavigate = jest.fn(
  (_path: string): void | Promise<void> => undefined,
);
const mockSelectBlockchain = jest.fn((_network: string) => Promise.resolve());
const mockStore = {
  qrlStore: {
    activeAccount: { accountAddress: address },
    qrlConnection: { blockchain: "TEST_NET", isLoading: false },
    qrlInstance: {},
    selectBlockchain: mockSelectBlockchain,
  },
};
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
jest.mock("@/utils", () =>
  jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn"),
);
jest.mock("@/components/Core/Layout/PageShell", () => ({
  PageShell: ({ children }: { children: ReactNode }) => children,
}));
let mockShell = "web";
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockShell === "desktop";
  },
}));
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => mockShell === "native",
}));
let mockLocationState: unknown = null;
jest.mock("react-router", () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({
    pathname: "/settings",
    search: "",
    state: mockLocationState,
  }),
}));
jest.mock("@/router/router", () => ({
  ROUTES: { HOME: "/", LEGAL: "/legal" },
}));
jest.mock("@/config", () => ({
  IS_V3_PROFILE: false,
  QRL_PROVIDER: { TEST_NET: {}, MAIN_NET: {} },
  AVAILABLE_NETWORKS: [
    { id: "TEST_NET", name: "Testnet" },
    { id: "MAIN_NET", name: "Mainnet" },
  ],
}));
jest.mock("@/config/runtimeProfile", () => ({
  IS_V3_PROFILE: false,
  profileStorageKey: (key: string) => key,
}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: {
    getWalletSettings: jest.fn(),
    setWalletSettings: jest.fn(),
    hasEncryptedSeeds: jest.fn(),
    getBlockChain: jest.fn(),
    getAllEncryptedSeeds: jest.fn(),
  },
}));
jest.mock("@/utils/crypto/pinRotation", () => ({
  rotateStoredSeedPin: jest.fn(),
}));
jest.mock("@/utils/crypto", () => ({
  CryptoOperationError: class extends Error {},
  CryptoErrorCode: {},
  decryptStoredSeedAsync: jest.fn(),
  getAddressFromMnemonicAsync: jest.fn(),
  WalletEncryptionUtil: {
    validatePassword: () => true,
    downloadWallet: jest.fn(),
  },
}));
const mockLogoutRemoves = jest.fn(() => Promise.resolve("wallet"));
jest.mock("@/utils/logoutRemoves", () => ({
  logoutRemoves: () => mockLogoutRemoves(),
}));
const mockHandleLogout = jest.fn(() => Promise.resolve());
jest.mock("@/utils/logout", () => ({
  handleLogout: () => mockHandleLogout(),
}));
jest.mock("@/components/UI/QrlAddress", () => ({
  QrlAddress: ({ address }: { address: string }) => address,
}));

const settings = {
  autoLockTimeout: 900000,
  showTokensCard: false,
  showNftsCard: true,
};
const storedSeeds = [
  {
    address: "preserved-other-account",
    encryptedSeed: "other ciphertext",
    lastAccessed: 1,
  },
  { address, encryptedSeed: "active ciphertext", lastAccessed: 2 },
];
beforeEach(() => {
  jest.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  mockShell = "web";
  mockLocationState = null;
  mockStore.qrlStore.activeAccount.accountAddress = address;
  mockSelectBlockchain.mockResolvedValue(undefined);
  mockLogoutRemoves.mockResolvedValue("wallet");
  mockHandleLogout.mockResolvedValue(undefined);
  jest.mocked(StorageUtil).getWalletSettings.mockResolvedValue(settings);
  jest.mocked(StorageUtil).setWalletSettings.mockResolvedValue(undefined);
  jest.mocked(StorageUtil).hasEncryptedSeeds.mockResolvedValue(true);
  jest.mocked(StorageUtil).getBlockChain.mockResolvedValue("TEST_NET");
  jest.mocked(StorageUtil).getAllEncryptedSeeds.mockResolvedValue(storedSeeds);
  jest.mocked(decryptStoredSeedAsync).mockResolvedValue({
    mnemonic: "synthetic mnemonic",
    hexSeed: "synthetic seed",
  });
  jest.mocked(getAddressFromMnemonicAsync).mockResolvedValue(address);
  jest.mocked(WalletEncryptionUtil).downloadWallet.mockResolvedValue(undefined);
  jest.mocked(rotateStoredSeedPin).mockResolvedValue({ rotatedSeeds: 2 });
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function fillPins(values: string[]) {
  values.forEach((value, row) => {
    for (let index = 0; index < value.length; index++) {
      const digit = value.charAt(index);
      const input = screen.getAllByLabelText(`PIN digit ${index + 1}`)[row];
      if (!input) throw new Error("PIN input is missing");
      fireEvent.change(input, { target: { value: digit } });
    }
  });
}

function submitPinChange() {
  // The row that opened the panel has the same words.
  const panel = document.getElementById("change-pin-panel");
  if (!panel) throw new Error("The Change PIN panel is closed");
  fireEvent.click(within(panel).getByRole("button", { name: "Change PIN" }));
}

function submitExport() {
  fireEvent.click(screen.getByRole("button", { name: /Export wallet file/ }));
  fillPins(["123456"]);
  fireEvent.change(screen.getByLabelText("File Password"), {
    target: { value: "Synthetic!123" },
  });
  fireEvent.change(screen.getByLabelText("Confirm File Password"), {
    target: { value: "Synthetic!123" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Export wallet file" }));
}

it.each(["web", "native", "desktop"])(
  "preserves the renderer auto-lock editor and persistence in %s mode",
  async (shell) => {
    mockShell = shell;
    render(<Settings />);
    const timer = await screen.findByRole("spinbutton", {
      name: "Log out after",
    });
    await waitFor(() => {
      expect(timer).toHaveProperty("value", "15");
    });
    expect(timer).toHaveProperty("min", "1");
    expect(timer).toHaveProperty("max", "60");
    fireEvent.change(timer, { target: { value: "2" } });
    fireEvent.blur(timer);
    await waitFor(() => {
      expect(StorageUtil.setWalletSettings).toHaveBeenCalledWith({
        ...settings,
        autoLockTimeout: 120000,
      });
    });
    expect(StorageUtil.setWalletSettings).toHaveBeenCalledTimes(1);
    expect(timer).toHaveProperty("value", "2");
  },
);

it("shows the Theme row in every build", async () => {
  render(<Settings />);
  expect(await screen.findByLabelText("Theme")).toHaveProperty("value", "system");
});

const categoryNames = () =>
  screen
    .getAllByRole("tab")
    .map((item) => item.textContent);

it("lists the four groups in their order", async () => {
  render(<Settings />);
  await screen.findByRole("button", { name: /Change PIN/ });
  expect(categoryNames()).toEqual(["General", "Security", "Data", "About"]);
  const order = [...document.querySelectorAll("[data-category]")].map(
    (element) => element.getAttribute("data-category"),
  );
  expect(order).toEqual(["general", "security", "data", "about"]);
});

it.each([
  ["no encrypted seeds", () => {
    jest.mocked(StorageUtil).hasEncryptedSeeds.mockResolvedValue(false);
  }],
  ["the desktop shell", () => {
    mockShell = "desktop";
  }],
  ["the native app", () => {
    mockShell = "native";
  }],
])("leaves out the PIN, the wallet file and the empty group for %s", async (_name, arrange) => {
  arrange();
  render(<Settings />);
  await screen.findByLabelText("Language");
  await waitFor(() => {
    expect(categoryNames()).toEqual(["General", "Security", "About"]);
  });
  expect(document.querySelector('[data-category="data"]')).toBeNull();
  expect(screen.queryByRole("button", { name: /Change PIN/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Export/ })).toBeNull();
});

it("ends the page with the donation address, outside every category", async () => {
  render(<Settings />);
  await screen.findByRole("button", { name: /Change PIN/ });
  const address = screen.getByText(DONATION_ADDRESS);
  // A category that is not selected is hidden on wide screens.
  expect(address.closest("[data-category]")).toBeNull();
  const categories = [...document.querySelectorAll("[data-category]")];
  expect(categories).toHaveLength(4);
  for (const category of categories) {
    expect(
      category.compareDocumentPosition(address) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
});

it("leaves the donation address out of the desktop shell", async () => {
  mockShell = "desktop";
  render(<Settings />);
  await screen.findByLabelText("Language");
  expect(screen.queryByText(DONATION_ADDRESS)).toBeNull();
});

it("keeps an open Change PIN panel and the selected category across category changes", async () => {
  render(<Settings />);
  const toggle = await screen.findByRole("button", { name: /Change PIN/ });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  fireEvent.click(screen.getByRole("tab", { name: "Data" }));
  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  expect(
    document
      .querySelector('[aria-controls="change-pin-panel"]')
      ?.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(document.getElementById("change-pin-panel")).toBeTruthy();
  expect(sessionStorage.getItem("settingsCategory")).toBe("security");
});

it("labels each section by its heading", async () => {
  render(<Settings />);
  await screen.findByRole("button", { name: /Change PIN/ });
  for (const name of ["General", "Security", "Data", "About"]) {
    expect(screen.getByRole("region", { name })).toBeTruthy();
  }
});

// A controllable (min-width: 64rem) media query for the wide layout.
let wideMatches = false;
let wideListeners: (() => void)[] = [];
beforeEach(() => {
  wideMatches = false;
  wideListeners = [];
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({
      get matches() {
        return wideMatches;
      },
      addEventListener: (_type: string, listener: () => void) => {
        wideListeners.push(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        wideListeners = wideListeners.filter((item) => item !== listener);
      },
    }),
  });
});
const selectedCategories = () =>
  [...document.querySelectorAll("[data-category]")]
    .filter((element) => element.getAttribute("data-selected") === "true")
    .map((element) => element.getAttribute("data-category"));

it.each(["general", "about"])(
  "opens the %s category named by the navigation state",
  async (category) => {
    mockLocationState = { settingsCategory: category };
    render(<Settings />);
    await screen.findByRole("tab", { name: "Data" });
    expect(selectedCategories()).toEqual([category]);
  },
);

it("ignores an unknown category in the navigation state", async () => {
  mockLocationState = { settingsCategory: "elsewhere" };
  render(<Settings />);
  await screen.findByRole("tab", { name: "Data" });
  expect(selectedCategories()).toEqual(["general"]);
});

it.each(["preferences", "network", "connections"])(
  "opens the first group for a session that remembers the old %s category",
  async (category) => {
    sessionStorage.setItem("settingsCategory", category);
    render(<Settings />);
    await screen.findByRole("tab", { name: "Data" });
    expect(selectedCategories()).toEqual(["general"]);
  },
);

it("holds the fallback until the encrypted-seeds check resolves", async () => {
  sessionStorage.setItem("settingsCategory", "data");
  const check = deferred<boolean>();
  jest.mocked(StorageUtil).hasEncryptedSeeds.mockReturnValue(check.promise);
  render(<Settings />);
  await screen.findByRole("tab", { name: "General" });
  expect(selectedCategories()).toEqual([]);
  await act(async () => {
    check.resolve(true);
    await check.promise;
  });
  await screen.findByRole("tab", { name: "Data" });
  expect(selectedCategories()).toEqual(["data"]);
});

it("shows the version and opens the legal pages from About", async () => {
  const failure = new Error("Navigation unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  mockNavigate.mockRejectedValueOnce(failure);
  render(<Settings />);
  await screen.findByRole("tab", { name: "Data" });
  const about = within(screen.getByRole("region", { name: "About" }));
  // The value of __QRL_APP_VERSION__ in jest.config.cjs.
  expect(about.getByText("Version").parentElement?.parentElement?.textContent)
    .toBe("Version1.2.3");
  fireEvent.click(
    about.getByRole("button", { name: "Privacy, terms and legal" }),
  );
  expect(mockNavigate).toHaveBeenCalledWith("/legal");
  await waitFor(() => {
    expect(report).toHaveBeenCalledWith(
      "Failed to open the legal pages:",
      failure,
    );
  });
});

describe("Log out on a phone", () => {
  const setWidth = (value: number) => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value,
    });
  };
  const logoutRow = () => screen.queryByRole("button", { name: /^Log out/ });
  beforeEach(() => {
    setWidth(390);
  });
  afterEach(() => {
    setWidth(1024);
  });

  it("closes Data, and asks before it removes the wallet", async () => {
    render(<Settings />);
    await waitFor(() => {
      expect(logoutRow()).toBeTruthy();
    });
    const data = within(screen.getByRole("region", { name: "Data" }));
    expect(
      data.getAllByRole("button").map((button) => button.textContent),
    ).toEqual([
      "Export wallet fileYour account as an encrypted file",
      "Log outRemoves this wallet from this browser. Asks first.",
    ]);
    fireEvent.click(
      data.getByRole("button", {
        name: "Log out Removes this wallet from this browser. Asks first.",
      }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Log out of this browser?",
    });
    expect(mockHandleLogout).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Log out" }));
    expect(mockHandleLogout).toHaveBeenCalledTimes(1);
  });

  it("stands alone in Data for accounts whose keys are elsewhere", async () => {
    jest.mocked(StorageUtil).hasEncryptedSeeds.mockResolvedValue(false);
    mockLogoutRemoves.mockResolvedValue("connected");
    render(<Settings />);
    await waitFor(() => {
      expect(logoutRow()).toBeTruthy();
    });
    expect(categoryNames()).toEqual(["General", "Security", "Data", "About"]);
    expect(screen.queryByRole("button", { name: /Export/ })).toBeNull();
    // Nothing gets removed there: both places say so.
    expect(logoutRow()?.textContent).toBe(
      "Log outDisconnects your wallet from this browser. Asks first.",
    );
    expect(
      screen.getByText(
        "Minutes without use. Disconnects your wallet from this browser.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Removes this wallet/)).toBeNull();
  });

  it("is absent when there is nothing to log out of", async () => {
    jest.mocked(StorageUtil).hasEncryptedSeeds.mockResolvedValue(false);
    mockLogoutRemoves.mockResolvedValue("nothing");
    render(<Settings />);
    await waitFor(() => {
      expect(selectedCategories()).toEqual(["general"]);
    });
    expect(logoutRow()).toBeNull();
    expect(categoryNames()).toEqual(["General", "Security", "About"]);
  });

  it.each(["native", "desktop"])("is absent in the %s shell", async (shell) => {
    mockShell = shell;
    render(<Settings />);
    await waitFor(() => {
      expect(selectedCategories()).toEqual(["general"]);
    });
    expect(logoutRow()).toBeNull();
    expect(mockLogoutRemoves).not.toHaveBeenCalled();
  });

  it("leaves it to the side menu on a wider screen", async () => {
    setWidth(768);
    render(<Settings />);
    await screen.findByRole("button", { name: /Export/ });
    expect(logoutRow()).toBeNull();
  });
});

describe("lockout notice", () => {
  afterEach(() => {
    clearAttemptTracker();
  });

  it("shows the attempts-left line at the top, in addition to the row", async () => {
    recordFailedAttempt();
    recordFailedAttempt();
    render(<Settings />);
    await screen.findByRole("button", { name: /Change PIN/ });
    const notices = screen.getAllByText("3 attempts left");
    expect(notices.length).toBe(2);
    expect(
      notices.some((notice) => notice.getAttribute("role") === "status"),
    ).toBe(true);
  });

  it("shows the lockout line at the top when locked", async () => {
    for (let attempt = 0; attempt < 5; attempt++) recordFailedAttempt();
    render(<Settings />);
    await screen.findByRole("button", { name: /Change PIN/ });
    expect(
      screen
        .getAllByText("Too many failed attempts. Please wait 15 minutes.")
        .some((notice) => notice.getAttribute("role") === "status"),
    ).toBe(true);
  });

  it("shows nothing without failed attempts", async () => {
    render(<Settings />);
    await screen.findByRole("button", { name: /Change PIN/ });
    expect(screen.queryByText(/attempts? left/)).toBeNull();
  });

  it("shows nothing where the PIN is not used", async () => {
    for (let attempt = 0; attempt < 5; attempt++) recordFailedAttempt();
    mockShell = "desktop";
    render(<Settings />);
    await screen.findByLabelText("Language");
    expect(screen.queryByText(/Too many failed attempts/)).toBeNull();
  });
});

it("keeps the category list on Security while a PIN change runs", async () => {
  wideMatches = true;
  const rotation = deferred<Awaited<ReturnType<typeof rotateStoredSeedPin>>>();
  jest.mocked(rotateStoredSeedPin).mockReturnValueOnce(rotation.promise);
  render(<Settings />);
  fireEvent.click(await screen.findByRole("button", { name: /Change PIN/ }));
  fireEvent.click(screen.getByRole("tab", { name: "Security" }));
  fillPins(["123456", "654321", "654321"]);
  submitPinChange();
  await screen.findByRole("button", { name: "Changing PIN..." });
  expect(
    screen.getByRole("tab", { name: "General" }).getAttribute("aria-disabled"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "General" }));
  expect(selectedCategories()).toEqual(["security"]);
  await act(async () => {
    rotation.resolve({ rotatedSeeds: 2 });
    await rotation.promise;
  });
  await screen.findByText(
    "PIN changed successfully! Your wallet PIN has been updated.",
  );
  expect(
    screen.getByRole("tab", { name: "General" }).getAttribute("aria-disabled"),
  ).toBeNull();
  expect(selectedCategories()).toEqual(["security"]);
});

it.each([
  [
    "security",
    () => {
      fireEvent.change(screen.getByRole("spinbutton"), {
        target: { value: "20" },
      });
    },
  ],
  [
    "general",
    () => {
      fireEvent.click(screen.getByRole("switch", { name: /Show NFTs/ }));
    },
  ],
])(
  "reports a failed save in the %s group it belongs to and brings it up",
  async (group, change) => {
    wideMatches = true;
    jest.useFakeTimers();
    render(<Settings />);
    await waitFor(() => {
      expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
    });
    jest
      .mocked(StorageUtil)
      .setWalletSettings.mockRejectedValueOnce(new Error("disk full"));
    change();
    fireEvent.click(screen.getByRole("tab", { name: "About" }));
    expect(selectedCategories()).toEqual(["about"]);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    const failure = await screen.findByRole("alert");
    expect(
      failure.closest("[data-category]")?.getAttribute("data-category"),
    ).toBe(group);
    expect(selectedCategories()).toEqual([group]);
  },
);

it("says Saved beside the heading of the group that changed", async () => {
  jest.useFakeTimers();
  render(<Settings />);
  await waitFor(() => {
    expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
  });
  const savedIn = () =>
    [...document.querySelectorAll("[data-category]")]
      .filter((group) => group.querySelector("[role=status]"))
      .map((group) => group.getAttribute("data-category"));
  fireEvent.click(screen.getByRole("switch", { name: /Show NFTs/ }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(200);
  });
  expect(savedIn()).toEqual(["general"]);
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "20" } });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(800);
  });
  expect(savedIn()).toEqual(["security"]);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2500);
  });
  expect(savedIn()).toEqual([]);
});

it("preserves pending preference defaults, debounce timing and overlapping saves", async () => {
  jest.useFakeTimers();
  const defaults = deferred<typeof settings>();
  const firstWrite = deferred<undefined>();
  jest
    .mocked(StorageUtil)
    .getWalletSettings.mockReturnValueOnce(defaults.promise);
  jest
    .mocked(StorageUtil)
    .setWalletSettings.mockReturnValueOnce(firstWrite.promise);
  render(<Settings />);
  expect(
    screen
      .getByRole("switch", { name: /Show tokens on Home/ })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen
      .getByRole("switch", { name: /Show NFTs on Home/ })
      .getAttribute("aria-checked"),
  ).toBe("true");
  await act(async () => {
    defaults.resolve(settings);
    await defaults.promise;
  });
  expect(
    screen
      .getByRole("switch", { name: /Show tokens on Home/ })
      .getAttribute("aria-checked"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("switch", { name: /Show tokens on Home/ }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(199);
  });
  expect(jest.mocked(StorageUtil).setWalletSettings).not.toHaveBeenCalled();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(jest.mocked(StorageUtil).setWalletSettings).toHaveBeenNthCalledWith(
    1,
    { ...settings, showTokensCard: true },
  );
  fireEvent.click(screen.getByRole("switch", { name: /Show NFTs on Home/ }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(200);
  });
  expect(jest.mocked(StorageUtil).setWalletSettings).toHaveBeenNthCalledWith(
    2,
    { ...settings, showTokensCard: true, showNftsCard: false },
  );
  await act(async () => {
    firstWrite.resolve(undefined);
    await firstWrite.promise;
  });
});

it("flushes a pending preference save on unmount and preserves unrelated storage", async () => {
  localStorage.setItem("TEST_NET_ENCRYPTED_SEEDS", "preserved ciphertext");
  const view = render(<Settings />);
  await waitFor(() => {
    expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
  });
  fireEvent.click(screen.getByRole("switch", { name: /Show tokens on Home/ }));
  view.unmount();
  await waitFor(() => {
    expect(jest.mocked(StorageUtil).setWalletSettings).toHaveBeenCalledWith({
      ...settings,
      showTokensCard: true,
    });
  });
  expect(localStorage.getItem("TEST_NET_ENCRYPTED_SEEDS")).toBe(
    "preserved ciphertext",
  );
});

it.each(["pagehide", "visibilitychange"] as const)(
  "flushes a pending preference save exactly once on %s",
  async (event) => {
    jest.useFakeTimers();
    jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const view = render(<Settings />);
    await waitFor(() => {
      expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
    });
    fireEvent.click(screen.getByRole("switch", { name: /Show tokens on Home/ }));
    expect(StorageUtil.setWalletSettings).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent(event === "pagehide" ? window : document, new Event(event));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(StorageUtil.setWalletSettings).toHaveBeenCalledTimes(1);
    expect(StorageUtil.setWalletSettings).toHaveBeenCalledWith({
      ...settings,
      showTokensCard: true,
    });

    await act(async () => {
      fireEvent(window, new Event("pagehide"));
      fireEvent(document, new Event("visibilitychange"));
      await jest.advanceTimersByTimeAsync(800);
      view.unmount();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(StorageUtil.setWalletSettings).toHaveBeenCalledTimes(1);
  },
);

it.each(["pagehide", "visibilitychange"] as const)(
  "does not write preferences on %s without a pending change",
  async (event) => {
    jest.useFakeTimers();
    jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    render(<Settings />);
    await waitFor(() => {
      expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
    });

    await act(async () => {
      fireEvent(event === "pagehide" ? window : document, new Event(event));
      await jest.advanceTimersByTimeAsync(800);
    });
    expect(StorageUtil.setWalletSettings).not.toHaveBeenCalled();
  },
);

it("keeps a pending preference save debounced when the page becomes visible", async () => {
  jest.useFakeTimers();
  jest.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  render(<Settings />);
  await waitFor(() => {
    expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
  });
  fireEvent.click(screen.getByRole("switch", { name: /Show tokens on Home/ }));

  await act(async () => {
    fireEvent(document, new Event("visibilitychange"));
    await jest.advanceTimersByTimeAsync(199);
  });
  expect(StorageUtil.setWalletSettings).not.toHaveBeenCalled();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(StorageUtil.setWalletSettings).toHaveBeenCalledTimes(1);
  expect(StorageUtil.setWalletSettings).toHaveBeenCalledWith({
    ...settings,
    showTokensCard: true,
  });
});

it("loads a string timeout and keeps invalid display preferences subject to form validation", async () => {
  jest.useFakeTimers();
  jest.mocked(StorageUtil).getWalletSettings.mockResolvedValue({
    autoLockTimeout: "60000",
    showTokensCard: "false",
    showNftsCard: true,
  });
  render(<Settings />);
  await waitFor(() => {
    expect(screen.getByRole("spinbutton")).toHaveProperty("value", "1");
  });
  expect(
    screen
      .getByRole("switch", { name: /Show tokens on Home/ })
      .getAttribute("data-state"),
  ).toBe("checked");
  expect(
    screen
      .getByRole("switch", { name: /Show tokens on Home/ })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("switch", { name: /Show NFTs on Home/ }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(200);
  });
  expect(StorageUtil.setWalletSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("switch", { name: /Show tokens on Home/ }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(200);
  });
  expect(StorageUtil.setWalletSettings).toHaveBeenCalledWith({
    autoLockTimeout: 60000,
    showTokensCard: false,
    showNftsCard: false,
  });
});

it("reports an encrypted-seed check failure without changing preferences", async () => {
  const failure = new Error("Storage unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  jest.mocked(StorageUtil).hasEncryptedSeeds.mockRejectedValueOnce(failure);
  render(<Settings />);
  await waitFor(() => {
    expect(report).toHaveBeenCalledWith(
      "Failed to check encrypted seeds:",
      failure,
    );
  });
  expect(jest.mocked(StorageUtil).setWalletSettings).not.toHaveBeenCalled();
});

it.each(["submit", "validate"] as const)(
  "reports rejected preference %s promises without writing settings",
  async (operation) => {
    jest.useFakeTimers();
    const failure = new Error("Validation unavailable");
    const report = jest
      .spyOn(logger, "error")
      .mockImplementation(() => undefined);
    jest
      .spyOn(
        jest.requireActual<typeof import("@hookform/resolvers/zod")>(
          "@hookform/resolvers/zod",
        ),
        "zodResolver",
      )
      .mockImplementation(() => () => Promise.reject(failure));
    render(<Settings />);
    await waitFor(() => {
      expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
    });
    if (operation === "submit") {
      fireEvent.click(screen.getByRole("switch", { name: /Show tokens on Home/ }));
    } else {
      fireEvent.change(screen.getByRole("spinbutton"), {
        target: { value: "" },
      });
    }
    await act(async () => {
      await jest.advanceTimersByTimeAsync(800);
    });
    expect(report).toHaveBeenCalledWith(
      `Failed to ${operation} wallet settings:`,
      failure,
    );
    expect(
      screen.getByText("There was an error saving your settings."),
    ).toBeTruthy();
    expect(jest.mocked(StorageUtil).setWalletSettings).not.toHaveBeenCalled();
  },
);

it("starts every network selection immediately with the store receiver", async () => {
  const first = deferred<undefined>();
  const failure = new Error("Network unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  mockSelectBlockchain
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(failure);
  render(<NetworkSettings />);
  const network = screen.getByRole("combobox", { name: "Network" });
  // The main network first, and the network in use as the value.
  expect(
    [...network.querySelectorAll("option")].map((option) => option.textContent),
  ).toEqual(["Mainnet", "Testnet"]);
  expect(network).toHaveProperty("value", "TEST_NET");
  fireEvent.change(network, { target: { value: "MAIN_NET" } });
  fireEvent.change(network, { target: { value: "TEST_NET" } });
  expect(mockSelectBlockchain.mock.calls).toEqual([["MAIN_NET"], ["TEST_NET"]]);
  expect(mockSelectBlockchain.mock.contexts).toEqual([
    mockStore.qrlStore,
    mockStore.qrlStore,
  ]);
  await waitFor(() => {
    expect(report).toHaveBeenCalledWith("Failed to select network:", failure);
  });
  first.resolve(undefined);
});

it("exports the submitted account after decryption and download, preserving stored order", async () => {
  const unlock = deferred<Awaited<ReturnType<typeof decryptStoredSeedAsync>>>();
  const download = deferred<undefined>();
  jest.mocked(decryptStoredSeedAsync).mockReturnValueOnce(unlock.promise);
  jest
    .mocked(WalletEncryptionUtil)
    .downloadWallet.mockReturnValueOnce(download.promise);
  const before = JSON.stringify(storedSeeds);
  localStorage.setItem("TEST_NET_ENCRYPTED_SEEDS", before);
  const view = render(<ExportWalletFile />);
  submitExport();
  await waitFor(() => {
    expect(decryptStoredSeedAsync).toHaveBeenCalledWith(
      "TEST_NET",
      address,
      "active ciphertext",
      "123456",
    );
  });
  expect(getAddressFromMnemonicAsync).not.toHaveBeenCalled();
  mockStore.qrlStore.activeAccount.accountAddress = "changed-active-account";
  view.rerender(<ExportWalletFile />);
  await act(async () => {
    unlock.resolve({
      mnemonic: "synthetic mnemonic",
      hexSeed: "synthetic seed",
    });
    await unlock.promise;
  });
  expect(jest.mocked(WalletEncryptionUtil).downloadWallet.mock.calls).toEqual([
    [
      { address, mnemonic: "synthetic mnemonic", hexSeed: "synthetic seed" },
      "Synthetic!123",
    ],
  ]);
  expect(screen.queryByRole("status")).toBeNull();
  await act(async () => {
    download.resolve(undefined);
    await download.promise;
  });
  expect(screen.getByRole("status").textContent).toContain(
    "Encrypted wallet file downloaded",
  );
  expect(JSON.stringify(storedSeeds)).toBe(before);
  expect(localStorage.getItem("TEST_NET_ENCRYPTED_SEEDS")).toBe(before);
});

it("retains the export error and reports a rejected download", async () => {
  const failure = new Error("Download unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  jest
    .mocked(WalletEncryptionUtil)
    .downloadWallet.mockRejectedValueOnce(failure);
  render(<ExportWalletFile />);
  submitExport();
  await screen.findByText(
    "An unexpected error occurred while exporting the wallet file.",
  );
  expect(report).toHaveBeenCalledWith("Error exporting wallet file:", failure);
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps PIN-change completion behind rotation and preserves its error", async () => {
  const rotation = deferred<Awaited<ReturnType<typeof rotateStoredSeedPin>>>();
  const failure = new Error("Rotation unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  jest.mocked(rotateStoredSeedPin).mockReturnValueOnce(rotation.promise);
  render(<Settings />);
  fireEvent.click(await screen.findByRole("button", { name: /Change PIN/ }));
  fillPins(["123456", "654321", "654321"]);
  submitPinChange();
  await waitFor(() => {
    expect(rotateStoredSeedPin).toHaveBeenCalledWith({
      blockchains: ["TEST_NET", "MAIN_NET"],
      oldPin: "123456",
      newPin: "654321",
    });
  });
  expect(screen.getByRole("button", { name: "Changing PIN..." })).toBeTruthy();
  await act(async () => {
    rotation.reject(failure);
    await rotation.promise.catch(() => undefined);
  });
  expect(report).toHaveBeenCalledWith("Error changing PIN:", failure);
  expect(
    screen.getByText(
      "An unexpected error occurred while changing your PIN. Please try again.",
    ),
  ).toBeTruthy();
});

it.each([
  ["0", "Too small: expected number to be >=1"],
  ["61", "Too big: expected number to be <=60"],
  ["", "Invalid input: expected number, received NaN"],
])(
  "preserves origin/dev auto-lock validation for %s",
  async (value, expected) => {
    jest.useFakeTimers();
    render(<Settings />);
    await waitFor(() => {
      expect(screen.getByRole("spinbutton")).toHaveProperty("value", "15");
    });
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value } });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(expected).textContent).toBe(expected);
    expect(StorageUtil.setWalletSettings).not.toHaveBeenCalled();
  },
);

it.each([
  [
    "PIN rotation failed and rollback could not be fully confirmed. Keep the old PIN and re-import any inaccessible account.",
    "An unexpected error occurred while changing your PIN. Please try again.",
  ],
  [
    "Device backup failed; the old PIN remains active. Details: fixture",
    "Device backup failed; the old PIN remains active. Details: fixture",
  ],
])(
  "preserves origin/dev PIN rotation error presentation (%s)",
  async (reason, expected) => {
    jest.spyOn(logger, "error").mockImplementation(() => undefined);
    jest.mocked(rotateStoredSeedPin).mockRejectedValueOnce(new Error(reason));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: /Change PIN/ }));
    fillPins(["123456", "654321", "654321"]);
    submitPinChange();
    expect((await screen.findByText(expected)).textContent).toBe(expected);
  },
);
