/** @jest-environment jsdom */
/** What people see of a dApp that is here and of one that stayed away. */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { SessionStatus, type ListedSession } from "@/services/dappConnect/types";
import { dappConnectService } from "@/services/dappConnect/DAppConnectService";
import { applyLanguage } from "@/i18n";
import DAppConnectStore from "@/stores/dappConnectStore";
import DAppConnectionBanner from "../DAppConnectionBanner";
import DAppSessionsList from "../DAppSessionsList";

jest.mock("@/services/dappConnect/DAppConnectService", () => ({
  dappConnectService: {
    setHandlers: jest.fn(),
    getActiveSessions: jest.fn(() => []),
    reconnectAll: jest.fn(() => Promise.resolve()),
    disconnectSession: jest.fn(() => Promise.resolve(true)),
  },
  DAppConnectService: { isConnectionURI: () => false },
}));
jest.mock("@/desktop/bridge", () => ({ isDesktop: false, desktopSigner: {} }));
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => false }));
jest.mock("@/components/UI/QrlAddress", () => ({
  QrlAddress: ({ address }: { address: string }) => <span>{address}</span>,
}));
jest.mock("@/utils", () =>
  jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn"),
);
let mockStore: DAppConnectStore;
jest.mock("@/stores/store", () => ({
  useStore: () => ({ dappConnectStore: mockStore }),
}));

const service = jest.mocked(dappConnectService);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = 1_800_000_000_000;

const dapp = (
  name: string,
  ago: number,
  present = false,
): ListedSession => ({
  version: 4,
  id: name,
  dappInfo: { name, url: `https://${name}.example/`, chainId: "0x1" },
  originatorInfoReceived: true,
  accountAuthorized: true,
  connectedAccount: `Q${"a".repeat(128)}`,
  keyExchange: {
    protocolVersion: 3,
    cid: "c1",
    kAeadRaw: "",
    htx: "",
    sendDir: "w2d",
    recvDir: "d2w",
    sendSeq: 0,
    recvSeq: 0,
  },
  status: SessionStatus.CONNECTED,
  createdAt: NOW - 48 * HOUR,
  lastActivity: NOW,
  dappSeenAt: NOW - ago,
  dappPresent: present,
});

const open = (...sessions: ListedSession[]): void => {
  service.getActiveSessions.mockReturnValue(sessions);
  mockStore = new DAppConnectStore();
  render(
    <>
      <header aria-label="banner">
        <DAppConnectionBanner />
      </header>
      <DAppSessionsList />
    </>,
  );
};
const banner = (): string => screen.getByLabelText("banner").textContent;
const remembered = (): HTMLElement | null =>
  screen.queryByRole("region", { name: "Remembered dApps" });
const pass = (ms: number): void => {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
};

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW });
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: class {
      observe(): void {}
      disconnect(): void {}
    },
  });
  await applyLanguage("en");
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe("the dApps page and the banner", () => {
  it("show a dApp that is here as connected, and no remembered ones", () => {
    open(dapp("swap", 5 * HOUR, true));

    expect(banner()).toContain("swapConnected");
    expect(screen.getAllByText("Connected")).toHaveLength(2);
    expect(remembered()).toBeNull();
    expect(screen.queryByText("No dApps connected")).toBeNull();
  });

  it("keep a dApp that stayed away out of the banner, and list it with when it was last here", () => {
    open(dapp("swap", 3 * HOUR + 40 * MINUTE));

    expect(banner()).toBe("");
    const group = remembered();
    if (!group) throw new Error("Expected the remembered dApps");
    expect(group.textContent).toContain("Last here: 3 hours ago");
    expect(group.textContent).toContain(
      "A dApp that stays away for 24 hours is forgotten.",
    );
    // Nothing on the page claims a connection, and it is no empty page either.
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByText("No dApps connected")).toBeNull();

    fireEvent.click(within(group).getByRole("button", { name: "Forget" }));
    expect(service.disconnectSession.mock.calls).toEqual([["swap"]]);
  });

  it("keep both apart when one is here and one is away", () => {
    open(dapp("away", 2 * HOUR), dapp("here", 0, true));

    expect(banner()).toContain("here");
    expect(banner()).not.toContain("away");
    expect(remembered()?.textContent).toContain("away");
    expect(remembered()?.textContent).not.toContain("here.example");
    expect(screen.getAllByRole("button", { name: "Disconnect" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Forget" })).toHaveLength(1);
  });

  it("move a dApp that left to the remembered ones after 90 s, and let its time run on", () => {
    open(dapp("swap", 0));
    expect(banner()).toContain("swap");

    pass(90_000 - 1);
    expect(banner()).toContain("swap");
    pass(1);
    expect(banner()).toBe("");
    expect(remembered()?.textContent).toContain("Last here: 1 minute ago");

    pass(2 * HOUR);
    expect(remembered()?.textContent).toContain("Last here: 2 hours ago");
  });

  it("say so when there is no dApp at all", () => {
    open();

    expect(banner()).toBe("");
    expect(screen.getByText("No dApps connected")).not.toBeNull();
  });

  it("speak the reader's language", async () => {
    await applyLanguage("de");
    open(dapp("swap", 3 * HOUR));

    const group = screen.getByRole("region", { name: "Gemerkte dApps" });
    expect(group.textContent).toContain("Zuletzt hier: vor 3 Stunden");
    expect(within(group).getByRole("button", { name: "Vergessen" })).not.toBeNull();
  });
});
