/**
 * Unit tests for DAppConnectStore: the desktop consent staging flow
 * (requestDesktopConnect / confirmDesktopConnect), the approval queue, and
 * the approve/reject passthrough to the service (including the EIP-1193
 * error-code plumbing the desktop chain-pinning path relies on).
 *
 * The DAppConnectService singleton is mocked at the module seam: its real
 * module transitively imports the whole wallet store graph (qrlStore,
 * import.meta.env config), which jest's node runtime cannot load, and these
 * tests cover the store's contract with the service.
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type {
  ListedSession,
  PendingDAppRequest,
} from "@/services/dappConnect/types";
import { SessionStatus } from "@/services/dappConnect/types";

jest.mock("@/services/dappConnect/DAppConnectService", () => {
  const dappConnectService = {
    setHandlers: jest.fn(),
    getActiveSessions: jest.fn(() => []),
    reconnectAll: jest.fn(() => Promise.resolve(undefined)),
    handleConnectionURI: jest.fn(() => Promise.resolve({ success: true })),
    approveRequest: jest.fn(),
    rejectRequest: jest.fn(),
    disconnectSession: jest.fn(() => Promise.resolve(undefined)),
    disconnectAll: jest.fn(() => Promise.resolve(undefined)),
  };
  const DAppConnectService = {
    // Mirrors the real static (a one-line scheme regex); re-declared here so
    // the mock factory does not have to load the real module graph.
    isConnectionURI(uri: string): boolean {
      return /^qrlconnect:/i.test(uri);
    },
  };
  return { dappConnectService, DAppConnectService };
});

jest.mock("@/desktop/bridge", () => ({
  isDesktop: false,
  desktopSigner: {
    dappRequestAttention: jest.fn(() => Promise.resolve(undefined)),
  },
}));

jest.mock("@/utils/nativeApp", () => ({
  sendDAppPairings: jest.fn(() => true),
}));

import DAppConnectStore from "@/stores/dappConnectStore";
import { dappConnectService } from "@/services/dappConnect/DAppConnectService";
import { type NativeDAppPairing, sendDAppPairings } from "@/utils/nativeApp";

const mockService = jest.mocked(dappConnectService);

const URI_A = "qrlconnect://?q=blobA";
const URI_B = "qrlconnect://?q=blobB";

function makeSession(overrides: Partial<ListedSession> = {}): ListedSession {
  return {
    version: 4,
    id: "c1",
    dappInfo: { name: "Test dApp", url: "https://a.example/", chainId: "0x1" },
    originatorInfoReceived: true,
    accountAuthorized: true,
    connectedAccount: `Q${"0".repeat(128)}`,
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
    createdAt: 0,
    lastActivity: 0,
    dappSeenAt: 0,
    dappPresent: true,
    ...overrides,
  };
}

function makeRequest(
  overrides: Partial<PendingDAppRequest> = {},
): PendingDAppRequest {
  return {
    id: 1,
    sessionId: "session-1",
    method: "qrl_signMessage",
    params: [],
    dappInfo: { name: "Test dApp", url: "https://a.example", chainId: "0x1" },
    timestamp: 0,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockService.getActiveSessions.mockReturnValue([]);
  mockService.handleConnectionURI.mockResolvedValue({ success: true });
});

describe("constructor wiring", () => {
  it("registers service handlers and runs migration/reconnect maintenance when none stored", () => {
    new DAppConnectStore();
    expect(mockService.setHandlers.mock.calls).toHaveLength(1);
    expect(mockService.reconnectAll.mock.calls).toHaveLength(1);
  });

  it("auto-reconnects when stored sessions exist", () => {
    mockService.getActiveSessions.mockReturnValue([makeSession()]);
    const store = new DAppConnectStore();
    expect(store.sessionCount).toBe(1);
    expect(mockService.reconnectAll.mock.calls).toHaveLength(1);
  });
});

describe("dApps that are here and dApps that are away", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("counts only the dApps that are here, and lists the others by when they were last there", () => {
    mockService.getActiveSessions.mockReturnValue([
      makeSession({ id: "away-longest", dappSeenAt: 1_000, dappPresent: false }),
      makeSession({ id: "here" }),
      makeSession({
        id: "away-since-today",
        dappSeenAt: 9_000,
        dappPresent: false,
      }),
    ]);
    const store = new DAppConnectStore();

    expect(store.sessionCount).toBe(1);
    expect(store.presentSessions.map((s) => s.id)).toEqual(["here"]);
    expect(store.rememberedSessions.map((s) => s.id)).toEqual([
      "away-since-today",
      "away-longest",
    ]);
    expect(store.activeSessions).toHaveLength(3);
  });

  it("moves a dApp that left to the others 90 s after it was last there, without any event", () => {
    jest.useFakeTimers();
    mockService.getActiveSessions.mockReturnValue([
      makeSession({ dappSeenAt: Date.now() - 30_000, dappPresent: false }),
      makeSession({ id: "older", dappSeenAt: 0, dappPresent: false }),
    ]);
    const store = new DAppConnectStore();

    jest.advanceTimersByTime(59_999);
    expect(store.sessionCount).toBe(1);
    jest.advanceTimersByTime(1);
    expect(store.sessionCount).toBe(0);
    expect(store.rememberedSessions).toHaveLength(2);
    // Nothing is left to wait for.
    expect(jest.getTimerCount()).toBe(0);
  });

  it("waits for nothing while a dApp is there, and never longer than 90 s", () => {
    jest.useFakeTimers();
    mockService.getActiveSessions.mockReturnValue([
      makeSession({ dappSeenAt: Date.now() }),
    ]);
    new DAppConnectStore();
    expect(jest.getTimerCount()).toBe(0);

    // The clock of the device was set back a year.
    const reads = mockService.getActiveSessions.mockReturnValue([
      makeSession({
        dappSeenAt: Date.now() + 365 * 24 * 3_600_000,
        dappPresent: false,
      }),
    ]).mock.calls;
    new DAppConnectStore();
    const before = reads.length;
    jest.advanceTimersByTime(89_999);
    expect(reads).toHaveLength(before);
    jest.advanceTimersByTime(1);
    expect(reads).toHaveLength(before + 1);
  });
});

describe("the phone app's own list of dApps", () => {
  /** What the app was told since the last look. */
  const told = (): NativeDAppPairing[][] => {
    const lists = jest.mocked(sendDAppPairings).mock.calls.map(([list]) => list);
    jest.mocked(sendDAppPairings).mockClear();
    return lists;
  };
  const here = makeSession({ id: "here" });
  const left = (id: string, dappSeenAt: number): ListedSession =>
    makeSession({ id, dappSeenAt, dappPresent: false });
  const changed = (): void => {
    mockService.setHandlers.mock.calls[0]?.[0].onSessionsChanged();
  };

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("hears nothing before the app is unlocked, and then everything at every unlock", () => {
    const now = Date.now();
    mockService.getActiveSessions.mockReturnValue([
      here,
      left("just left", now - 30_000),
      left("away", now - 200_000),
    ]);
    const store = new DAppConnectStore();
    changed();
    expect(told()).toEqual([]);

    store.onNativeUnlocked();
    store.onNativeUnlocked();

    const list = [
      { channelId: "here", awaySince: null },
      { channelId: "just left", awaySince: now - 30_000 },
      { channelId: "away", awaySince: now - 200_000 },
    ];
    expect(told()).toEqual([list, list]);
  });

  it("hears about a dApp that leaves, comes back or is gone, and of nothing else", () => {
    const store = new DAppConnectStore();
    store.onNativeUnlocked();
    expect(told()).toEqual([[]]);

    mockService.getActiveSessions.mockReturnValue([here]);
    changed();
    // The time of a dApp that is here moves every minute.
    mockService.getActiveSessions.mockReturnValue([
      { ...here, dappSeenAt: Date.now() },
    ]);
    changed();
    expect(told()).toEqual([[{ channelId: "here", awaySince: null }]]);

    const leftAt = Date.now();
    mockService.getActiveSessions.mockReturnValue([left("here", leftAt)]);
    changed();
    expect(told()).toEqual([[{ channelId: "here", awaySince: leftAt }]]);
    jest.advanceTimersByTime(90_000);
    expect(told()).toEqual([]);

    mockService.getActiveSessions.mockReturnValue([here]);
    changed();
    mockService.getActiveSessions.mockReturnValue([]);
    changed();
    expect(told()).toEqual([[{ channelId: "here", awaySince: null }], []]);
  });
});

describe("disconnectAll", () => {
  it("ends every pairing: here, remembered, or not stored yet", () => {
    mockService.getActiveSessions.mockReturnValue([
      makeSession({ id: "here" }),
      makeSession({ id: "remembered", dappPresent: false }),
    ]);
    const store = new DAppConnectStore();

    store.disconnectAll();

    expect(mockService.disconnectSession.mock.calls).toEqual([
      ["here"],
      ["remembered"],
    ]);
    // Those that still wait for their account are on no list.
    expect(mockService.disconnectAll.mock.calls).toHaveLength(1);
  });
});

describe("requestDesktopConnect", () => {
  it("stages a valid URI with its source", () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "paste");
    expect(store.desktopConnectUri).toBe(URI_A);
    expect(store.desktopConnectSource).toBe("paste");
  });

  it("defaults the source to deeplink", () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A);
    expect(store.desktopConnectSource).toBe("deeplink");
  });

  it("drops a non-qrlconnect URI with a warning and stages nothing", () => {
    const warn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    try {
      const store = new DAppConnectStore();
      store.requestDesktopConnect("https://evil.example/?q=x", "deeplink");
      expect(store.desktopConnectUri).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "[DAppConnect] ignoring non-qrlconnect desktop connect URI",
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("latest request wins while consent is pending", () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "deeplink");
    store.requestDesktopConnect(URI_B, "paste");
    expect(store.desktopConnectUri).toBe(URI_B);
    expect(store.desktopConnectSource).toBe("paste");
  });

  it("stages a web fragment-link URI with the link source", () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "link");
    expect(store.desktopConnectUri).toBe(URI_A);
    expect(store.desktopConnectSource).toBe("link");
  });

  it("latest request wins across web sources too (link then paste)", () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "link");
    store.requestDesktopConnect(URI_B, "paste");
    expect(store.desktopConnectUri).toBe(URI_B);
    expect(store.desktopConnectSource).toBe("paste");
  });
});

describe("clearDesktopConnect", () => {
  it("dismisses the staged URI", () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A);
    store.clearDesktopConnect();
    expect(store.desktopConnectUri).toBeNull();
  });
});

describe("confirmDesktopConnect", () => {
  it("fails without touching the service when nothing is staged", async () => {
    const store = new DAppConnectStore();
    const result = await store.confirmDesktopConnect();
    expect(result).toEqual({ success: false, error: "No pending connection" });
    expect(mockService.handleConnectionURI.mock.calls).toHaveLength(0);
  });

  it("maps a deeplink source to the deeplink origin and clears on success", async () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "deeplink");
    const result = await store.confirmDesktopConnect();
    expect(result.success).toBe(true);
    expect(mockService.handleConnectionURI.mock.calls).toContainEqual([
      URI_A,
      "deeplink",
    ]);
    expect(store.desktopConnectUri).toBeNull();
  });

  it("maps a paste source to the qr origin (dApp may be on another device)", async () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "paste");
    await store.confirmDesktopConnect();
    expect(mockService.handleConnectionURI.mock.calls).toContainEqual([
      URI_A,
      "qr",
    ]);
  });

  it("maps a web link source to the qr origin (dApp may be in another tab)", async () => {
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "link");
    await store.confirmDesktopConnect();
    expect(mockService.handleConnectionURI.mock.calls).toContainEqual([
      URI_A,
      "qr",
    ]);
  });

  it("keeps the staged URI when the connect fails (modal shows the error)", async () => {
    mockService.handleConnectionURI.mockResolvedValue({
      success: false,
      error: "relay down",
    });
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "paste");
    const result = await store.confirmDesktopConnect();
    expect(result).toEqual({ success: false, error: "relay down" });
    expect(store.desktopConnectUri).toBe(URI_A);
  });

  it.each([URI_A, URI_B])("preserves a newer consent staged during the awaited handshake (%s)", async (nextUri) => {
    // Regression guard: URI B arrives (protocol handler) while URI A's
    // handshake is in flight. A's success must not clear B, or B's consent
    // modal would never appear and the request would vanish silently.
    const store = new DAppConnectStore();
    store.requestDesktopConnect(URI_A, "deeplink");
    mockService.handleConnectionURI.mockImplementation(() => {
      store.requestDesktopConnect(nextUri, "deeplink");
      return Promise.resolve({ success: true });
    });
    const result = await store.confirmDesktopConnect();
    expect(result.success).toBe(true);
    expect(store.desktopConnectUri).toBe(nextUri);
  });
});

describe("approval queue passthrough", () => {
  it("approveCurrentRequest forwards the result and advances the queue", () => {
    const store = new DAppConnectStore();
    const first = makeRequest({ id: 1 });
    const second = makeRequest({ id: 2 });
    store.pendingRequests = [first, second];
    store.currentApproval = first;
    store.approvalModalOpen = true;

    store.approveCurrentRequest("0xresult");

    expect(mockService.approveRequest.mock.calls).toContainEqual([
      "session-1",
      1,
      "0xresult",
    ]);
    // mobx wraps queued requests in observable proxies; compare identity.
    expect(store.currentApproval).toMatchObject({ id: second.id });
    expect(store.approvalModalOpen).toBe(true);
  });

  it("rejectCurrentRequest forwards message AND error code (desktop 4902 chain pinning)", () => {
    const store = new DAppConnectStore();
    const req = makeRequest({ method: "wallet_switchQrlChain" });
    store.pendingRequests = [req];
    store.currentApproval = req;

    store.rejectCurrentRequest(
      "The desktop wallet is pinned to its configured chain",
      4902,
    );

    expect(mockService.rejectRequest.mock.calls).toContainEqual([
      "session-1",
      1,
      "The desktop wallet is pinned to its configured chain",
      4902,
    ]);
    expect(store.currentApproval).toBeNull();
    expect(store.approvalModalOpen).toBe(false);
  });

  it("declineCurrentRequest answers with 4001 and the user-rejected message", () => {
    const store = new DAppConnectStore();
    const req = makeRequest();
    store.pendingRequests = [req];
    store.currentApproval = req;

    store.declineCurrentRequest();

    expect(mockService.rejectRequest.mock.calls).toContainEqual([
      "session-1",
      1,
      "User rejected the request",
      4001,
    ]);
  });

  it("sendApprovalResultById keeps the modal open (progress UI)", () => {
    const store = new DAppConnectStore();
    const req = makeRequest();
    store.pendingRequests = [req];
    store.currentApproval = req;
    store.approvalModalOpen = true;

    store.sendApprovalResultById(req.sessionId, req.id, "0xhash");

    expect(mockService.approveRequest.mock.calls).toContainEqual([
      "session-1",
      1,
      "0xhash",
    ]);
    expect(store.currentApproval).toMatchObject({ id: req.id });
    expect(store.approvalModalOpen).toBe(true);
  });

  it("ignores late progress from an approval that is no longer current", () => {
    const store = new DAppConnectStore();
    const reqA = makeRequest({ id: 1, sessionId: "session-1" });
    const reqB = makeRequest({ id: 2, sessionId: "session-2" });
    store.pendingRequests = [reqB];
    store.currentApproval = reqB;
    store.approvalModalOpen = true;

    expect(
      store.setTxProgressForApproval(
        reqA.sessionId,
        reqA.id,
        "confirmed",
        "0xlate",
      ),
    ).toBe(false);
    expect(store.txProgress).toBe("idle");
    expect(store.txHash).toBeNull();
    expect(store.currentApproval).toMatchObject({ id: reqB.id });
  });

  it("approveRequestById answers the captured request after queue promotion", () => {
    // The wrong-request race: request A is approved, its async signing is in
    // flight, A's session disconnects and request B becomes current. The
    // resolution must answer A (already gone) and leave B untouched.
    const store = new DAppConnectStore();
    const reqA = makeRequest();
    const reqB = { ...makeRequest(), id: 2, sessionId: "session-2" };
    store.pendingRequests = [reqA, reqB];
    store.currentApproval = reqA;
    store.approvalModalOpen = true;

    // Captured before the await (what the modal does).
    const { sessionId, id } = reqA;

    // Session A dies mid-flight; B is promoted.
    store.pendingRequests = [reqB];
    store.currentApproval = reqB;

    store.approveRequestById(sessionId, id, "0xsig");

    expect(mockService.approveRequest.mock.calls).toContainEqual([
      "session-1",
      1,
      "0xsig",
    ]);
    expect(store.currentApproval).toMatchObject({ id: reqB.id });
    expect(store.approvalModalOpen).toBe(true);
    expect(store.pendingRequests).toEqual([reqB]);
  });

  it("is a no-op with no current approval", () => {
    const store = new DAppConnectStore();
    store.approveCurrentRequest("x");
    store.rejectCurrentRequest("y", 4001);
    expect(mockService.approveRequest.mock.calls).toHaveLength(0);
    expect(mockService.rejectRequest.mock.calls).toHaveLength(0);
  });
});

describe("service handler callbacks", () => {
  function capturedHandlers() {
    const call = mockService.setHandlers.mock.calls[0];
    if (!call) throw new Error("setHandlers not called");
    const handlers = call[0];
    const { hasPendingApprovalsForChannel } = handlers;
    if (!hasPendingApprovalsForChannel) {
      throw new Error("Pending-approval handler not registered");
    }
    return { ...handlers, hasPendingApprovalsForChannel };
  }

  it("onPendingRequest queues and auto-shows the first request only", () => {
    const store = new DAppConnectStore();
    const handlers = capturedHandlers();
    const first = makeRequest({ id: 1 });
    const second = makeRequest({ id: 2 });

    handlers.onPendingRequest(first);
    handlers.onPendingRequest(second);

    expect(store.pendingRequests).toHaveLength(2);
    expect(store.currentApproval).toMatchObject({ id: first.id });
    expect(store.approvalModalOpen).toBe(true);
  });

  it("onSessionDisconnected clears that session and promotes the next request", () => {
    const store = new DAppConnectStore();
    const handlers = capturedHandlers();
    const mine = makeRequest({ id: 1, sessionId: "session-1" });
    const other = makeRequest({ id: 2, sessionId: "session-2" });
    handlers.onPendingRequest(mine);
    handlers.onPendingRequest(other);
    store.setTxProgress("confirming", "0xmine");

    handlers.onSessionDisconnected("session-1");

    expect(store.pendingRequests.map((r) => r.id)).toEqual([other.id]);
    expect(store.currentApproval).toMatchObject({ id: other.id });
    expect(store.approvalModalOpen).toBe(true);
    expect(store.txProgress).toBe("idle");
    expect(store.txHash).toBeNull();
  });

  it("hasPendingApprovalsForChannel reflects per-channel pending state", () => {
    const store = new DAppConnectStore();
    const handlers = capturedHandlers();
    expect(handlers.hasPendingApprovalsForChannel("session-1")).toBe(false);

    handlers.onPendingRequest(makeRequest({ id: 1, sessionId: "session-1" }));
    expect(handlers.hasPendingApprovalsForChannel("session-1")).toBe(true);
    expect(handlers.hasPendingApprovalsForChannel("session-2")).toBe(false);

    handlers.onSessionDisconnected("session-1");
    expect(handlers.hasPendingApprovalsForChannel("session-1")).toBe(false);
    expect(store.pendingRequests).toHaveLength(0);
  });
});
