/**
 * Two open tabs of the web wallet: one holds the pairings, the other asks it.
 * Both services share one storage, one lock manager and one relay, as two tabs
 * of a browser do.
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
import type { ListedSession, RelayMessage } from "../types";

const mockAccount = `Q${"1".repeat(128)}`;

interface MockHandlers {
  onMessage: (data: RelayMessage, fromList?: boolean) => void;
  onParticipantsChanged: (data: { event: string; clientType?: string }) => void;
}
interface MockSocket {
  handlers: MockHandlers;
  channelId: string | null;
  open: boolean;
  closed: boolean;
  /** The line is cut and the socket waits for its next try. */
  waiting: boolean;
  /** How often it was told not to wait. */
  hurried: number;
}
const mockSockets: MockSocket[] = [];
const mockRelay = {
  /** The channels whose dApp is there. */
  present: new Set<string>(),
  /** The public key each dApp left at the relay. */
  keys: new Map<string, string>(),
  /** Channels where the relay still holds the socket of a wallet page that is gone. */
  taken: new Set<string>(),
  /** How long it takes to answer, for single channels. */
  delays: new Map<string, number>(),
};

jest.mock("../SocketClient", () => {
  class MockSocketNotConnectedError extends Error {}
  return {
    SocketNotConnectedError: MockSocketNotConnectedError,
    RelayChannelNotJoinedError: class extends MockSocketNotConnectedError {},
    SocketClient: class {
      handlers: MockHandlers;
      channelId: string | null = null;
      open = true;
      closed = false;
      waiting = false;
      hurried = 0;
      constructor(_url: string, handlers: MockHandlers) {
        this.handlers = handlers;
        mockSockets.push(this);
      }
      isConnected(): boolean {
        return this.open && !this.waiting;
      }
      isJoined(): boolean {
        return this.isConnected();
      }
      willReconnect(): boolean {
        return this.open;
      }
      probe(): Promise<boolean> {
        return Promise.resolve(this.isConnected());
      }
      reconnectNow(): void {
        this.hurried++;
      }
      connect(): Promise<void> {
        return Promise.resolve();
      }
      async joinChannel(channelId: string): Promise<unknown> {
        this.channelId = channelId;
        const delay = mockRelay.delays.get(channelId);
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        if (mockRelay.taken.has(channelId)) {
          throw new Error("A wallet participant is already connected");
        }
        return {
          bufferedMessages: [],
          channelPublicKey: mockRelay.keys.get(channelId) ?? null,
          terminated: false,
          participants: mockRelay.present.has(channelId) ? ["dapp"] : [],
          redelivery: null,
        };
      }
      confirmDelivery(): boolean {
        return false;
      }
      sendMessage(): Promise<void> {
        return Promise.resolve();
      }
      leaveChannel(): Promise<boolean> {
        return Promise.resolve(true);
      }
      closeChannel(): Promise<boolean> {
        this.closed = true;
        return Promise.resolve(true);
      }
      disconnect(): void {
        this.open = false;
      }
    },
  };
});

jest.mock("@/stores/store", () => ({
  store: {
    qrlStore: {
      activeAccount: { accountAddress: `Q${"1".repeat(128)}` },
      dappSessionNetworkError: () => null,
      qrlInstance: {
        currentProvider: { request: jest.fn(() => Promise.resolve("0x539")) },
      },
    },
  },
}));

jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => false,
  parseExternalHttpUrl: (value: string) => value,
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
} from "../PQCrypto";
import { base45Encode } from "../base45";
import { cidToString, computeFingerprint } from "../qrUri";
import { SessionStore } from "../SessionStore";
import { type DAppSession, MessageType, SessionStatus } from "../types";
import { profileStorageKey } from "@/config/runtimeProfile";

const TABS = profileStorageKey("qrlconnect:tabs");

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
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
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

/** One lock for all tabs, with a queue for those who wait. */
class FakeLockManager {
  private held = false;
  private readonly queue: (() => void)[] = [];

  async request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: { name: string } | null) => void | Promise<void>,
  ): Promise<void> {
    if (this.held && options.ifAvailable) return callback(null);
    if (this.held) {
      await new Promise<void>((resolve, reject) => {
        this.queue.push(resolve);
        options.signal?.addEventListener("abort", () => {
          // The signal also fires after the lock was granted.
          const place = this.queue.indexOf(resolve);
          if (place >= 0) this.queue.splice(place, 1);
          reject(new Error("The wait is over"));
        });
      });
    }
    this.held = true;
    try {
      await callback({ name });
    } finally {
      this.held = false;
      this.queue.shift()?.();
    }
  }
}

/** Reaches every other channel of the same name, in a later task. */
class FakeBroadcastChannel extends EventTarget {
  static readonly open = new Set<FakeBroadcastChannel>();
  static posted: unknown[] = [];

  constructor(readonly name: string) {
    super();
    FakeBroadcastChannel.open.add(this);
  }
  postMessage(data: unknown): void {
    FakeBroadcastChannel.posted.push(data);
    setTimeout(() => {
      for (const other of FakeBroadcastChannel.open) {
        if (other === this || other.name !== this.name) continue;
        other.dispatchEvent(Object.assign(new Event("message"), { data }));
      }
    }, 0);
  }
  close(): void {
    FakeBroadcastChannel.open.delete(this);
  }
}
const openTabChannels = (): number =>
  [...FakeBroadcastChannel.open].filter(({ name }) => name === TABS).length;

const originals = (
  ["window", "document", "localStorage", "navigator"] as const
).map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);
const setGlobal = (name: string, value: unknown): void => {
  Object.defineProperty(globalThis, name, { configurable: true, value });
};

interface Tab {
  service: DAppConnectService;
  listed: () => ListedSession[];
  changes: number;
  /** Channels whose approvals the page was told to close. */
  ended: string[];
  approvalOpen: boolean;
}
let tabs: Tab[] = [];
let waits: jest.SpiedFunction<typeof AbortSignal.timeout>;
let errors: jest.SpiedFunction<typeof console.error>;

function openTab(): Tab {
  const service = new DAppConnectService();
  const tab: Tab = {
    service,
    listed: () => service.getActiveSessions(),
    changes: 0,
    ended: [],
    approvalOpen: false,
  };
  service.setHandlers({
    onSessionsChanged: () => {
      tab.changes++;
    },
    onPendingRequest: () => undefined,
    onSessionConnected: () => undefined,
    onSessionDisconnected: (id) => {
      tab.ended.push(id);
    },
    hasPendingApprovalsForChannel: () => tab.approvalOpen,
  });
  tabs.push(tab);
  return tab;
}

const live = (tab: Tab): string[] => [...tab.service["connections"].keys()];
const socketOf = (tab: Tab, channelId: string): MockSocket => {
  const client: unknown =
    tab.service["connections"].get(channelId)?.socketClient;
  const socket = mockSockets.find((candidate) => candidate === client);
  if (!socket) throw new Error("Expected a live connection");
  return socket;
};

async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (done()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for the tabs");
}
/** Long enough for a message to another tab and its answer. */
const aMoment = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 60));

interface Pairing {
  session: DAppSession;
  dapp: KeyExchange;
}

async function storePairing(): Promise<Pairing> {
  const random = (size: number): Uint8Array =>
    globalThis.crypto.getRandomValues(new Uint8Array(size));
  const cid = random(16);
  const shared = {
    cid,
    key: await importRawAeadKey(random(32)),
    htx: random(32),
    sendSeq: 1,
    recvSeq: 1,
  };
  const wallet: Session = {
    ...shared,
    sendDir: DIR_WALLET_TX,
    recvDir: DIR_DAPP_TX,
  };
  const dapp: Session = {
    ...shared,
    sendDir: DIR_DAPP_TX,
    recvDir: DIR_WALLET_TX,
  };
  const keyExchange = await new KeyExchange(wallet).exportPersisted();
  if (!keyExchange) throw new Error("Expected keys to store");
  const session: DAppSession = {
    version: 4,
    id: cidToString(cid),
    dappInfo: { name: "Tab dApp", url: "https://dapp.example/", chainId: "0x1" },
    originatorInfoReceived: true,
    accountAuthorized: true,
    connectedAccount: mockAccount,
    keyExchange,
    relayUrl: "https://relay.example",
    status: SessionStatus.CONNECTED,
    createdAt: Date.now(),
    lastActivity: Date.now(),
  };
  SessionStore.save(session);
  return { session, dapp: new KeyExchange(dapp) };
}

/** A new dApp that shows its code. */
async function newCode(): Promise<{ id: string; uri: string }> {
  const cid = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const cap = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const { pk } = kemKeygen();
  const blob = Uint8Array.from([
    ...[0x50, 0x51, 0x50, 0x33],
    ...cid,
    ...(await computeFingerprint(cid, pk, cap)),
    ...cap,
  ]);
  const id = cidToString(cid);
  mockRelay.keys.set(id, toBase64(pk));
  mockRelay.present.add(id);
  const query = new URLSearchParams({ q: base45Encode(blob) });
  return { id, uri: `qrlconnect://?${query.toString()}` };
}

beforeEach(() => {
  setGlobal("localStorage", new MemoryStorage());
  setGlobal("navigator", { locks: new FakeLockManager() });
  setGlobal(
    "window",
    Object.assign(new EventTarget(), { BroadcastChannel: FakeBroadcastChannel }),
  );
  setGlobal(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible" }),
  );
  mockSockets.length = 0;
  mockRelay.present.clear();
  mockRelay.keys.clear();
  mockRelay.taken.clear();
  mockRelay.delays.clear();
  FakeBroadcastChannel.posted = [];
  tabs = [];
  jest.spyOn(console, "log").mockImplementation(() => undefined);
  errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
  // The wait for another tab, thirty times shorter.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  waits = jest
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => timeout(ms / 30));
});

afterEach(async () => {
  jest.useRealTimers();
  await Promise.all(tabs.map(({ service }) => service.disconnectAll()));
  for (const { service } of tabs) service.dispose();
  expect(openTabChannels()).toBe(0);
  jest.restoreAllMocks();
});

afterAll(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe("pairing in a second wallet tab", () => {
  it("takes the pairings along whose dApps are away, with their message numbers", async () => {
    const { session, dapp } = await storePairing();
    mockRelay.present.add(session.id);
    const first = openTab();
    await first.service.reconnectAll();
    const says = async (socket: MockSocket, method: string): Promise<void> => {
      socket.handlers.onMessage({
        id: session.id,
        clientType: "dapp",
        message: await dapp.encryptMessage(
          JSON.stringify({
            type: MessageType.JSONRPC,
            jsonrpc: "2.0",
            id: method,
            method,
            params: [],
          }),
        ),
      });
    };
    const received = (): number | undefined =>
      SessionStore.get(session.id)?.keyExchange.recvSeq;
    const oldSocket = socketOf(first, session.id);
    await says(oldSocket, "qrl_accounts");
    await until(() => received() === 2);
    mockRelay.present.delete(session.id);
    oldSocket.handlers.onParticipantsChanged({
      event: "leave",
      clientType: "dapp",
    });

    const second = openTab();
    const code = await newCode();
    await expect(second.service.handleConnectionURI(code.uri)).resolves.toEqual({
      success: true,
    });

    await until(() => live(second).length === 2);
    expect(live(second)).toEqual([code.id, session.id]);
    expect(live(first)).toEqual([]);
    expect(first.service["dappLeaveTimers"].size).toBe(0);
    expect(oldSocket.open).toBe(false);
    // Nothing was ended: the relay keeps the channel, and no page is told.
    expect(oldSocket.closed).toBe(false);
    expect(first.ended).toEqual([]);

    await says(socketOf(second, session.id), "qrl_chainId");
    await until(() => received() === 3);
  });

  it("takes the pairings along even when the new dApp cannot be paired", async () => {
    const { session } = await storePairing();
    await openTab().service.reconnectAll();
    const second = openTab();
    const code = await newCode();
    mockRelay.keys.delete(code.id);

    const result = await second.service.handleConnectionURI(code.uri);

    expect(result.success).toBe(false);
    await until(() => live(second).includes(session.id));
  });

  it.each<[string, (tab: Tab, id: string) => void]>([
    [
      "its dApp is there",
      (tab, id) => {
        socketOf(tab, id).handlers.onParticipantsChanged({
          event: "join",
          clientType: "dapp",
        });
      },
    ],
    [
      "nobody knows yet where its dApp is",
      (tab, id) => {
        const conn = tab.service["connections"].get(id);
        if (conn) conn.dappPlace = null;
      },
    ],
    [
      "an approval is open",
      (tab) => {
        tab.approvalOpen = true;
      },
    ],
    [
      "an answer still waits for the relay",
      (tab, id) => {
        tab.service["connections"].get(id)?.offlineOutbox.push({
          message: {},
          queuedAt: Date.now(),
          isAnswer: true,
        });
      },
    ],
    [
      "a sealed answer has to go out again",
      (tab, id) => {
        const conn = tab.service["connections"].get(id);
        if (conn) conn.pendingRetransmit = { encrypted: "" };
      },
    ],
    [
      "it is just ending a pairing",
      (tab, id) => {
        tab.service["finalizing"].set(id, {
          explicit: true,
          sendTerminate: true,
          requireTombstone: true,
          completion: Promise.resolve(),
          success: false,
          why: "user",
        });
      },
    ],
    [
      "it is just restoring the pairings",
      (tab) => {
        tab.service["reconnectInFlight"] = new Promise(() => undefined);
      },
    ],
  ])("leaves the pairings where they are when %s", async (_what, happens) => {
    const { session } = await storePairing();
    const first = openTab();
    await first.service.reconnectAll();
    happens(first, session.id);
    const second = openTab();

    const result = await second.service.handleConnectionURI(
      (await newCode()).uri,
    );

    expect(result).toEqual({
      success: false,
      error: expect.stringContaining("another wallet tab"),
    });
    expect(live(first)).toEqual([session.id]);
    expect(socketOf(first, session.id).open).toBe(true);
    expect(live(second)).toEqual([]);

    first.approvalOpen = false;
    first.service["finalizing"].clear();
    first.service["reconnectInFlight"] = null;
  });

  it.each<[string, ((socket: MockSocket, id: string) => void) | null]>([
    ["before it lets go", null],
    [
      "and keeps them when a dApp came back meanwhile",
      (socket) => {
        socket.handlers.onParticipantsChanged({
          event: "join",
          clientType: "dapp",
        });
      },
    ],
    [
      "and keeps them when there was more to write meanwhile",
      (socket, id) => {
        // Numbered and unreadable, so it is only confirmed: no sign of a dApp.
        socket.handlers.onMessage({
          id,
          clientType: "dapp",
          message: [],
          deliveryEpoch: "epoch-1",
          deliveryNumber: 1,
        });
      },
    ],
  ])("finishes what is being written %s", async (_what, happens) => {
    const { session } = await storePairing();
    const first = openTab();
    await first.service.reconnectAll();
    const conn = first.service["connections"].get(session.id);
    if (!conn) throw new Error("Expected a live connection");
    let written: () => void = () => undefined;
    conn.persistenceQueue = new Promise((resolve) => {
      written = resolve;
    });
    const second = openTab();
    const pairing = second.service.handleConnectionURI((await newCode()).uri);

    await aMoment();
    expect(live(first)).toEqual([session.id]);
    happens?.(socketOf(first, session.id), session.id);
    written();

    const keeps = happens !== null;
    await expect(pairing).resolves.toMatchObject({ success: !keeps });
    expect(live(first)).toEqual(keeps ? [session.id] : []);
  });

  it("keeps the pairings when the question arrives after the other tab gave up", async () => {
    const { session } = await storePairing();
    const first = openTab();
    await first.service.reconnectAll();
    const channel = new FakeBroadcastChannel(TABS);
    const ends = jest.spyOn(first.service, "disconnectSession");

    for (const question of [
      { type: "release", until: Date.now() - 1 },
      { type: "release" },
      { type: "disconnect", channelId: 7 },
      { type: "something else" },
      null,
    ]) {
      channel.postMessage(question);
    }
    await aMoment();
    expect(live(first)).toEqual([session.id]);
    expect(ends).not.toHaveBeenCalled();

    channel.postMessage({ type: "release", until: Date.now() + 1000 });
    await aMoment();
    channel.close();
    expect(live(first)).toEqual([]);
  });

  it("lets the other tab let go only while it surely waits itself", async () => {
    await storePairing();
    const first = openTab();
    await first.service.reconnectAll();
    const now = Date.now();
    jest.spyOn(Date, "now").mockReturnValue(now);

    await openTab().service.handleConnectionURI((await newCode()).uri);

    expect(waits).toHaveBeenCalledWith(3_000);
    expect(FakeBroadcastChannel.posted).toEqual([
      { type: "release", until: now + 2_500 },
    ]);
  });

  it("asks nobody while the lock is free, and does not wait where tabs cannot talk", async () => {
    const only = openTab();
    await only.service.handleConnectionURI((await newCode()).uri);
    expect(FakeBroadcastChannel.posted).toEqual([]);

    setGlobal("window", new EventTarget());
    const silent = openTab();
    const result = await silent.service.handleConnectionURI(
      (await newCode()).uri,
    );
    expect(result.success).toBe(false);
    expect(waits).not.toHaveBeenCalled();
  });

  it("gives them back to the first tab when the second one closes", async () => {
    const { session } = await storePairing();
    const first = openTab();
    await first.service.reconnectAll();
    const second = openTab();
    await second.service.handleConnectionURI((await newCode()).uri);
    await until(() => live(second).includes(session.id));
    const comeToTheFront = (): void => {
      document.dispatchEvent(new Event("visibilitychange"));
    };

    // A look at the first tab while the second one is still open.
    comeToTheFront();
    await until(() => first.service["reconnectInFlight"] === null);
    expect(live(first)).toEqual([]);

    // The lock of a closing tab comes free a moment later.
    comeToTheFront();
    await aMoment();
    expect(live(first)).toEqual([]);
    second.service["connections"].clear();
    second.service["ownership"].releaseAll();

    await until(() => live(first).includes(session.id));
    expect(errors).not.toHaveBeenCalled();
  });

  it("does not take the answer of a quick look for the end of the wait", async () => {
    await storePairing();
    const first = openTab();
    await first.service.reconnectAll();
    const second = openTab().service["ownership"];

    const look = second.acquire("look");
    const wait = second.acquire("wait", 3_000);
    await expect(look).resolves.toBe(false);
    first.service["ownership"].releaseAll();

    await expect(wait).resolves.toBe(true);
    second.releaseAll();
  });
});

describe("a wallet the relay does not take back at once", () => {
  /** The clock runs on, with real turns for WebCrypto after it. */
  const later = async (ms: number): Promise<void> => {
    await jest.advanceTimersByTimeAsync(ms);
    for (let turn = 0; turn < 40; turn++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  const openRefusedTab = async (): Promise<Tab> => {
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    const tab = openTab();
    await tab.service.reconnectAll();
    return tab;
  };

  it("asks again after 1, 5 and 45 seconds, and from the start when somebody returns to the page", async () => {
    const { session } = await storePairing();
    mockRelay.taken.add(session.id);
    const tab = await openRefusedTab();
    expect(mockSockets).toHaveLength(1);

    for (const [tries, wait] of [1_000, 5_000, 45_000].entries()) {
      await later(wait - 1);
      expect(mockSockets).toHaveLength(tries + 1);
      await later(1);
      expect(mockSockets).toHaveLength(tries + 2);
    }
    await later(3_600_000);
    expect(mockSockets).toHaveLength(4);
    expect(SessionStore.get(session.id)).not.toBeNull();

    await tab.service.reconnectAll();
    await later(1_000);
    expect(mockSockets).toHaveLength(6);
    // The next try would come in 5 seconds.
    await tab.service.reconnectAll();
    await later(1_000);
    expect(mockSockets).toHaveLength(8);
    tab.service.dispose();
    await later(3_600_000);
    expect(mockSockets).toHaveLength(8);
  });

  it("has the pairing back once the relay lets it in, and leaves the others alone", async () => {
    const refused = await storePairing();
    const taken = await storePairing();
    mockRelay.taken.add(refused.session.id);
    const tab = await openRefusedTab();
    expect(live(tab)).toEqual([taken.session.id]);

    mockRelay.taken.clear();
    await later(1_000);

    expect(live(tab).sort()).toEqual(
      [refused.session.id, taken.session.id].sort(),
    );
    expect(tab.service["restoreRetryTimer"]).toBeNull();
    await later(60_000);
    expect(mockSockets).toHaveLength(3);
  });

  it("counts from the moment the last pairing had its turn", async () => {
    const refused = (await storePairing()).session;
    const slow = (await storePairing()).session;
    // The pairing whose dApp was there last has the first turn.
    SessionStore.save({
      ...slow,
      createdAt: slow.createdAt - 2_000,
      lastActivity: slow.lastActivity - 1_000,
    });
    mockRelay.taken.add(refused.id);
    mockRelay.delays.set(slow.id, 3_000);
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    const tab = openTab();
    const restored = tab.service.reconnectAll();
    await later(0);
    expect(mockSockets.map(({ channelId }) => channelId)).toEqual([
      refused.id,
      slow.id,
    ]);
    await later(3_000);
    await restored;
    mockRelay.taken.clear();

    await later(1_000);

    expect(live(tab).sort()).toEqual([refused.id, slow.id].sort());
  });

  it("leaves the pairing to another tab that has it by then", async () => {
    const { session } = await storePairing();
    mockRelay.taken.add(session.id);
    const first = await openRefusedTab();
    mockRelay.taken.clear();
    const second = openTab();
    await second.service.reconnectAll();

    await later(60_000);

    expect(live(second)).toEqual([session.id]);
    expect(live(first)).toEqual([]);
    expect(mockSockets).toHaveLength(2);
  });
});

describe("a wallet whose line is cut", () => {
  it.each(["online", "visibilitychange"])(
    "tries again at the page's %s, and only then",
    async (event) => {
      const { session } = await storePairing();
      const tab = openTab();
      await tab.service.reconnectAll();
      const socket = socketOf(tab, session.id);
      const again = jest.spyOn(tab.service, "reconnectAll");
      const wake = async (): Promise<void> => {
        (event === "online" ? window : document).dispatchEvent(new Event(event));
        await aMoment();
      };

      await wake();
      expect(again).not.toHaveBeenCalled();

      socket.waiting = true;
      await wake();
      expect(socket.hurried).toBe(1);
      expect(live(tab)).toEqual([session.id]);
      expect(mockSockets).toHaveLength(1);
    },
  );
});

describe("the list in a second wallet tab", () => {
  it.each([
    ["with a live connection in the first tab", true],
    ["that the first tab could not restore", false],
  ])("ends a pairing %s", async (_what, restored) => {
    const { session } = await storePairing();
    const other = await storePairing();
    const first = openTab();
    await first.service.reconnectAll();
    if (!restored) {
      first.service["clearDappLeaveTimeout"](session.id);
      first.service["connections"].delete(session.id);
      first.service["ownership"].release(session.id);
    }
    const second = openTab();
    openTab();

    await second.service.disconnectSession(session.id);

    await until(() => SessionStore.get(session.id) === null);
    expect(SessionStore.get(other.session.id)).not.toBeNull();
    expect(
      mockSockets.filter((socket) => socket.closed).map((s) => s.channelId),
    ).toEqual([session.id]);
    // One question: the third tab, without the lock, does not pass it on.
    await aMoment();
    expect(FakeBroadcastChannel.posted).toHaveLength(1);
  });

  it("follows what another tab writes", () => {
    const tab = openTab();
    const write = (key: string | null): void => {
      window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    };

    write("something:else");
    expect(tab.changes).toBe(0);
    write(profileStorageKey("qrlconnect:sessions"));
    write(null);
    const seen = tab.changes;
    tab.service.dispose();
    write(null);

    expect(seen).toBe(2);
    expect(tab.changes).toBe(2);
  });
});
