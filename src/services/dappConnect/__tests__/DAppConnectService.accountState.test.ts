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

const mockAccountState = {
  address: "",
  established: false,
  ready: Promise.resolve(),
  resolve: (): void => undefined,
};
const mockEvents: string[] = [];
/** Relay frames the next join answers with, and the public key it reports. */
let mockJoinList: RelayMessage[] = [];
let mockPublicKey: string | null = null;
let mockWaits = 0;
const mockJoins: string[] = [];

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
      probe(): Promise<boolean> {
        return Promise.resolve(true);
      }
      forceReconnect(): void {
        /* nothing */
      }
      joinChannel(channelId: string): Promise<unknown> {
        mockJoins.push(channelId);
        return Promise.resolve({
          bufferedMessages: [...mockJoinList],
          channelPublicKey: mockPublicKey,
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
import {
  DIR_DAPP_TX,
  DIR_WALLET_TX,
  importRawAeadKey,
  kemKeygen,
  toBase64,
  zeroize,
} from "../PQCrypto";
import { base45Encode } from "../base45";
import { cidToString, computeFingerprint } from "../qrUri";
import { advanceWalletEpoch } from "@/utils/walletEpoch";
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
let currentStorage = new MemoryStorage();

function storageSnapshot(): string {
  return JSON.stringify([...currentStorage.values.entries()]);
}

async function makeConnectionUri(): Promise<{
  channelId: string;
  uri: string;
  publicKey: string;
}> {
  const cid = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const { pk, sk } = kemKeygen();
  const cap = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const fingerprint = await computeFingerprint(cid, pk, cap);
  zeroize(sk);
  const blob = new Uint8Array(4 + cid.length + fingerprint.length + cap.length);
  blob.set([0x50, 0x51, 0x50, 0x33], 0);
  blob.set(cid, 4);
  blob.set(fingerprint, 4 + cid.length);
  blob.set(cap, 4 + cid.length + fingerprint.length);
  return {
    channelId: cidToString(cid),
    uri: `qrlconnect://?${new URLSearchParams({ q: base45Encode(blob) }).toString()}`,
    publicKey: toBase64(pk),
  };
}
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

function newService(): {
  service: DAppConnectService;
  pending: unknown[];
} {
  const pending: unknown[] = [];
  const service = new DAppConnectService();
  services.push(service);
  service.setAccountStateSource({
    get accountStateEstablished(): boolean {
      return mockAccountState.established;
    },
    whenAccountStateEstablished: (): Promise<void> => {
      mockWaits++;
      return mockAccountState.ready;
    },
  });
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
  return { service, pending };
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

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200_000; attempt++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("Timed out waiting for service work");
}

beforeEach(() => {
  currentStorage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: currentStorage,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { locks: new FakeLockManager() },
  });
  services = [];
  mockSockets.length = 0;
  mockEvents.length = 0;
  mockJoinList = [];
  mockPublicKey = null;
  mockWaits = 0;
  mockJoins.length = 0;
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

/** The service is waiting for the store's first validation. */
async function waitingForStore(): Promise<void> {
  await waitUntil(() => mockWaits >= 1);
  await tick(20);
}

/** A listed signing request, ciphertext sealed by the dApp side. */
async function listedSignRequest(pairing: Pairing): Promise<void> {
  const message = await pairing.dapp.encryptMessage(
    JSON.stringify(signRequest(1)),
  );
  mockJoinList = [{ id: pairing.session.id, clientType: "dapp", message }];
}

describe("the reconnect waits for the wallet's first account validation", () => {
  // Fails without the code: the join happens at once, the listed request meets
  // the empty account and is refused with 4100.
  it("joins only after the store knows its account; a listed request reaches the approval path once", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    await listedSignRequest(pairing);
    const { service, pending } = newService();
    const reconnect = service.reconnectAll();
    await waitingForStore();
    expect(mockJoins).toEqual([]);
    expect(mockSockets).toHaveLength(0);
    establish(mockAccount);
    await reconnect;
    await waitUntil(() => pending.length === 1);
    await tick(50);
    expect(mockJoins).toEqual([pairing.session.id]);
    expect(pending).toHaveLength(1);
    expect(mockSockets[0]?.sent).toHaveLength(0);
  });

  // Fails without the code: no bound, or the join comes before it.
  it("proceeds after 20 s when the signal never settles, and the request gets 4100", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    await listedSignRequest(pairing);
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    const { service, pending } = newService();
    const reconnect = service.reconnectAll();
    await waitingForStore();
    jest.advanceTimersByTime(19_999);
    await tick(50);
    expect(mockJoins).toEqual([]);
    jest.advanceTimersByTime(2);
    await reconnect;
    const socket = mockSockets[0];
    if (!socket) throw new Error("expected a socket after the bound");
    await waitUntil(() => socket.sent.length === 1);
    expect(await decryptFrame(pairing, socket.sent[0])).toMatchObject({
      id: 1,
      error: { code: 4100 },
    });
    expect(pending).toHaveLength(0);
  });

  // Fails without the code: every later resume stalls for the full bound.
  it("waits once per page load: a second reconnect after the bound does not wait", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    const { service } = newService();
    const first = service.reconnectAll();
    await waitingForStore();
    jest.advanceTimersByTime(20_001);
    await first;
    expect(mockWaits).toBe(1);
    await service.reconnectAll();
    expect(mockWaits).toBe(1);
  });

  // Fails without the code: an established state is waited for anyway.
  it("starts at once when the state is already established", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    establish(mockAccount);
    const { service } = newService();
    await service.reconnectAll();
    expect(mockWaits).toBe(0);
    expect(mockJoins).toEqual([pairing.session.id]);
  });

  // Fails without the code: the epoch is captured before the wait, so the old
  // identity reconnects after a logout or reset.
  it("does not reconnect, join or write when the wallet epoch changes during the wait", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    const { service } = newService();
    const reconnect = service.reconnectAll();
    await waitingForStore();
    advanceWalletEpoch();
    const before = storageSnapshot();
    establish(mockAccount);
    await reconnect;
    await tick(50);
    expect(mockSockets).toHaveLength(0);
    expect(mockJoins).toEqual([]);
    expect(storageSnapshot()).toBe(before);
  });

  // The store settled the signal after a failed start (no account): the
  // reconnect does not wait for the bound.
  it("starts at once when a failed start settled the signal", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    const { service } = newService();
    const reconnect = service.reconnectAll();
    await waitingForStore();
    establish("");
    await reconnect;
    expect(mockJoins).toEqual([pairing.session.id]);
  });

  // Fails without the code: a missing source throws or waits.
  it("proceeds as on dev when no source was handed in", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    const { service } = newService();
    service.setAccountStateSource(null);
    await service.reconnectAll();
    expect(mockWaits).toBe(0);
    expect(mockJoins).toEqual([pairing.session.id]);
  });

  // Nothing a user starts waits behind the reconnect: it is not awaited by them.
  it("does not hold up a disconnect or a pairing during the wait", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    const { service } = newService();
    const reconnect = service.reconnectAll();
    await waitingForStore();
    await service.disconnectAll();
    const link = await makeConnectionUri();
    mockPublicKey = link.publicKey;
    await expect(service.handleConnectionURI(link.uri)).resolves.toEqual({
      success: true,
    });
    expect(mockJoins).toContain(link.channelId);
    establish(mockAccount);
    await reconnect;
  });
});
