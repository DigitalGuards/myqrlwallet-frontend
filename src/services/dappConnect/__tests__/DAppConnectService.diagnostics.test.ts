/**
 * Connection events the dApp-connect service reports to the app's diagnostics,
 * each at the point where the thing happens.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import type { RelayMessage } from "../types";

const mockAccount = `Q${"1".repeat(128)}`;
const mockDiag = jest.fn();
const mockBehaviour: {
  closeResult: boolean;
  leaveGate: Promise<void> | null;
  hangSends: boolean;
} = {
  closeResult: true,
  leaveGate: null,
  hangSends: false,
};

interface MockHandlers {
  onMessage: (data: RelayMessage, fromList?: boolean) => void;
  onParticipantsChanged: (data: { event: string; clientType?: string }) => void;
}
interface MockSocket {
  handlers: MockHandlers;
  sent: RelayMessage[];
}
const mockSockets: MockSocket[] = [];

jest.mock("../SocketClient", () => {
  class MockSocketNotConnectedError extends Error {}
  class MockRelayChannelNotJoinedError extends MockSocketNotConnectedError {}
  return {
    SocketNotConnectedError: MockSocketNotConnectedError,
    RelayChannelNotJoinedError: MockRelayChannelNotJoinedError,
    SocketClient: class {
      handlers: MockHandlers;
      sent: RelayMessage[] = [];
      constructor(_url: string, handlers: MockHandlers) {
        this.handlers = handlers;
        mockSockets.push(this);
      }
      isConnected(): boolean { return true; }
      isJoined(): boolean { return true; }
      willReconnect(): boolean { return true; }
      connect(): Promise<void> { return Promise.resolve(); }
      probe(): Promise<boolean> { return Promise.resolve(true); }
      forceReconnect(): void { /* nothing */ }
      joinChannel(): Promise<unknown> {
        return Promise.resolve({
          bufferedMessages: [],
          channelPublicKey: null,
          terminated: false,
          participants: null,
          redelivery: null,
        });
      }
      confirmDelivery(): boolean { return false; }
      sendMessage(data: RelayMessage): Promise<void> {
        this.sent.push(data);
        if (mockBehaviour.hangSends) return new Promise<void>(() => undefined);
        return Promise.resolve();
      }
      async leaveChannel(): Promise<boolean> {
        if (mockBehaviour.leaveGate) await mockBehaviour.leaveGate;
        return true;
      }
      closeChannel(): Promise<boolean> { return Promise.resolve(mockBehaviour.closeResult); }
      disconnect(): void { /* nothing */ }
    },
  };
});

jest.mock("@/stores/store", () => ({
  store: {
    qrlStore: {
      activeAccount: { accountAddress: `Q${"1".repeat(128)}` },
      dappSessionNetworkError: () => null,
      qrlInstance: { currentProvider: { request: jest.fn(() => Promise.resolve("0x539")) } },
    },
  },
}));

jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => false,
  parseExternalHttpUrl: (value: string) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "https:" ? parsed.toString() : null;
    } catch {
      return null;
    }
  },
  sendToNative: () => true,
  triggerHaptic: () => undefined,
  logToNative: () => false,
}));

jest.mock("../connectDiagnostics", () => ({
  ...jest.requireActual<typeof import("../connectDiagnostics")>("../connectDiagnostics"),
  connectDiagnostic: (...args: unknown[]) => mockDiag(...args),
}));

import { DAppConnectService } from "../DAppConnectService";
import { KeyExchange, type Session } from "../KeyExchange";
import { DIR_DAPP_TX, DIR_WALLET_TX, importRawAeadKey } from "../PQCrypto";
import { cidToString } from "../qrUri";
import { SessionStore } from "../SessionStore";
import { type DAppSession, MessageType, SessionStatus } from "../types";
import { advanceWalletEpoch } from "@/utils/walletEpoch";

class MemoryStorage implements Storage {
  readonly values = new Map<string, string>();
  get length(): number {
    return this.values.size;
  }
  clear(): void {
    this.values.clear();
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.values.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

class FakeLockManager {
  private readonly held = new Set<string>();
  request(
    name: string,
    _options: unknown,
    callback: (lock: unknown) => void | Promise<void>,
  ): Promise<void> {
    if (this.held.has(name)) {
      return Promise.resolve(callback(null)).then(() => undefined);
    }
    this.held.add(name);
    return Promise.resolve(callback({ name, mode: "exclusive" })).finally(() => {
      this.held.delete(name);
    });
  }
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  "navigator",
);
let services: DAppConnectService[] = [];
let currentStorage = new MemoryStorage();
let errorSpy: jest.SpiedFunction<typeof console.error> | null = null;
let logSpy: jest.SpiedFunction<typeof console.log> | null = null;
let warnSpy: jest.SpiedFunction<typeof console.warn> | null = null;

interface Pairing {
  session: DAppSession;
  dapp: KeyExchange;
}

async function makePairing(): Promise<Pairing> {
  const rawKey = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const key = await importRawAeadKey(rawKey);
  const cid = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const htx = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const walletSession: Session = {
    cid,
    key,
    htx,
    sendDir: DIR_WALLET_TX,
    recvDir: DIR_DAPP_TX,
    sendSeq: 1,
    recvSeq: 1,
  };
  const dappSession: Session = {
    cid,
    key,
    htx,
    sendDir: DIR_DAPP_TX,
    recvDir: DIR_WALLET_TX,
    sendSeq: 1,
    recvSeq: 1,
  };
  const keyExchange = await new KeyExchange(walletSession).exportPersisted();
  if (!keyExchange) throw new Error("Expected wallet persistence material");
  return {
    dapp: new KeyExchange(dappSession),
    session: {
      version: 4,
      id: cidToString(cid),
      dappInfo: {
        name: "Account state test dApp",
        url: "https://dapp.example/",
        chainId: "0x1",
      },
      originatorInfoReceived: true,
      accountAuthorized: true,
      connectedAccount: mockAccount,
      keyExchange,
      relayUrl: "https://relay.example",
      status: SessionStatus.CONNECTED,
      createdAt: Date.now(),
      lastActivity: Date.now(),
    },
  };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200_000; attempt++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("Timed out waiting for service work");
}


async function start(pairing: Pairing, reconnect = true): Promise<{
  service: DAppConnectService;
  socket: MockSocket;
  pending: Array<{ requestId: string | number }>;
}> {
  SessionStore.save(pairing.session);
  const pending: Array<{ requestId: string | number }> = [];
  const service = new DAppConnectService();
  services.push(service);
  service.setHandlers({
    onSessionsChanged: () => undefined,
    onPendingRequest: (request) => {
      pending.push({ requestId: request.id });
    },
    onSessionConnected: () => undefined,
    onSessionDisconnected: () => undefined,
    onReturnHandedBack: () => undefined,
  });
  if (reconnect) await service.reconnectAll();
  const socket = mockSockets[mockSockets.length - 1];
  if (!socket) {
    if (reconnect) throw new Error("expected a SocketClient");
    return { service, socket: { handlers: { onMessage: () => undefined, onParticipantsChanged: () => undefined }, sent: [] }, pending };
  }
  return { service, socket, pending };
}

async function deliver(
  pairing: Pairing,
  socket: MockSocket,
  message: Record<string, unknown>,
): Promise<void> {
  const ciphertext = await pairing.dapp.encryptMessage(JSON.stringify(message));
  socket.handlers.onMessage({ id: pairing.session.id, clientType: "dapp", message: ciphertext });
}

const rpc = (id: number, method: string, params: unknown[] = []) => ({
  type: MessageType.JSONRPC,
  jsonrpc: "2.0",
  id,
  method,
  params,
});

const events = (name: string) => mockDiag.mock.calls.filter((c) => c[0] === name);
const names = () => mockDiag.mock.calls.map((c) => c[0]);

beforeEach(() => {
  currentStorage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: currentStorage });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: new FakeLockManager() } });
  services = [];
  mockSockets.length = 0;
  mockDiag.mockClear();
  mockBehaviour.closeResult = true;
  mockBehaviour.leaveGate = null;
  mockBehaviour.hangSends = false;
  errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
  logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
  warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  jest.useRealTimers();
  await Promise.all(services.map((service) => service.disconnectAll().catch(() => undefined)));
  services.forEach((service) => { service.dispose(); });
  errorSpy?.mockRestore();
  logSpy?.mockRestore();
  warnSpy?.mockRestore();
});

afterAll(() => {
  if (originalLocalStorage) Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
  else Reflect.deleteProperty(globalThis, "navigator");
});

describe("requests", () => {
  // Fails without the code: no request_in, a method name where the class belongs, or no request_out word.
  it("reports each request by class and each answer by outcome", async () => {
    const pairing = await makePairing();
    const { service, socket, pending } = await start(pairing);
    const id = pairing.session.id;

    await deliver(pairing, socket, rpc(1, "qrl_requestAccounts"));
    await waitUntil(() => pending.length === 1);
    expect(events("request_in")).toEqual([["request_in", id, { code: "accounts" }]]);
    service.rejectRequest(id, 1, "User rejected", 4001);
    await waitUntil(() => events("request_out").length === 1);
    expect(events("request_out")[0]).toEqual(["request_out", id, { code: "declined" }]);

    await deliver(pairing, socket, rpc(2, "qrl_accounts"));
    await waitUntil(() => events("request_out").length === 2);
    expect(events("request_in")[1]).toEqual(["request_in", id, { code: "other" }]);
    expect(events("request_out")[1]).toEqual(["request_out", id, { code: "approved" }]);

    await deliver(pairing, socket, rpc(3, "no_such_method"));
    await waitUntil(() => events("request_out").length === 3);
    expect(events("request_out")[2]).toEqual(["request_out", id, { code: "error" }]);
    expect(events("request_in")[2]).toEqual(["request_in", id, { code: "other" }]);
    expect(JSON.stringify(mockDiag.mock.calls)).not.toContain("qrl_requestAccounts");
  });

  // Fails without the code: a request that gets an error answer has no request_in, so the two never pair.
  it("pairs request_in with request_out for an invalid envelope with a usable id", async () => {
    const pairing = await makePairing();
    const { socket } = await start(pairing);
    await deliver(pairing, socket, { type: MessageType.JSONRPC, jsonrpc: "2.0", id: 9, method: 123 });
    await waitUntil(() => events("request_out").length === 1);
    expect(events("request_in")).toEqual([["request_in", pairing.session.id, { code: "other" }]]);
    expect(events("request_out")[0]).toEqual(["request_out", pairing.session.id, { code: "error" }]);
  });
});

describe("decrypt failures, terminate, presence", () => {
  // Fails without the code: the count is missing, or the removal word is not desync.
  it("reports each failed open with its count and the desync removal", async () => {
    const pairing = await makePairing();
    const { socket } = await start(pairing);
    const bad = "A".repeat(64);
    socket.handlers.onMessage({ id: pairing.session.id, clientType: "dapp", message: bad });
    await waitUntil(() => events("decrypt_failure").length === 1);
    socket.handlers.onMessage({ id: pairing.session.id, clientType: "dapp", message: bad });
    await waitUntil(() => events("session_removed").length === 1);
    expect(events("decrypt_failure").map((c) => c[2])).toEqual([{ n: 1 }, { n: 2 }]);
    expect(events("session_removed")[0]).toEqual(["session_removed", pairing.session.id, { code: "desync" }]);
  });

  // Fails without the code: the dApp's goodbye is not reported, or removal is not "dapp".
  it("reports terminate_received and a removal by the dApp", async () => {
    const pairing = await makePairing();
    const { socket } = await start(pairing);
    await deliver(pairing, socket, { type: MessageType.TERMINATE });
    await waitUntil(() => events("session_removed").length === 1);
    expect(names().indexOf("terminate_received")).toBeLessThan(names().indexOf("session_removed"));
    expect(events("session_removed")[0]?.[2]).toEqual({ code: "dapp" });
  });

  // Fails without the code: presence changes are not reported.
  it("reports dapp_left and dapp_back", async () => {
    const pairing = await makePairing();
    const { socket } = await start(pairing);
    socket.handlers.onParticipantsChanged({ event: "disconnect", clientType: "dapp" });
    socket.handlers.onParticipantsChanged({ event: "join", clientType: "dapp" });
    expect(names().filter((n) => n === "dapp_left" || n === "dapp_back")).toEqual(["dapp_left", "dapp_back"]);
  });
});

describe("removal", () => {
  // Fails without the code: the goodbye is reported although its send never completed.
  it("reports no terminate_sent when the goodbye does not get through", async () => {
    const pairing = await makePairing();
    const { service } = await start(pairing);
    mockBehaviour.hangSends = true;
    await service.disconnectSession(pairing.session.id);
    expect(names()).not.toContain("terminate_sent");
    expect(events("session_removed")).toHaveLength(1);
  });

  // Fails without the code: the wallet's goodbye or the user word is missing.
  it("reports terminate_sent and a removal by the user", async () => {
    const pairing = await makePairing();
    const { service } = await start(pairing);
    await service.disconnectSession(pairing.session.id);
    expect(names().indexOf("terminate_sent")).toBeGreaterThanOrEqual(0);
    expect(events("session_removed")).toEqual([["session_removed", pairing.session.id, { code: "user" }]]);
  });

  // Fails without the code: a removal that finalize refused is reported as done.
  it("reports no session_removed when the teardown could not finish", async () => {
    const pairing = await makePairing();
    const { service } = await start(pairing);
    mockBehaviour.closeResult = false;
    const done = await service.disconnectSession(pairing.session.id);
    expect(done).toBe(false);
    expect(events("session_removed")).toEqual([]);
  });

  // Fails without the code: the reason of the first caller is kept after a second one upgrades it.
  it("carries the upgraded reason when a second caller makes an in-flight teardown explicit", async () => {
    const pairing = await makePairing();
    const { service } = await start(pairing);
    let release: () => void = () => undefined;
    mockBehaviour.leaveGate = new Promise<void>((resolve) => { release = resolve; });
    const first = service["teardownSession"](pairing.session.id, false, false, true, false, "dapp");
    await waitUntil(() => service["finalizing"].has(pairing.session.id));
    void service["teardownSession"](pairing.session.id, true, false, false, true, "user");
    release();
    await first;
    expect(events("session_removed")).toEqual([["session_removed", pairing.session.id, { code: "user" }]]);
  });

  // Fails without the code: a pairing removed while offline is not reported.
  it("reports the removal of a stored pairing that has no live connection", async () => {
    const pairing = await makePairing();
    const { service } = await start(pairing, false);
    await service.disconnectSession(pairing.session.id);
    expect(events("session_removed")).toEqual([["session_removed", pairing.session.id, { code: "user" }]]);
  });

  // Fails without the code: the grace timer's removal is not "stale".
  it("reports a removal by the stale-session timer", async () => {
    // A pairing without an approved account is not remembered.
    const made = await makePairing();
    const pairing = { ...made, session: { ...made.session, accountAuthorized: false, connectedAccount: "" } };
    const { service } = await start(pairing);
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
    service["scheduleDappLeaveTimeout"](pairing.session.id);
    jest.advanceTimersByTime(91_000);
    await waitUntil(() => events("session_removed").length === 1);
    expect(events("session_removed")[0]?.[2]).toEqual({ code: "stale" });
  });

  // Fails without the code: an identity change is not reported as epoch.
  it("reports a removal caused by a wallet identity change", async () => {
    const pairing = await makePairing();
    await start(pairing);
    advanceWalletEpoch();
    await waitUntil(() => events("session_removed").length >= 1);
    expect(events("session_removed")[0]?.[2]).toEqual({ code: "epoch" });
  });
});

describe("fail closed, unmapped", () => {
  // Fails without the code: an unknown reason is labelled as a send problem.
  it("sends no code for a reason that has no word", async () => {
    const pairing = await makePairing();
    const { service } = await start(pairing);
    const conn = service["connections"].get(pairing.session.id);
    if (!conn) throw new Error("expected a connection");
    await Reflect.apply(service["failClosedCryptoState"], service, [pairing.session.id, conn, "some future reason"]);
    expect(events("fail_closed")).toHaveLength(1);
    expect(events("fail_closed")[0]?.[2]).toEqual({ code: undefined });
  });
});

describe("fail closed", () => {
  // Fails without the code: a reason maps to the wrong word or is not reported.
  it.each([
    ["relay send outcome unknown", "send_outcome_unknown"],
    ["wallet chain id unavailable", "chain_id_unavailable"],
    ["session checkpoint failed", "checkpoint_failed"],
    ["invalid dApp origin metadata", "origin_invalid"],
    ["dApp origin metadata changed after being pinned", "origin_changed"],
    ["session status persistence failed", "status_persist_failed"],
    ["message encryption failed", "encrypt_failed"],
  ] as const)("maps %s to %s", async (reason, code) => {
    const pairing = await makePairing();
    const { service } = await start(pairing);
    const conn = service["connections"].get(pairing.session.id);
    if (!conn) throw new Error("expected a connection");
    await service["failClosedCryptoState"](pairing.session.id, conn, reason);
    expect(events("fail_closed")).toEqual([["fail_closed", pairing.session.id, { code }]]);
    expect(events("session_removed")[0]?.[2]).toEqual({ code: "fail_closed" });
    expect(JSON.stringify(mockDiag.mock.calls)).not.toContain(reason);
  });
});
