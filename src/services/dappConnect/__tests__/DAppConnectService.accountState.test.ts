/**
 * Account-bound requests that arrive while the wallet is still starting.
 *
 * Right after a page load the store's active account is empty until its first
 * validation has run. A request handled in that window used to be refused with
 * 4100 although the wallet account was about to be known.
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
const mockOther = `Q${"2".repeat(128)}`;

const mockAccountState = {
  address: "",
  established: false,
  ready: Promise.resolve(),
  resolve: () => undefined as void,
};
const mockEvents: string[] = [];

interface MockHandlers {
  onMessage: (data: RelayMessage, fromList?: boolean) => void;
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
      isConnected(): boolean {
        return true;
      }
      isJoined(): boolean {
        return true;
      }
      willReconnect(): boolean {
        return true;
      }
      connect(): Promise<void> {
        return Promise.resolve();
      }
      joinChannel(): Promise<unknown> {
        return Promise.resolve({
          bufferedMessages: [],
          channelPublicKey: null,
          terminated: false,
          participants: null,
          redelivery: null,
        });
      }
      confirmDelivery(): boolean {
        return false;
      }
      sendMessage(data: RelayMessage): Promise<void> {
        this.sent.push(data);
        mockEvents.push("sent");
        return Promise.resolve();
      }
      leaveChannel(): Promise<boolean> {
        return Promise.resolve(true);
      }
      closeChannel(): Promise<boolean> {
        return Promise.resolve(true);
      }
      disconnect(): void {
        /* nothing */
      }
    },
  };
});

jest.mock("@/stores/store", () => ({
  store: {
    qrlStore: {
      activeAccount: {
        get accountAddress(): string {
          return mockAccountState.address;
        },
      },
      get accountStateEstablished(): boolean {
        return mockAccountState.established;
      },
      whenAccountStateEstablished: (): Promise<void> => mockAccountState.ready,
      dappSessionNetworkError: () => null,
      qrlInstance: {
        currentProvider: { request: jest.fn(() => Promise.resolve("0x539")) },
      },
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

import { DAppConnectService } from "../DAppConnectService";
import { KeyExchange, type Session } from "../KeyExchange";
import { DIR_DAPP_TX, DIR_WALLET_TX, importRawAeadKey } from "../PQCrypto";
import { cidToString } from "../qrUri";
import { SessionStore } from "../SessionStore";
import { type DAppSession, MessageType, SessionStatus } from "../types";
import { isRecord } from "@/utils/guards";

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
let errorSpy: jest.SpiedFunction<typeof console.error> | null = null;
let logSpy: jest.SpiedFunction<typeof console.log> | null = null;
let warnSpy: jest.SpiedFunction<typeof console.warn> | null = null;

/** The store has not validated an account yet. */
function starting(): void {
  mockAccountState.address = "";
  mockAccountState.established = false;
  mockAccountState.ready = new Promise<void>((resolve) => {
    mockAccountState.resolve = () => {
      resolve();
    };
  });
}

/** The store finished its first validation with this account ("" for none). */
function establish(address: string): void {
  mockAccountState.address = address;
  mockAccountState.established = true;
  mockAccountState.resolve();
}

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

async function tick(turns = 20): Promise<void> {
  for (let turn = 0; turn < turns; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function start(pairing: Pairing): Promise<{
  service: DAppConnectService;
  socket: MockSocket;
  pending: unknown[];
}> {
  SessionStore.save(pairing.session);
  const pending: unknown[] = [];
  const service = new DAppConnectService();
  services.push(service);
  service.setHandlers({
    onSessionsChanged: () => undefined,
    onPendingRequest: (request) => {
      pending.push(request);
      mockEvents.push("pending");
    },
    onSessionConnected: () => undefined,
    onSessionDisconnected: () => undefined,
    onReturnHandedBack: () => undefined,
  });
  await service.reconnectAll();
  const socket = mockSockets[mockSockets.length - 1];
  if (!socket) throw new Error("Expected a SocketClient");
  return { service, socket, pending };
}

async function deliver(
  pairing: Pairing,
  socket: MockSocket,
  message: Record<string, unknown>,
): Promise<void> {
  const ciphertext = await pairing.dapp.encryptMessage(JSON.stringify(message));
  socket.handlers.onMessage({
    id: pairing.session.id,
    clientType: "dapp",
    message: ciphertext,
  });
}

const signRequest = (id: number, account = mockAccount) => ({
  type: MessageType.JSONRPC,
  jsonrpc: "2.0",
  id,
  method: "qrl_signMessage",
  params: [account, "0x01"],
});

async function decryptFrame(
  pairing: Pairing,
  frame: RelayMessage | undefined,
): Promise<Record<string, unknown>> {
  if (typeof frame?.message !== "string") {
    throw new Error("Expected an encrypted wallet frame");
  }
  const parsed: unknown = JSON.parse(
    await pairing.dapp.decryptMessage(frame.message),
  );
  if (!isRecord(parsed)) throw new Error("Expected an object");
  return parsed;
}

/** The frame was opened and checkpointed, so its handler is at or past dispatch. */
async function opened(pairing: Pairing, recvSeq: number): Promise<void> {
  await waitUntil(
    () => SessionStore.get(pairing.session.id)?.keyExchange.recvSeq === recvSeq,
  );
  await tick(50);
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200_000; attempt++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("Timed out waiting for service work");
}

beforeEach(() => {
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { locks: new FakeLockManager() },
  });
  services = [];
  mockSockets.length = 0;
  mockEvents.length = 0;
  starting();
  errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
  logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
  warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  jest.useRealTimers();
  establish(mockAccount);
  await Promise.all(services.map((service) => service.disconnectAll()));
  services.forEach((service) => {
    service.dispose();
  });
  errorSpy?.mockRestore();
  logSpy?.mockRestore();
  warnSpy?.mockRestore();
});

afterAll(() => {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
  if (originalNavigator) {
    Object.defineProperty(globalThis, "navigator", originalNavigator);
  } else {
    Reflect.deleteProperty(globalThis, "navigator");
  }
});

describe("account-bound requests while the wallet is starting", () => {
  // Fails without the code: 4100 is sent at once, before the account is known.
  it("sends no 4100 while waiting and reaches the approval path once the account is set", async () => {
    const pairing = await makePairing();
    const { socket, pending } = await start(pairing);
    await deliver(pairing, socket, signRequest(1));
    await opened(pairing, 2);
    expect(socket.sent).toHaveLength(0);
    expect(pending).toHaveLength(0);
    establish(mockAccount);
    await waitUntil(() => pending.length === 1);
    await tick();
    expect(pending).toHaveLength(1);
    expect(socket.sent).toHaveLength(0);
  });

  // Fails without the code: the refusal comes at once instead of after the
  // state is known. The answer itself is today's 4100.
  it("answers 4100 when the store ends with no active account", async () => {
    const pairing = await makePairing();
    const { socket, pending } = await start(pairing);
    await deliver(pairing, socket, signRequest(2));
    await opened(pairing, 2);
    expect(socket.sent).toHaveLength(0);
    establish("");
    await waitUntil(() => socket.sent.length === 1);
    expect(await decryptFrame(pairing, socket.sent[0])).toMatchObject({
      id: 2,
      error: {
        code: 4100,
        message: "Request is not authorized for this wallet account",
      },
    });
    expect(pending).toHaveLength(0);
  });

  // Fails without the code: the wait has no bound, or the answer comes at once.
  it("answers 4100 after the bound when the first validation never completes", async () => {
    const pairing = await makePairing();
    const { socket } = await start(pairing);
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    const timersBefore = jest.getTimerCount();
    await deliver(pairing, socket, signRequest(3));
    await waitUntil(() => jest.getTimerCount() > timersBefore);
    jest.advanceTimersByTime(19_999);
    await tick(50);
    expect(socket.sent).toHaveLength(0);
    jest.advanceTimersByTime(2);
    await waitUntil(() => socket.sent.length === 1);
    expect(await decryptFrame(pairing, socket.sent[0])).toMatchObject({
      id: 3,
      error: { code: 4100 },
    });
  });

  // Fails without the code (or with a wait that never ends): a null account
  // after the first establishment waits again.
  it("refuses at once when the account goes null after the state was established", async () => {
    const pairing = await makePairing();
    const { socket } = await start(pairing);
    establish(mockAccount);
    mockAccountState.address = "";
    // Any wait would hang: the signal is never consulted once established.
    mockAccountState.ready = new Promise<void>(() => undefined);
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    const timersBefore = jest.getTimerCount();
    await deliver(pairing, socket, signRequest(4));
    await waitUntil(() => socket.sent.length === 1);
    expect(jest.getTimerCount()).toBe(timersBefore);
    expect(await decryptFrame(pairing, socket.sent[0])).toMatchObject({
      id: 4,
      error: { code: 4100 },
    });
  });

  // Fails without the code: waiting lets the request through unchecked.
  it("refuses a request for another account once the state is known", async () => {
    const pairing = await makePairing();
    const { socket, pending } = await start(pairing);
    await deliver(pairing, socket, signRequest(5, mockOther));
    await opened(pairing, 2);
    expect(socket.sent).toHaveLength(0);
    establish(mockAccount);
    await waitUntil(() => socket.sent.length === 1);
    expect(await decryptFrame(pairing, socket.sent[0])).toMatchObject({
      id: 5,
      error: { code: 4100 },
    });
    expect(pending).toHaveLength(0);
  });

  // Fails without the code: a method that is not account-bound is delayed.
  it("answers a method that is not account-bound without delay", async () => {
    const pairing = await makePairing();
    const { socket } = await start(pairing);
    await deliver(pairing, socket, {
      type: MessageType.JSONRPC,
      jsonrpc: "2.0",
      id: 6,
      method: "qrl_accounts",
      params: [],
    });
    await waitUntil(() => socket.sent.length === 1);
    expect(await decryptFrame(pairing, socket.sent[0])).toMatchObject({
      id: 6,
      result: [mockAccount],
    });
  });

  // Fails without the code: the second frame overtakes the first one's wait.
  it("handles two frames in order: the second waits behind the first", async () => {
    const pairing = await makePairing();
    const { socket, pending } = await start(pairing);
    await deliver(pairing, socket, signRequest(7));
    await deliver(pairing, socket, {
      type: MessageType.JSONRPC,
      jsonrpc: "2.0",
      id: 8,
      method: "qrl_accounts",
      params: [],
    });
    await opened(pairing, 2);
    expect(mockEvents).toEqual([]);
    establish(mockAccount);
    await waitUntil(() => socket.sent.length === 1 && pending.length === 1);
    expect(mockEvents).toEqual(["pending", "sent"]);
  });
});
