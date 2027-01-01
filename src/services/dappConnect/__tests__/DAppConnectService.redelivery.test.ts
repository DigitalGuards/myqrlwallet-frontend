/**
 * Relay redelivery, wallet receiver side (rules C1 to C9).
 *
 * The SocketClient is replaced by a double that behaves like the real one at
 * the join acknowledgement: it asks the service for its state, hands it the
 * relay's answer and queues the listed messages, all in one synchronous step.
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
import type { RedeliveryAck, RelayMessage } from "../types";
import { isArray, isRecord } from "@/utils/guards";

interface MockHandlers {
  onMessage: (data: RelayMessage, fromList?: boolean) => void;
  validateList?: (list: RelayMessage[]) => boolean;
  onRejoinAbandoned?: () => void;
  getDeliveryState?: () => { epoch: string | null; last: number };
  onDeliveryAck?: (ack: RedeliveryAck | null) => void;
  onConnected: () => void;
  onDisconnected: (reason: string) => void;
  onReconnected: (participants?: ("dapp" | "wallet")[] | null) => void;
  onParticipantsChanged: (data: { event: string; clientType?: string }) => void;
}

interface Confirm {
  epoch: string;
  through: number;
  /** The stored record at the moment the confirmation went out. */
  stored: { recvSeq: number; delivery: unknown } | null;
}

interface MockSocket {
  handlers: MockHandlers;
  joinStates: Array<{ epoch: string | null; last: number } | undefined>;
  joinOptions: unknown[];
  confirms: Confirm[];
  connected: boolean;
  redeliveryActive: boolean;
  reconnectable: boolean;
  /** When true the double refuses confirmations like the real client does. */
  gate: boolean;
  sent: RelayMessage[];
  joinChannel: (id?: string, options?: { deferList?: boolean }) => Promise<unknown>;
}

const mockSockets: MockSocket[] = [];
let mockRelayAnswer: { redelivery: RedeliveryAck | null; list: RelayMessage[] } = {
  redelivery: null,
  list: [],
};
let mockChannelPublicKey: string | null = null;
let mockRoster: ("dapp" | "wallet")[] | null = null;
/** Runs inside joinChannel right after the acknowledgement was applied. */
let mockAfterJoin: ((handlers: MockHandlers) => void) | null = null;
/** Reads the persisted record; set by the tests once storage exists. */
let mockReadStored: () => Confirm["stored"] = () => null;

jest.mock("../SocketClient", () => {
  class MockSocketNotConnectedError extends Error {}
  class MockRelayChannelNotJoinedError extends MockSocketNotConnectedError {}
  return {
    SocketNotConnectedError: MockSocketNotConnectedError,
    RelayChannelNotJoinedError: MockRelayChannelNotJoinedError,
    SocketClient: class {
      handlers: MockHandlers;
      joinStates: MockSocket["joinStates"] = [];
      confirms: Confirm[] = [];
      joinOptions: unknown[] = [];
      connected = true;
      redeliveryActive = false;
      gate = false;
      sent: RelayMessage[] = [];
      constructor(_url: string, handlers: MockHandlers) {
        this.handlers = handlers;
        mockSockets.push(this);
      }
      isConnected(): boolean {
        return this.connected;
      }
      isJoined(): boolean {
        return this.connected;
      }
      reconnectable = true;
      willReconnect(): boolean {
        return this.reconnectable;
      }
      connect(): Promise<void> {
        return Promise.resolve();
      }
      joinChannel(
        _channelId?: string,
        options: { deferList?: boolean } = {},
      ): Promise<unknown> {
        this.joinOptions.push(options);
        if (
          mockRelayAnswer.redelivery !== null &&
          this.handlers.validateList &&
          !this.handlers.validateList(mockRelayAnswer.list)
        ) {
          return Promise.reject(new Error("malformed buffered message"));
        }
        const state = this.handlers.getDeliveryState?.();
        this.joinStates.push(state ? { epoch: state.epoch, last: state.last } : undefined);
        this.redeliveryActive = mockRelayAnswer.redelivery !== null;
        this.handlers.onDeliveryAck?.(mockRelayAnswer.redelivery);
        if (mockRelayAnswer.redelivery !== null && options.deferList !== true) {
          for (const msg of mockRelayAnswer.list) {
            this.handlers.onMessage(msg, true);
          }
        }
        mockAfterJoin?.(this.handlers);
        return Promise.resolve({
          bufferedMessages: [...mockRelayAnswer.list],
          channelPublicKey: mockChannelPublicKey,
          terminated: false,
          participants: mockRoster,
          redelivery: mockRelayAnswer.redelivery,
        });
      }
      confirmDelivery(epoch: string, through: number): boolean {
        if (!this.connected || (this.gate && !this.redeliveryActive)) return false;
        this.confirms.push({ epoch, through, stored: mockReadStored() });
        return true;
      }
      sendMessage(data: RelayMessage): Promise<void> {
        this.sent.push(data);
        return Promise.resolve();
      }
      leaveChannel(): Promise<boolean> {
        return Promise.resolve(true);
      }
      closeChannel(): Promise<boolean> {
        return Promise.resolve(true);
      }
      disconnect(): void {
        this.connected = false;
      }
    },
  };
});

jest.mock("@/stores/store", () => ({
  store: {
    qrlStore: {
      activeAccount: { accountAddress: `Q${"0".repeat(128)}` },
      dappSessionNetworkError: () => null,
      qrlInstance: {
        currentProvider: {
          request: jest.fn(() => Promise.resolve("0x539")),
        },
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
import { SessionStore } from "../SessionStore";
import { type DAppSession, MessageType, SessionStatus } from "../types";

class MemoryStorage implements Storage {
  readonly values = new Map<string, string>();
  failNextWrite: Error | null = null;
  /** Every value written under any key, in order. */
  readonly writes: string[] = [];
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
    const failure = this.failNextWrite;
    this.failNextWrite = null;
    if (failure) throw failure;
    this.writes.push(value);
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

interface Pairing {
  session: DAppSession;
  dapp: KeyExchange;
}

const EPOCH_A = "a".repeat(32);
const EPOCH_B = "b".repeat(32);

const originalLocalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  "navigator",
);
let storage = new MemoryStorage();
let services: DAppConnectService[] = [];
let errorSpy: jest.SpiedFunction<typeof console.error> | null = null;
let logSpy: jest.SpiedFunction<typeof console.log> | null = null;

async function makePairing(
  delivery?: { epoch: string; last: number },
): Promise<Pairing> {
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
        name: "Redelivery test dApp",
        url: "https://dapp.example/",
        chainId: "0x1",
      },
      originatorInfoReceived: true,
      accountAuthorized: true,
      connectedAccount: `Q${"0".repeat(128)}`,
      keyExchange,
      relayUrl: "https://relay.example",
      status: SessionStatus.CONNECTED,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      ...(delivery ? { delivery } : {}),
    },
  };
}

async function settle(turns = 20): Promise<void> {
  for (let turn = 0; turn < turns; turn++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

async function reconnect(
  pairing: Pairing,
  answer: typeof mockRelayAnswer,
): Promise<{ service: DAppConnectService; socket: MockSocket; disconnected: string[] }> {
  SessionStore.save(pairing.session);
  mockReadStored = () => {
    const stored = SessionStore.get(pairing.session.id);
    return stored
      ? { recvSeq: stored.keyExchange.recvSeq, delivery: stored.delivery }
      : null;
  };
  mockRelayAnswer = answer;
  const disconnected: string[] = [];
  const service = new DAppConnectService();
  services.push(service);
  service.setHandlers({
    onSessionsChanged: () => undefined,
    onPendingRequest: () => undefined,
    onSessionConnected: () => undefined,
    onSessionDisconnected: (id) => {
      disconnected.push(id);
    },
    onReturnHandedBack: () => undefined,
  });
  await service.reconnectAll();
  const socket = mockSockets[mockSockets.length - 1];
  if (!socket) throw new Error("Expected a SocketClient");
  return { service, socket, disconnected };
}

/** A dApp message as the relay would hand it over, optionally numbered. */
async function frame(
  pairing: Pairing,
  stamp?: { epoch: string; number: number },
  type: string = MessageType.PING,
): Promise<RelayMessage> {
  const message = await pairing.dapp.encryptMessage(JSON.stringify({ type }));
  return {
    id: pairing.session.id,
    clientType: "dapp",
    message,
    ...(stamp
      ? { deliveryEpoch: stamp.epoch, deliveryNumber: stamp.number }
      : {}),
  };
}

function garbage(
  pairing: Pairing,
  stamp: { epoch: string; number: number },
): RelayMessage {
  return {
    id: pairing.session.id,
    clientType: "dapp",
    message: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    deliveryEpoch: stamp.epoch,
    deliveryNumber: stamp.number,
  };
}

const ACK_A = (through: number): RedeliveryAck => ({ epoch: EPOCH_A, through });

beforeEach(() => {
  storage = new MemoryStorage();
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
  mockRelayAnswer = { redelivery: null, list: [] };
  mockReadStored = () => null;
  mockChannelPublicKey = null;
  mockRoster = null;
  mockAfterJoin = null;
  errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
  logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(async () => {
  await Promise.all(services.map((service) => service.disconnectAll()));
  services.forEach((service) => {
    service.dispose();
  });
  errorSpy?.mockRestore();
  logSpy?.mockRestore();
  jest.restoreAllMocks();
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

function storedRecvSeq(id: string): number {
  return SessionStore.get(id)?.keyExchange.recvSeq ?? -1;
}

describe("relay redelivery: wallet receiver", () => {
  // Fails without the code: the join carries no state, so the relay can never
  // learn what this wallet already processed.
  it("sends its stored state with the join (C1, C9)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 7 });
    const { socket } = await reconnect(pairing, {
      redelivery: ACK_A(7),
      list: [],
    });
    expect(socket.joinStates).toEqual([{ epoch: EPOCH_A, last: 7 }]);
  });

  it("sends (null, 0) when nothing is stored", async () => {
    const pairing = await makePairing();
    const { socket } = await reconnect(pairing, { redelivery: null, list: [] });
    expect(socket.joinStates).toEqual([{ epoch: null, last: 0 }]);
  });

  // Fails without the code: the repeat is opened with a spent counter, fails
  // the AEAD open and counts toward the two failures that end the session.
  it("discards a redelivered duplicate before the open and keeps the failure count (C4)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket, disconnected } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const first = await frame(pairing, { epoch: EPOCH_A, number: 1 });
    socket.handlers.onMessage(first);
    await settle();
    expect(storedRecvSeq(pairing.session.id)).toBe(2);

    const decrypt = jest.spyOn(KeyExchange.prototype, "decryptMessage");
    for (let repeat = 0; repeat < 5; repeat++) {
      socket.handlers.onMessage(first);
    }
    await settle();
    expect(decrypt).not.toHaveBeenCalled();
    expect(service["decryptFailures"].get(pairing.session.id)).toBeUndefined();
    expect(disconnected).toEqual([]);
    expect(storedRecvSeq(pairing.session.id)).toBe(2);

    // The next number still opens.
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 2 }));
    await settle();
    expect(storedRecvSeq(pairing.session.id)).toBe(3);
  });

  // Fails without the code: the listed frames are queued after the promise
  // continuation, so a later same-tick frame could be handled first.
  it("queues the listed frames and updates the state before the join resolves (C3)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const first = await frame(pairing, { epoch: EPOCH_A, number: 1 });
    const second = await frame(pairing, { epoch: EPOCH_A, number: 2 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [first, second],
    });
    await settle();
    expect(storedRecvSeq(pairing.session.id)).toBe(3);
    expect(SessionStore.get(pairing.session.id)?.delivery).toEqual({
      epoch: EPOCH_A,
      last: 2,
    });
    expect(socket.confirms.map((c) => c.through)).toEqual([1, 2]);
    expect(service["connections"].get(pairing.session.id)?.delivery.last).toBe(2);
  });

  // Fails without the code: the save and the open are separate steps, so an
  // outbound save between them stores the advanced counter with the old last.
  it("never stores a counter and last out of step when an outbound save races an open (C7)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const id = pairing.session.id;
    storage.writes.length = 0;
    const first = await frame(pairing, { epoch: EPOCH_A, number: 1 });
    const second = await frame(pairing, { epoch: EPOCH_A, number: 2 });
    socket.handlers.onMessage(first);
    socket.handlers.onMessage(second);
    const saves: Array<Promise<void>> = [];
    for (let turn = 0; turn < 40; turn++) {
      saves.push(service["persistSession"](id));
      await Promise.resolve();
    }
    await Promise.all(saves);
    await settle();
    expect(storage.writes.length).toBeGreaterThan(0);
    const pairs = new Set<string>();
    for (const raw of storage.writes) {
      const records: unknown = JSON.parse(raw);
      if (!isArray(records)) continue;
      for (const record of records) {
        if (!isRecord(record) || record["id"] !== id) continue;
        const kex = record["keyExchange"];
        const delivery = record["delivery"];
        if (!isRecord(kex)) continue;
        // A missing field is the split form: a counter written without last.
        pairs.add(
          `${String(kex["recvSeq"])}:${isRecord(delivery) ? String(delivery["last"]) : "missing"}`,
        );
      }
    }
    // recvSeq is always last + 1 because the counter starts at 1.
    for (const pair of pairs) {
      const [recv, last] = pair.split(":").map(Number);
      expect([recv, last]).toEqual([(last ?? 0) + 1, last]);
    }
    expect(pairs.has("3:2")).toBe(true);
  });

  // Fails without the code: nothing is ever confirmed, or the confirmation
  // goes out before the record holds the advanced counter.
  it("confirms only after the save has returned (C8)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    expect(socket.confirms).toHaveLength(1);
    expect(socket.confirms[0]).toMatchObject({ epoch: EPOCH_A, through: 1 });
    expect(socket.confirms[0]?.stored).toEqual({
      recvSeq: 2,
      delivery: { epoch: EPOCH_A, last: 1 },
    });
  });

  // Fails without the code: the confirmation is sent although the checkpoint
  // failed, so the relay forgets a frame the wallet never stored.
  it("sends no confirmation after a failed save and fails closed as today (C8)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { socket, disconnected } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    storage.failNextWrite = new Error("disk full");
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    expect(socket.confirms).toEqual([]);
    expect(disconnected).toContain(pairing.session.id);
  });

  // Fails without the code: the old epoch's number survives a relay restart
  // and the filter discards every frame of the new epoch up to that number.
  it("resets the state to the relay's through when the epoch changes (C3)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 9 });
    const { service } = await reconnect(pairing, {
      redelivery: { epoch: EPOCH_B, through: 2 },
      list: [],
    });
    const conn = service["connections"].get(pairing.session.id);
    expect(conn?.delivery).toMatchObject({ epoch: EPOCH_B, last: 2 });
  });

  // Fails without the code: the state is replaced by the relay's lower value
  // and an old frame passes the filter again.
  it("keeps the higher last inside the same epoch (C3)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 9 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(4),
      list: [],
    });
    const conn = service["connections"].get(pairing.session.id);
    expect(conn?.delivery.last).toBe(9);
    mockRelayAnswer = { redelivery: ACK_A(12), list: [] };
    await socket.joinChannel();
    expect(conn?.delivery.last).toBe(12);
  });

  // Fails without the code: the wallet confirms to a relay that never offered
  // the feature, or keeps a stale epoch and filters a legacy relay's frames.
  it("treats an acknowledgement without redelivery as legacy (C2)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 3 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: null,
      list: [],
    });
    const conn = service["connections"].get(pairing.session.id);
    expect(conn?.delivery).toMatchObject({ epoch: null, last: 0 });
    socket.handlers.onMessage(await frame(pairing));
    await settle();
    expect(socket.confirms).toEqual([]);
    expect(storedRecvSeq(pairing.session.id)).toBe(2);
    expect(SessionStore.get(pairing.session.id)?.delivery).toBeUndefined();
  });

  // Fails without the code: a failed open does not advance last, so the same
  // bad frame is listed again at every join and ends the session.
  it("advances last on a failed open and confirms it (C6, C8)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket, disconnected } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    socket.handlers.onMessage(garbage(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    const conn = service["connections"].get(pairing.session.id);
    expect(conn?.delivery.last).toBe(1);
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    expect(service["decryptFailures"].get(pairing.session.id)).toBe(1);
    expect(disconnected).toEqual([]);
    // The same frame listed again is a duplicate now: no second failure.
    socket.handlers.onMessage(garbage(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    expect(service["decryptFailures"].get(pairing.session.id)).toBe(1);
  });

  // Fails without the code: a frame of an older epoch moves last in the new one.
  it("never marks or confirms an envelope of another epoch or without a stamp (C5)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_B, number: 5 }));
    socket.handlers.onMessage(await frame(pairing));
    await settle();
    expect(storedRecvSeq(pairing.session.id)).toBe(3);
    const conn = service["connections"].get(pairing.session.id);
    expect(conn?.delivery.last).toBe(0);
    expect(socket.confirms).toEqual([]);
  });
});

describe("relay redelivery: confirmations and ordering", () => {
  // Fails without the code: a frame that finished between the join request and
  // its answer is counted as confirmed, so it is never sent to the relay.
  it("confirms a frame processed during a rejoin once its listed copy is discarded (C4, C8)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    // The frame is processed while the socket is not confirming (rejoin gap).
    socket.gate = true;
    socket.redeliveryActive = false;
    const first = await frame(pairing, { epoch: EPOCH_A, number: 1 });
    socket.handlers.onMessage(first);
    await settle();
    expect(socket.confirms).toEqual([]);
    // The rejoin answers with through 0 and lists the frame again.
    mockRelayAnswer = { redelivery: ACK_A(0), list: [first] };
    await socket.joinChannel();
    await settle();
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    expect(storedRecvSeq(pairing.session.id)).toBe(2);
  });

  // Fails without the code: a numbered handshake frame never advances last, so
  // the relay lists it at every join.
  it("advances last and confirms at once for a numbered frame handled without an open (C6)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    socket.handlers.onMessage({
      id: pairing.session.id,
      clientType: "dapp",
      message: { type: "key_handshake_SYNACK" },
      deliveryEpoch: EPOCH_A,
      deliveryNumber: 1,
    });
    await settle();
    expect(service["connections"].get(pairing.session.id)?.delivery.last).toBe(1);
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    expect(storedRecvSeq(pairing.session.id)).toBe(1);
  });

  // Fails without the code: the list is handled inside the join, before the
  // SYNACK, and an ACK with no handshake started is ignored and confirmed.
  it("queues a first pairing's listed frames after the SYNACK, as before", async () => {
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
    const uri = `qrlconnect://?${new URLSearchParams({ q: base45Encode(blob) }).toString()}`;
    const channelId = cidToString(cid);
    mockChannelPublicKey = toBase64(pk);
    mockRelayAnswer = {
      redelivery: ACK_A(0),
      list: [
        {
          id: channelId,
          clientType: "dapp",
          message: { type: "key_handshake_ACK" },
          deliveryEpoch: EPOCH_A,
          deliveryNumber: 1,
        },
      ],
    };
    const service = new DAppConnectService();
    services.push(service);
    await expect(service.handleConnectionURI(uri)).resolves.toEqual({
      success: true,
    });
    await settle();
    // The bare ACK is malformed, so its handling tears the session down. That
    // must happen after the SYNACK went out and after the pairing succeeded.
    expect(mockSockets[0]?.sent).toHaveLength(1);
    expect(mockSockets[0]?.sent[0]?.message).toMatchObject({
      type: "key_handshake_SYNACK",
    });
    expect(mockSockets[0]?.joinOptions).toEqual([{ deferList: true }]);
  });
});

describe("relay redelivery: review fixes", () => {
  // Fails without the code: the claim reads the in-memory mark, so a rejoin
  // during the save tells the relay a frame is done that is not stored yet.
  it("claims only the durable number while a save is in flight (C8)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const conn = service["connections"].get(pairing.session.id);
    if (!conn) throw new Error("expected a connection");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const kex = conn.keyExchange;
    const exportOriginal = kex.exportPersisted.bind(kex);
    kex.exportPersisted = async () => {
      await gate;
      return exportOriginal();
    };
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle(3);
    await socket.joinChannel();
    expect(socket.joinStates[socket.joinStates.length - 1]).toEqual({
      epoch: EPOCH_A,
      last: 0,
    });
    expect(socket.confirms).toEqual([]);
    release();
    await settle();
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    await socket.joinChannel();
    expect(socket.joinStates[socket.joinStates.length - 1]).toEqual({
      epoch: EPOCH_A,
      last: 1,
    });
  });

  // Fails without the code: each listed frame's handler clears the stale timer
  // that the roster of the same answer armed.
  it("keeps the dApp-left timer armed through listed frames, and a live frame clears it", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    mockRoster = [];
    const first = await frame(pairing, { epoch: EPOCH_A, number: 1 });
    const second = await frame(pairing, { epoch: EPOCH_A, number: 2 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [first, second],
    });
    await settle();
    expect(storedRecvSeq(pairing.session.id)).toBe(3);
    expect(service["dappLeaveTimers"].has(pairing.session.id)).toBe(true);
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 3 }));
    expect(service["dappLeaveTimers"].has(pairing.session.id)).toBe(false);
  });

  it("takes a listed frame as proof that the dApp was there within the last five minutes", async () => {
    const now = Date.now();
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const id = pairing.session.id;
    pairing.session.createdAt = now - 2 * 24 * 60 * 60_000;
    pairing.session.dappSeenAt = now - 23 * 60 * 60_000;
    mockRoster = [];

    await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [await frame(pairing, { epoch: EPOCH_A, number: 1 })],
    });
    await settle();

    const seenAt = SessionStore.get(id)?.dappSeenAt ?? 0;
    expect(seenAt).toBeGreaterThanOrEqual(now - 5 * 60_000);
    expect(seenAt).toBeLessThanOrEqual(Date.now() - 5 * 60_000);
  });

  it("does not take a listed frame as a sign of life after a day", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const id = pairing.session.id;
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const conn = service["connections"].get(id);
    if (!conn) throw new Error("expected a connection");
    conn.dappSeenAt = Date.now() - 24 * 60 * 60_000;

    socket.handlers.onMessage(
      await frame(pairing, { epoch: EPOCH_A, number: 1 }),
      true,
    );
    await settle();
    // The join is not through yet, so nothing can be ended over it.
    expect(SessionStore.get(id)).not.toBeNull();
    socket.handlers.onReconnected(["dapp"]);
    await settle();

    expect(SessionStore.get(id)).toBeNull();
  });

  // Fails without the code: the rebuild uses the copy read at loop start, so
  // the frame saved since then opens a second time and the send number repeats.
  it("rebuilds from the stored record: counters, last and send number (points 3, 4)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const other = await makePairing();
    SessionStore.save(other.session);
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const id = pairing.session.id;
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    expect(storedRecvSeq(id)).toBe(2);

    const second = await frame(pairing, { epoch: EPOCH_A, number: 2 });
    const decrypt = jest.spyOn(KeyExchange.prototype, "decryptMessage");
    // A save lands between the loop's read and the rebuild: the old connection
    // opens frame 2 and seals one message, then is dropped like a dead socket.
    service["resumeLiveConnection"] = async (conn) => {
      if (conn.channelId !== id) return true;
      socket.handlers.onMessage(second);
      await settle();
      decrypt.mockClear();
      await service["sendEncrypted"](id, { type: MessageType.PING });
      conn.socketClient.disconnect();
      service["connections"].delete(id);
      return false;
    };
    mockRelayAnswer = { redelivery: ACK_A(1), list: [second] };
    await service.reconnectAll();
    await settle();

    const rebuilt = service["connections"].get(id);
    expect(rebuilt?.delivery).toMatchObject({ epoch: EPOCH_A, last: 2 });
    expect(decrypt).not.toHaveBeenCalled();
    expect(mockSockets.length).toBeGreaterThanOrEqual(3);

    await service["sendEncrypted"](id, { type: MessageType.PING });
    const sentBefore = socket.sent[0]?.message;
    const sentAfter = mockSockets.find((m) => m !== socket && m.sent.length > 0)
      ?.sent[0]?.message;
    if (typeof sentBefore !== "string" || typeof sentAfter !== "string") {
      throw new Error("expected two sealed frames");
    }
    // The dApp opens both in order, which only works when no number repeated.
    await expect(pairing.dapp.decryptMessage(sentBefore)).resolves.toContain(
      "ping",
    );
    await expect(pairing.dapp.decryptMessage(sentAfter)).resolves.toContain(
      "ping",
    );
  });

  // Fails without the code: the duplicate's confirmation carries the filter's
  // last, so it confirms frame 2 while frame 2's write is still awaiting.
  it("confirms only the wire number when a duplicate arrives during a save (A)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    const conn = service["connections"].get(pairing.session.id);
    if (!conn) throw new Error("expected a connection");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const kex = conn.keyExchange;
    const exportOriginal = kex.exportPersisted.bind(kex);
    kex.exportPersisted = async () => {
      await gate;
      return exportOriginal();
    };
    const second = await frame(pairing, { epoch: EPOCH_A, number: 2 });
    socket.handlers.onMessage(second);
    await settle(3);
    // The message queue is serial, so the filter is driven directly to model a
    // duplicate reaching it while frame 2's write is still awaiting.
    await service["handleRelayMessage"](pairing.session.id, second);
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    release();
    await settle();
    expect(socket.confirms.map((c) => c.through)).toEqual([1, 2]);
  });

  // Fails without the code: a failed open waits for a write, or is not
  // confirmed, or writes a record of its own.
  it("confirms a failed open at once and writes nothing (A)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const writesBefore = storage.writes.length;
    socket.handlers.onMessage(garbage(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    expect(storage.writes.length).toBe(writesBefore);
  });

  // Fails without the code: the dropped connection's checkpoint, still
  // awaiting its export, lands after the rebuild and moves storage under it.
  it("lets a dropped connection's pending checkpoint write nothing (B1)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const id = pairing.session.id;
    socket.handlers.onMessage(await frame(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    service["resumeLiveConnection"] = async (conn) => {
      const kex = conn.keyExchange;
      const exportOriginal = kex.exportPersisted.bind(kex);
      kex.exportPersisted = async () => {
        await gate;
        return exportOriginal();
      };
      socket.handlers.onMessage(
        await frame(pairing, { epoch: EPOCH_A, number: 2 }),
      );
      await settle(3);
      conn.socketClient.disconnect();
      service["connections"].delete(id);
      return false;
    };
    mockRelayAnswer = { redelivery: ACK_A(1), list: [] };
    await service.reconnectAll();
    await settle();
    const writesAfterRebuild = storage.writes.length;
    const rebuilt = service["connections"].get(id);
    release();
    await settle();
    expect(storage.writes.length).toBe(writesAfterRebuild);
    expect(storedRecvSeq(id)).toBe(2);
    expect(SessionStore.get(id)?.delivery).toEqual({ epoch: EPOCH_A, last: 1 });
    expect(rebuilt?.delivery).toMatchObject({ epoch: EPOCH_A, last: 1 });
  });

  // Fails without the code: a record that is gone is rebuilt from the stale
  // copy and joins the relay again.
  it("skips a session whose record is gone at the re-read (B2)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const id = pairing.session.id;
    service["resumeLiveConnection"] = (conn) => {
      conn.socketClient.disconnect();
      service["connections"].delete(id);
      SessionStore.remove(id);
      return Promise.resolve(false);
    };
    const socketsBefore = mockSockets.length;
    await service.reconnectAll();
    await settle();
    expect(mockSockets.length).toBe(socketsBefore);
    expect(service["connections"].has(id)).toBe(false);
  });

  // Fails without the code: the live frame is queued first, marks last 2, and
  // the list frame 1 is then discarded as a repeat without ever being handled.
  it("queues a first pairing's deferred list ahead of a live numbered frame (point 6)", async () => {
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
    const uri = `qrlconnect://?${new URLSearchParams({ q: base45Encode(blob) }).toString()}`;
    const channelId = cidToString(cid);
    const numbered = (n: number): RelayMessage => ({
      id: channelId,
      clientType: "dapp",
      message: { type: "key_handshake_SYNACK" },
      deliveryEpoch: EPOCH_A,
      deliveryNumber: n,
    });
    mockChannelPublicKey = toBase64(pk);
    mockRelayAnswer = { redelivery: ACK_A(0), list: [numbered(1)] };
    mockAfterJoin = (handlers) => {
      handlers.onMessage(numbered(2));
    };
    const service = new DAppConnectService();
    services.push(service);
    const order: Array<number | undefined> = [];
    const original = service["handleRelayMessage"].bind(service);
    service["handleRelayMessage"] = (id, data) => {
      order.push(data.deliveryNumber);
      return original(id, data);
    };
    await service.handleConnectionURI(uri);
    await settle();
    expect(order).toEqual([1, 2]);
  });

  // Fails without the code: the list is handled and confirmed inside the
  // acknowledgement before it is validated.
  it("queues and confirms nothing from a list that fails validation (point 7)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const good = await frame(pairing, { epoch: EPOCH_A, number: 1 });
    const bad: RelayMessage = {
      id: "another-channel",
      clientType: "dapp",
      message: "x",
      deliveryEpoch: EPOCH_A,
      deliveryNumber: 2,
    };
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [good, bad],
    });
    await settle();
    expect(service["connections"].has(pairing.session.id)).toBe(false);
    expect(socket.confirms).toEqual([]);
    expect(storedRecvSeq(pairing.session.id)).toBe(1);
  });

  // Fails without the code: the stale count of 1 plus a relisted copy ends the
  // session.
  it("clears the failure count when the relay abandons the connection (point 8)", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    socket.handlers.onMessage(garbage(pairing, { epoch: EPOCH_A, number: 1 }));
    await settle();
    expect(service["decryptFailures"].get(pairing.session.id)).toBe(1);
    socket.handlers.onRejoinAbandoned?.();
    expect(service["decryptFailures"].has(pairing.session.id)).toBe(false);
  });
});

describe("relay redelivery: frames bound to their connection", () => {
  /** Hold the old connection's queue until the returned function is called. */
  function holdQueue(conn: { messageQueue: Promise<void> }): () => void {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    conn.messageQueue = conn.messageQueue.then(() => gate);
    return release;
  }

  async function paired(stamped: boolean) {
    const pairing = await makePairing(
      stamped ? { epoch: EPOCH_A, last: 0 } : undefined,
    );
    const answer = stamped ? ACK_A(0) : null;
    const started = await reconnect(pairing, { redelivery: answer, list: [] });
    const id = pairing.session.id;
    const stamp = (n: number) => (stamped ? { epoch: EPOCH_A, number: n } : undefined);
    started.socket.handlers.onMessage(await frame(pairing, stamp(1)));
    await settle();
    expect(storedRecvSeq(id)).toBe(2);
    const dispatched: number[] = [];
    const dispatch = started.service["handleDecryptedMessage"].bind(started.service);
    started.service["handleDecryptedMessage"] = (channel, message) => {
      dispatched.push(dispatched.length + 1);
      return dispatch(channel, message);
    };
    return { pairing, id, stamp, dispatched, answer, ...started };
  }

  /** Drop the live connection the way resumeLiveConnection does. */
  function dropOnReconnect(
    service: DAppConnectService,
    id: string,
    afterDrop: () => Promise<void> | void,
  ): void {
    service["resumeLiveConnection"] = async (conn) => {
      conn.socketClient.disconnect();
      service["connections"].delete(id);
      await afterDrop();
      return false;
    };
  }

  // Fails without the code: queued frame 3 runs on the rebuilt connection before
  // its join, fails the open, marks last 3, and the next claim releases 2 and 3.
  it("drops queued numbered frames of a replaced connection and opens the listed ones in order (A, case 2)", async () => {
    const t = await paired(true);
    const old = t.service["connections"].get(t.id);
    if (!old) throw new Error("expected a connection");
    const second = await frame(t.pairing, t.stamp(2));
    const third = await frame(t.pairing, t.stamp(3));
    const release1 = holdQueue(old);
    t.socket.handlers.onMessage(second);
    const release2 = holdQueue(old);
    t.socket.handlers.onMessage(third);
    dropOnReconnect(t.service, t.id, async () => {
      // Frame 2 runs in the gap, with no connection registered.
      release1();
      await settle(3);
    });
    mockRelayAnswer = { redelivery: ACK_A(1), list: [] };
    await t.service.reconnectAll();
    await settle();
    const rebuiltSocket = mockSockets[mockSockets.length - 1];
    if (!rebuiltSocket) throw new Error("expected a rebuilt socket");
    const confirmsBefore = rebuiltSocket.confirms.length;
    // Frame 3 runs now, after the rebuilt connection is registered.
    release2();
    await settle();
    expect(storedRecvSeq(t.id)).toBe(2);
    expect(t.service["decryptFailures"].get(t.id)).toBeUndefined();
    expect(t.service["connections"].get(t.id)?.delivery.last).toBe(1);
    expect(rebuiltSocket.confirms.length).toBe(confirmsBefore);
    // The next join lists both; they open in order and are dispatched once.
    mockRelayAnswer = { redelivery: ACK_A(1), list: [second, third] };
    await rebuiltSocket.joinChannel();
    await settle();
    expect(rebuiltSocket.joinStates[rebuiltSocket.joinStates.length - 1]).toEqual({
      epoch: EPOCH_A,
      last: 1,
    });
    expect(storedRecvSeq(t.id)).toBe(4);
    expect(t.service["decryptFailures"].get(t.id)).toBeUndefined();
    expect(t.dispatched).toHaveLength(2);
  });

  // Fails without the code: the queued copy and the listed copy both pass the
  // filter, and the second open fails and counts a failure.
  it("opens once when a queued copy and a listed copy meet (A, case 1)", async () => {
    const t = await paired(true);
    const old = t.service["connections"].get(t.id);
    if (!old) throw new Error("expected a connection");
    const second = await frame(t.pairing, t.stamp(2));
    const release = holdQueue(old);
    t.socket.handlers.onMessage(second);
    dropOnReconnect(t.service, t.id, () => undefined);
    mockRelayAnswer = { redelivery: ACK_A(1), list: [second] };
    // Both start in the same turn: the listed copy as the join answer is
    // applied, the queued copy as the old queue is released.
    mockAfterJoin = () => {
      release();
    };
    await t.service.reconnectAll();
    await settle();
    expect(storedRecvSeq(t.id)).toBe(3);
    expect(t.service["decryptFailures"].get(t.id)).toBeUndefined();
    expect(t.dispatched).toHaveLength(1);
  });

  // Fails without the code (or with the old drop): a frame queued on the replaced
  // connection is lost although the relay will not list it again.
  it.each([
    ["the relay restarted (new epoch)", { redelivery: { epoch: EPOCH_B, through: 0 }, list: [] }],
    ["the entry expired at the relay (same epoch, empty list)", { redelivery: ACK_A(1), list: [] }],
    ["the answer has no redelivery", { redelivery: null, list: [] }],
  ])("opens a queued frame of a replaced connection when %s", async (_label, answer) => {
    const t = await paired(true);
    const old = t.service["connections"].get(t.id);
    if (!old) throw new Error("expected a connection");
    const second = await frame(t.pairing, t.stamp(2));
    const release = holdQueue(old);
    t.socket.handlers.onMessage(second);
    dropOnReconnect(t.service, t.id, () => undefined);
    mockRelayAnswer = answer;
    await t.service.reconnectAll();
    await settle();
    release();
    await settle();
    expect(storedRecvSeq(t.id)).toBe(3);
    expect(t.dispatched).toHaveLength(1);
    expect(t.service["decryptFailures"].get(t.id)).toBeUndefined();
  });

  // Fails without the code: the other handler opens a repeat of the same frame.
  it("opens once when the listed copy arrives behind the queued copy (A, other order)", async () => {
    const t = await paired(true);
    const old = t.service["connections"].get(t.id);
    if (!old) throw new Error("expected a connection");
    const second = await frame(t.pairing, t.stamp(2));
    const release = holdQueue(old);
    t.socket.handlers.onMessage(second);
    dropOnReconnect(t.service, t.id, () => undefined);
    mockRelayAnswer = { redelivery: ACK_A(1), list: [] };
    mockAfterJoin = (handlers) => {
      release();
      handlers.onMessage(second, true);
    };
    await t.service.reconnectAll();
    await settle();
    expect(storedRecvSeq(t.id)).toBe(3);
    expect(t.service["decryptFailures"].get(t.id)).toBeUndefined();
    expect(t.dispatched).toHaveLength(1);
  });

  // Fails without the code: both handlers passed the filter before either marked,
  // and the second open fails and counts a failure.
  it("never opens a frame twice when two handlers pass the filter together (c)", async () => {
    const t = await paired(true);
    const second = await frame(t.pairing, t.stamp(2));
    await Promise.all([
      t.service["handleRelayMessage"](t.id, second),
      t.service["handleRelayMessage"](t.id, second),
    ]);
    expect(storedRecvSeq(t.id)).toBe(3);
    expect(t.service["decryptFailures"].get(t.id)).toBeUndefined();
    expect(t.dispatched).toHaveLength(1);
  });

  // Fails without the code: a foreign handshake frame or consume-only item
  // moves the state of the connection that did not receive it.
  it("changes nothing for a foreign consume-only item and a foreign handshake frame", async () => {
    const t = await paired(true);
    const old = t.service["connections"].get(t.id);
    if (!old) throw new Error("expected a connection");
    const release = holdQueue(old);
    t.socket.handlers.onMessage({
      id: t.id,
      clientType: "dapp",
      message: [1],
      deliveryEpoch: EPOCH_A,
      deliveryNumber: 2,
    });
    t.socket.handlers.onMessage({
      id: t.id,
      clientType: "dapp",
      message: { type: "key_handshake_SYNACK" },
      deliveryEpoch: EPOCH_A,
      deliveryNumber: 3,
    });
    dropOnReconnect(t.service, t.id, () => undefined);
    mockRelayAnswer = { redelivery: ACK_A(1), list: [] };
    await t.service.reconnectAll();
    await settle();
    const rebuiltSocket = mockSockets[mockSockets.length - 1];
    release();
    await settle();
    expect(t.service["connections"].get(t.id)?.delivery).toMatchObject({
      last: 1,
      durable: 1,
    });
    expect(rebuiltSocket?.confirms).toEqual([]);
  });

  // Fails without the code: the stale count of 1 plus the listed copy ends the
  // session. Uses the real resumeLiveConnection.
  it("clears the failure count when resumeLiveConnection drops a connection for a rebuild", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket, disconnected } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const id = pairing.session.id;
    const bad = garbage(pairing, { epoch: EPOCH_A, number: 1 });
    socket.handlers.onMessage(bad);
    await settle();
    expect(service["decryptFailures"].get(id)).toBe(1);
    socket.connected = false;
    socket.reconnectable = false;
    mockRelayAnswer = { redelivery: ACK_A(0), list: [bad] };
    await service.reconnectAll();
    await settle();
    expect(disconnected).toEqual([]);
    expect(service["connections"].has(id)).toBe(true);
    expect(service["decryptFailures"].get(id)).toBe(1);
  });

  // Pins dev: an unnumbered frame is looked up by channel id when it runs, so a
  // frame queued behind a slow handler is opened by the rebuilt connection.
  it("an unnumbered queued frame is handled by the rebuilt connection, as on dev (A, legacy)", async () => {
    const t = await paired(false);
    const old = t.service["connections"].get(t.id);
    if (!old) throw new Error("expected a connection");
    const second = await frame(t.pairing, undefined);
    const release = holdQueue(old);
    t.socket.handlers.onMessage(second);
    dropOnReconnect(t.service, t.id, () => undefined);
    mockRelayAnswer = { redelivery: null, list: [] };
    await t.service.reconnectAll();
    await settle();
    release();
    await settle();
    expect(storedRecvSeq(t.id)).toBe(3);
    expect(t.dispatched).toHaveLength(1);
  });

  // Pins dev: an unnumbered frame that runs in the gap is skipped.
  it("an unnumbered queued frame that runs in the gap is skipped, as on dev (A, legacy)", async () => {
    const t = await paired(false);
    const old = t.service["connections"].get(t.id);
    if (!old) throw new Error("expected a connection");
    const second = await frame(t.pairing, undefined);
    const release = holdQueue(old);
    t.socket.handlers.onMessage(second);
    dropOnReconnect(t.service, t.id, async () => {
      release();
      await settle(3);
    });
    mockRelayAnswer = { redelivery: null, list: [] };
    await t.service.reconnectAll();
    await settle();
    expect(storedRecvSeq(t.id)).toBe(2);
    expect(t.dispatched).toHaveLength(0);
  });
});

describe("relay redelivery: unusable bodies consume their number", () => {
  const unusable = (
    pairing: Pairing,
    number: number | undefined,
  ): RelayMessage => ({
    id: pairing.session.id,
    clientType: "dapp",
    // An array body: the relay accepts and numbers it, the wallet can never open it.
    message: [1, 2, 3],
    ...(number === undefined
      ? {}
      : { deliveryEpoch: EPOCH_A, deliveryNumber: number }),
  });

  // Fails without the code: the list fails validation, so the join fails and the
  // good frame behind the bad one is never delivered.
  it("joins with a list [unusable N, good N+1], confirms N and opens N+1", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const good = await frame(pairing, { epoch: EPOCH_A, number: 2 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [unusable(pairing, 1), good],
    });
    await settle();
    expect(service["connections"].has(pairing.session.id)).toBe(true);
    expect(socket.confirms.map((c) => c.through)).toEqual([1, 2]);
    expect(storedRecvSeq(pairing.session.id)).toBe(2);
    expect(service["decryptFailures"].get(pairing.session.id)).toBeUndefined();
  });

  // Fails without the code: a live numbered unusable body is dropped before the
  // queue, never confirmed, and listed again at every join.
  it("consumes and confirms a live numbered unusable body; the next claim covers it", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const writes = storage.writes.length;
    socket.handlers.onMessage(unusable(pairing, 1));
    await settle();
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    expect(storage.writes.length).toBe(writes);
    expect(service["decryptFailures"].get(pairing.session.id)).toBeUndefined();
    await socket.joinChannel();
    expect(socket.joinStates[socket.joinStates.length - 1]).toEqual({
      epoch: EPOCH_A,
      last: 1,
    });
  });

  // Reaches the handler and changes nothing: a stamp of another epoch is not
  // tracked, so no mark, no wire value, no confirmation.
  it("leaves the state alone for a consume-only item stamped with another epoch", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    const reached: Array<number | undefined> = [];
    const original = service["handleRelayMessage"].bind(service);
    service["handleRelayMessage"] = (id, data, origin) => {
      reached.push(data.deliveryNumber);
      return original(id, data, origin);
    };
    socket.handlers.onMessage({
      ...unusable(pairing, 4),
      deliveryEpoch: EPOCH_B,
    });
    await settle();
    expect(reached).toEqual([4]);
    const conn = service["connections"].get(pairing.session.id);
    expect(conn?.delivery).toMatchObject({ last: 0, durable: 0 });
    expect(socket.confirms).toEqual([]);
  });

  // Fails without the code: the validators disagree, the frame is consumed
  // live and fails every join in a list.
  it("consumes an oversized numbered string live and in a list", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const huge = "x".repeat(256 * 1024 + 1);
    const big = (n: number): RelayMessage => ({
      id: pairing.session.id,
      clientType: "dapp",
      message: huge,
      deliveryEpoch: EPOCH_A,
      deliveryNumber: n,
    });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [big(1)],
    });
    await settle();
    expect(service["connections"].has(pairing.session.id)).toBe(true);
    expect(socket.confirms.map((c) => c.through)).toEqual([1]);
    socket.handlers.onMessage(big(2));
    await settle();
    expect(socket.confirms.map((c) => c.through)).toEqual([1, 2]);
  });

  // Pins dev: a numbered entry without any body is no consume-only item, so
  // the list fails the join.
  it("fails the join for a numbered list entry without a message", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const noBody: RelayMessage = {
      id: pairing.session.id,
      clientType: "dapp",
      message: "x",
      deliveryEpoch: EPOCH_A,
      deliveryNumber: 1,
    };
    Reflect.deleteProperty(noBody, "message");
    const failed = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [noBody],
    });
    expect(failed.service["connections"].has(pairing.session.id)).toBe(false);
  });

  // Fails without the code: a live consume-only frame clears the timer that a
  // frame the wallet never opened has no business clearing.
  it("leaves the dApp-left timer armed for a live consume-only frame", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    mockRoster = [];
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    expect(service["dappLeaveTimers"].has(pairing.session.id)).toBe(true);
    socket.handlers.onMessage(unusable(pairing, 1));
    await settle();
    expect(service["dappLeaveTimers"].has(pairing.session.id)).toBe(true);
  });

  // Pins dev: an unnumbered unusable body live is dropped, in a list the join fails.
  it("handles an unnumbered unusable body as on dev: dropped live, join fails in a list", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 0 });
    const { service, socket } = await reconnect(pairing, {
      redelivery: ACK_A(0),
      list: [],
    });
    socket.handlers.onMessage(unusable(pairing, undefined));
    await settle();
    expect(socket.confirms).toEqual([]);
    expect(service["connections"].get(pairing.session.id)?.delivery.last).toBe(0);

    const other = await makePairing({ epoch: EPOCH_A, last: 0 });
    const failed = await reconnect(other, {
      redelivery: ACK_A(0),
      list: [unusable(other, undefined)],
    });
    expect(failed.service["connections"].has(other.session.id)).toBe(false);
  });
});

describe("stored delivery state (C9)", () => {
  const readBack = (id: string) => SessionStore.get(id)?.delivery;

  // Fails without the code: the field is dropped on read or write.
  it("round trips the field", async () => {
    const pairing = await makePairing({ epoch: EPOCH_A, last: 41 });
    SessionStore.save(pairing.session);
    expect(readBack(pairing.session.id)).toEqual({ epoch: EPOCH_A, last: 41 });
    expect(SessionStore.get(pairing.session.id)?.version).toBe(4);
    SessionStore.updateStatus(pairing.session.id, SessionStatus.RECONNECTING);
    expect(readBack(pairing.session.id)).toEqual({ epoch: EPOCH_A, last: 41 });
  });

  // Fails without the code: a record written before the field breaks or gains one.
  it("reads a record without the field as absent", async () => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    expect(readBack(pairing.session.id)).toBeUndefined();
    expect(SessionStore.get(pairing.session.id)).not.toBeNull();
  });

  // Fails without the code: an invalid value is trusted and filters live frames.
  it.each([
    [{ epoch: "bad epoch!", last: 1 }],
    [{ epoch: EPOCH_A, last: -1 }],
    [{ epoch: EPOCH_A, last: 1.5 }],
    [{ epoch: EPOCH_A, last: 2 ** 49 }],
    [{ epoch: "", last: 0 }],
    [{ epoch: EPOCH_A }],
    ["text"],
    [null],
  ])("reads an invalid value as absent: %j", async (value) => {
    const pairing = await makePairing();
    SessionStore.save(pairing.session);
    const key = Array.from(storage.values.keys())[0] ?? "";
    const records: unknown = JSON.parse(storage.values.get(key) ?? "[]");
    if (!isArray(records)) throw new Error("expected a record array");
    for (const record of records) {
      if (isRecord(record)) record["delivery"] = value;
    }
    storage.values.set(key, JSON.stringify(records));
    expect(SessionStore.get(pairing.session.id)).not.toBeNull();
    expect(readBack(pairing.session.id)).toBeUndefined();
  });
});
