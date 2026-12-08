/** @jest-environment jsdom */

import { applyLanguage } from "@/i18n";
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { connectWithProvider, discoverQrlProviders } from "@/utils/extension";
import type { EIP6963ProviderDetail } from "@/utils/extension";
import { startMobilePairing } from "@/utils/mobileConnect/mobileConnection";
import ConnectionBadge from "../ConnectionBadge/ConnectionBadge";
import AccountCreateImport from "../AccountCreateImport/AccountCreateImport";
import { NetworkSettings } from "../../Settings/NetworkSettings/NetworkSettings";
import { logger } from "@/utils/log";

const logError = jest.spyOn(logger, "error");

let mockV3Profile = false;
let mockNativeApp = false;
const mockNavigate = jest.fn();
let mockLocationState: unknown = null;
jest.mock("@/utils/log", () => ({
  logger: { error: jest.fn(), log: jest.fn() },
}));
const mockUnsupportedMessage =
  "Extension and mobile signers are unavailable for private v3.";
const mockDefaultNetworks = [
  {
    id: "TEST_NET",
    name: "QRL Testnet",
    url: "https://wallet.example/testnet",
    explorer: "https://explorer.example",
  },
  {
    id: "MAIN_NET",
    name: "QRL Mainnet",
    url: "https://wallet.example/mainnet",
    explorer: "https://explorer.example",
  },
];
// The configured identity stays; people read the catalogue name.
const V3_DISPLAY_NAME = "Testnet v3";
const mockV3Network = {
  id: "TEST_NET_V3",
  name: "QRL Testnet v3 (Private)",
  url: "https://wallet.example/v3",
  explorer: "https://explorer.example/v3",
};
const mockStore = {
  qrlStore: {
    activeAccount: { accountAddress: "" },
    activeAccountSource: "local",
    setActiveAccount: jest.fn(),
    setExtensionProvider: jest.fn(),
    selectBlockchain: jest.fn(),
    qrlConnection: {
      blockchain: "TEST_NET",
      qrlNetworkName: "QRL Testnet",
      isLoading: false,
      isConnected: true,
    },
  },
};

jest.mock("@/config", () => ({
  get IS_V3_PROFILE() {
    return mockV3Profile;
  },
  get AVAILABLE_NETWORKS() {
    return mockV3Profile ? [mockV3Network] : mockDefaultNetworks;
  },
}));
jest.mock("@/config/runtimeProfile", () => ({
  get IS_V3_PROFILE() {
    return mockV3Profile;
  },
  get V3_UNSUPPORTED_SIGNER_MESSAGE() {
    return mockUnsupportedMessage;
  },
}));
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
jest.mock("@/utils", () => ({
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));
jest.mock("@/utils/extension", () => ({
  connectWithProvider: jest.fn(),
  discoverQrlProviders: jest.fn(),
}));
jest.mock("@/utils/mobileConnect/mobileConnection", () => ({
  cancelMobilePairing: jest.fn(),
  startMobilePairing: jest.fn(),
}));
jest.mock("../AccountCreateImport/MobilePairingDialog", () => () => null);
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => mockNativeApp }));
jest.mock("@/desktop/bridge", () => ({ isDesktop: false }));
jest.mock("@/router/router", () => ({
  ROUTES: {
    HOME: "/",
    CREATE_ACCOUNT: "/create-account",
    IMPORT_ACCOUNT: "/import-account",
    SETTINGS: "/settings",
  },
}));
jest.mock("react-router", () => ({
  Link: ({
    children,
    to,
    className,
    state,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    className?: string;
    state?: unknown;
  } & Record<string, unknown>) => (
    <a
      href={to}
      className={className}
      data-link-state={state === undefined ? undefined : JSON.stringify(state)}
      {...rest}
    >
      {children}
    </a>
  ),
  useLocation: () => ({ state: mockLocationState }),
  useNavigate: () => mockNavigate,
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockV3Profile = false;
  mockNativeApp = false;
  mockLocationState = null;
  Object.assign(mockStore.qrlStore.qrlConnection, {
    blockchain: "TEST_NET",
    qrlNetworkName: "QRL Testnet",
    isLoading: false,
    isConnected: true,
  });
});
afterEach(cleanup);

it.each([
  null,
  {},
  { hasAccountCreationPreference: false },
  { hasAccountCreationPreference: "true" },
  { hasAccountCreationPreference: 1 },
  [true],
])(
  "keeps the default setup order for invalid or absent router preferences: %p",
  (state: unknown) => {
    mockLocationState = state;
    const view = render(<AccountCreateImport />);
    expect(view.container.firstElementChild?.className).toContain("flex-col");
    expect(view.container.firstElementChild?.className).not.toContain(
      "flex-col-reverse",
    );
  },
);

it("accepts an explicit boolean setup preference", () => {
  mockLocationState = { hasAccountCreationPreference: true };
  const view = render(<AccountCreateImport />);
  expect(view.container.firstElementChild?.className).toContain(
    "flex-col-reverse",
  );
});

it("reports extension discovery rejection", async () => {
  const error = new Error("Discovery unavailable");
  jest.mocked(discoverQrlProviders).mockRejectedValueOnce(error);
  render(<AccountCreateImport />);
  fireEvent.click(
    screen.getByRole("button", { name: "Connect Browser Extension" }),
  );
  await waitFor(() => {
    expect(logError).toHaveBeenCalledWith(
      "Failed to connect browser extension:",
      error,
    );
  });
  expect(connectWithProvider).not.toHaveBeenCalled();
});

function provider(name: string): EIP6963ProviderDetail {
  return {
    info: {
      uuid: name,
      name,
      icon: "data:image/svg+xml,%3Csvg%2F%3E",
      rdns: `example.${name}`,
    },
    provider: { request: () => Promise.resolve([]) },
  };
}

it("preserves extension adoption callbacks and contains home-navigation failure", async () => {
  const detail = provider("fixture");
  const address = `Q${"12".repeat(64)}`;
  const error = new Error("Navigation failed");
  jest.mocked(discoverQrlProviders).mockResolvedValueOnce([detail]);
  mockNavigate.mockRejectedValueOnce(error);
  jest
    .mocked(connectWithProvider)
    .mockImplementationOnce(async (selected, activate, setProvider) => {
      setProvider(selected.provider);
      await activate(address, "extension");
      return [address];
    });
  render(<AccountCreateImport />);
  fireEvent.click(
    screen.getByRole("button", { name: "Connect Browser Extension" }),
  );
  await waitFor(() => {
    expect(logError).toHaveBeenCalledWith("Failed to open home:", error);
  });
  expect(mockStore.qrlStore.setExtensionProvider).toHaveBeenCalledWith(
    detail.provider,
  );
  expect(mockStore.qrlStore.setActiveAccount).toHaveBeenCalledWith(
    address,
    "extension",
  );
  expect(mockStore.qrlStore.setActiveAccount.mock.contexts[0]).toBe(
    mockStore.qrlStore,
  );
  expect(mockStore.qrlStore.setExtensionProvider.mock.contexts[0]).toBe(
    mockStore.qrlStore,
  );
  expect(mockNavigate).toHaveBeenCalledWith("/");
});

it("reports a selected extension connection failure", async () => {
  const error = new Error("Connection failed");
  jest
    .mocked(discoverQrlProviders)
    .mockResolvedValueOnce([provider("first"), provider("second")]);
  jest.mocked(connectWithProvider).mockRejectedValueOnce(error);
  render(<AccountCreateImport />);
  fireEvent.click(
    screen.getByRole("button", { name: "Connect Browser Extension" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "first example.first" }),
  );
  await waitFor(() => {
    expect(logError).toHaveBeenCalledWith(
      "Failed to connect browser extension:",
      error,
    );
  });
  expect(mockNavigate).not.toHaveBeenCalled();
});

function selectV3Profile() {
  mockV3Profile = true;
  mockStore.qrlStore.qrlConnection.blockchain = mockV3Network.id;
  mockStore.qrlStore.qrlConnection.qrlNetworkName = mockV3Network.name;
}

// ConnectionBadge is now a plain, muted status label (no dropdown, no dot).
// v3 has exactly one configured network, so it renders as plain text; the
// default profile has two, so the label links through to Settings instead
// (network switching itself lives entirely in NetworkSettings).

it("renders the v3 network name as plain text with no link, no menu", () => {
  selectV3Profile();
  render(<ConnectionBadge />);
  expect(screen.getByText("TESTNET")).toBeTruthy();
  expect(screen.getByLabelText(`Network: ${V3_DISPLAY_NAME}`)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("menuitem")).toBeNull();
});

it("links the default-profile label to Settings, since a second network is configured", () => {
  render(<ConnectionBadge />);
  expect(screen.getByText("TESTNET")).toBeTruthy();
  const link = screen.getByRole("link", {
    name: "Network: QRL Testnet. Change network in Settings.",
  });
  expect(link.getAttribute("href")).toBe("/settings");
  // Settings opens on its Network category.
  expect(link.getAttribute("data-link-state")).toBe(
    JSON.stringify({ settingsCategory: "network" }),
  );
});

it("shows MAINNET for the mainnet blockchain", () => {
  Object.assign(mockStore.qrlStore.qrlConnection, {
    blockchain: "MAIN_NET",
    qrlNetworkName: "QRL Mainnet",
  });
  render(<ConnectionBadge />);
  expect(screen.getByText("MAINNET")).toBeTruthy();
});

it("appends a plain OFFLINE suffix when disconnected, no dot", () => {
  mockStore.qrlStore.qrlConnection.isConnected = false;
  render(<ConnectionBadge />);
  expect(screen.getByText("TESTNET · OFFLINE")).toBeTruthy();
});

it("appends a plain CONNECTING suffix while loading", () => {
  mockStore.qrlStore.qrlConnection.isLoading = true;
  render(<ConnectionBadge />);
  expect(screen.getByText("TESTNET · CONNECTING")).toBeTruthy();
});

it("renders only the v3 display name in network settings", () => {
  selectV3Profile();
  render(<NetworkSettings />);
  const option = screen.getByRole("button", { name: V3_DISPLAY_NAME });
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(option);
  expect(mockStore.qrlStore.selectBlockchain).toHaveBeenCalledWith(
    "TEST_NET_V3",
  );
});

it("preserves default settings labels, ordering, and network selection", () => {
  render(<NetworkSettings />);
  expect(
    screen.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Mainnet", "Testnet"]);
  fireEvent.click(screen.getByRole("button", { name: "Mainnet" }));
  fireEvent.click(screen.getByRole("button", { name: "Testnet" }));
  expect(mockStore.qrlStore.selectBlockchain.mock.calls).toEqual([
    ["MAIN_NET"],
    ["TEST_NET"],
  ]);
});

it("keeps network settings disabled while the connection is loading", () => {
  selectV3Profile();
  mockStore.qrlStore.qrlConnection.isLoading = true;
  render(<NetworkSettings />);
  const option = screen.getByRole("button", { name: V3_DISPLAY_NAME });
  expect(option).toHaveProperty("disabled", true);
  fireEvent.click(option);
  expect(mockStore.qrlStore.selectBlockchain).not.toHaveBeenCalled();
});

it("enables v3 create/import, extension and mobile pairing", async () => {
  jest.mocked(startMobilePairing).mockResolvedValue({
    redirected: true,
    uri: "qrlconnect://test",
    installHint: null,
  });
  selectV3Profile();
  render(<AccountCreateImport />);
  for (const name of ["Create a new account", "Import an existing account"]) {
    expect(screen.getByRole("button", { name })).toHaveProperty(
      "disabled",
      false,
    );
  }
  expect(
    screen
      .getByRole("link", { name: "Create a new account" })
      .getAttribute("href"),
  ).toBe("/create-account");
  expect(
    screen
      .getByRole("link", { name: "Import an existing account" })
      .getAttribute("href"),
  ).toBe("/import-account");
  expect(
    screen.getByRole("button", { name: "Connect Browser Extension" }),
  ).toHaveProperty("disabled", false);
  const mobile = screen.getByRole("button", { name: "Connect Mobile App" });
  expect(mobile).toHaveProperty("disabled", false);
  expect(screen.queryByText(mockUnsupportedMessage)).toBeNull();
  expect(discoverQrlProviders).not.toHaveBeenCalled();
  expect(connectWithProvider).not.toHaveBeenCalled();
  fireEvent.click(mobile);
  await waitFor(() => {
    expect(startMobilePairing).toHaveBeenCalledWith(mockStore.qrlStore, false);
  });
});

it("preserves enabled default-profile extension and mobile connection actions", async () => {
  jest.mocked(discoverQrlProviders).mockResolvedValue([]);
  jest.mocked(startMobilePairing).mockResolvedValue({
    redirected: true,
    uri: "qrlconnect://test",
    installHint: null,
  });
  const alert = jest.spyOn(window, "alert").mockImplementation(() => undefined);
  const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    render(<AccountCreateImport />);
    const extension = screen.getByRole("button", {
      name: "Connect Browser Extension",
    });
    const mobile = screen.getByRole("button", { name: "Connect Mobile App" });
    expect(extension).toHaveProperty("disabled", false);
    expect(mobile).toHaveProperty("disabled", false);
    expect(screen.queryByText(mockUnsupportedMessage)).toBeNull();
    fireEvent.click(extension);
    await waitFor(() => {
      expect(discoverQrlProviders).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(alert).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(mobile);
    await waitFor(() => {
      expect(startMobilePairing).toHaveBeenCalledWith(
        mockStore.qrlStore,
        false,
      );
    });
  } finally {
    alert.mockRestore();
    log.mockRestore();
  }
});

it("preserves native-app hiding of external signer controls", () => {
  mockNativeApp = true;
  render(<AccountCreateImport />);
  expect(
    screen.queryByRole("button", { name: "Connect Browser Extension" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Connect Mobile App" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Create a new account" }),
  ).toHaveProperty("disabled", false);
});

it.each([new Error("Relay unavailable <detail>"), "offline"])(
  "preserves origin/dev mobile pairing failure %s",
  async (reason) => {
    jest.mocked(startMobilePairing).mockRejectedValueOnce(reason);
    render(<AccountCreateImport />);
    fireEvent.click(screen.getByRole("button", { name: "Connect Mobile App" }));
    const expected = `Could not start mobile pairing: ${reason instanceof Error ? reason.message : reason}`;
    expect((await screen.findByText(expected)).textContent).toBe(expected);
  },
);

it.each([
  ["de", "Hauptnetz", "Testnetz"],
  ["es", "Red principal", "Red de prueba"],
  ["ru", "Основная сеть", "Тестовая сеть"],
  ["zh-CN", "主网", "测试网"],
] as const)(
  "uses a consistent network pair in %s",
  async (language, mainnet, testnet) => {
    try {
      await applyLanguage(language);
      const view = render(
        <>
          <NetworkSettings />
          <ConnectionBadge />
        </>,
      );
      expect(screen.getByRole("button", { name: mainnet })).toBeTruthy();
      expect(screen.getByRole("button", { name: testnet })).toBeTruthy();
      expect(screen.getByRole("link").textContent).toBe(testnet.toUpperCase());
      mockStore.qrlStore.qrlConnection.blockchain = "MAIN_NET";
      view.rerender(
        <>
          <NetworkSettings />
          <ConnectionBadge />
        </>,
      );
      expect(screen.getByRole("link").textContent).toBe(mainnet.toUpperCase());
    } finally {
      cleanup();
      await applyLanguage("en");
    }
  },
);
