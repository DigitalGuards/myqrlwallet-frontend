/**
 * @jest-environment jsdom
 *
 * The wallet's join request and acknowledgement handling for relay redelivery.
 */
import { beforeEach, afterEach, describe, expect, it, jest } from "@jest/globals";
import { isRecord } from "@/utils/guards";

type Handler = (...args: unknown[]) => void;
const listeners = new Map<string, Handler>();
type Emit = [string, unknown, ((response: unknown) => void)?];
const emits: Emit[] = [];
const onceListeners = new Map<string, Set<Handler>>();
const clients: SocketClient[] = [];
const mockSocket = {
  connected: false,
  active: true,
  on(event: string, handler: Handler) {
    listeners.set(event, handler);
    return this;
  },
  once(event: string, handler: Handler) {
    const set = onceListeners.get(event) ?? new Set<Handler>();
    set.add(handler);
    onceListeners.set(event, set);
    return this;
  },
  off(event: string, handler: Handler) {
    onceListeners.get(event)?.delete(handler);
    return this;
  },
  removeAllListeners: jest.fn(),
  disconnect: jest.fn(),
  connect: jest.fn(),
  emit: (event: string, payload: unknown, ack?: (response: unknown) => void) => {
    emits.push([event, payload, ack]);
  },
  io: { engine: { transport: { name: "websocket" } } },
};

jest.mock("@/utils/nativeApp", () => ({
  logToNative: () => undefined,
  isInNativeApp: () => false,
}));
jest.mock("socket.io-client", () => ({ io: () => mockSocket }));

import { SocketClient } from "@/services/dappConnect/SocketClient";

const EPOCH = "c".repeat(32);
const frameOf = (n: number) => ({
  id: "channel-1",
  clientType: "dapp",
  message: `ct-${n}`,
  deliveryEpoch: EPOCH,
  deliveryNumber: n,
});

function makeHandlers(order: string[]) {
  return {
    onMessage: jest.fn((data: unknown) => {
      order.push(`message:${isRecord(data) ? String(data["message"]) : "?"}`);
    }),
    onConnected: jest.fn(),
    onDisconnected: jest.fn(),
    onReconnected: jest.fn(),
    onReconnectAbandoned: jest.fn(),
    onRejoinAbandoned: jest.fn(),
    onParticipantsChanged: jest.fn(),
    onTerminated: jest.fn(),
    getDeliveryState: jest.fn(
      (): { epoch: string | null; last: number } => ({ epoch: null, last: 0 }),
    ),
    onDeliveryAck: jest.fn((ack: unknown) => {
      order.push(`state:${ack === null ? "legacy" : "ack"}`);
    }),
  };
}

function fireConnect(): void {
  listeners.get("connect")?.();
  const waiting = [...(onceListeners.get("connect") ?? [])];
  onceListeners.get("connect")?.clear();
  for (const handler of waiting) handler();
}

function lastJoin(): Emit {
  for (let i = emits.length - 1; i >= 0; i -= 1) {
    const entry = emits[i];
    if (entry && entry[0] === "join_channel") return entry;
  }
  throw new Error("no join emitted");
}

async function settle(turns = 12): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
}

const base = {
  success: true,
  bufferedMessages: [],
  channelPublicKey: null,
  terminated: false,
};

async function startJoin(handlers: ReturnType<typeof makeHandlers>) {
  const client = new SocketClient("https://relay.example", handlers);
  clients.push(client);
  const connecting = client.connect();
  await settle();
  mockSocket.connected = true;
  fireConnect();
  await connecting;
  const joining = client.joinChannel("channel-1");
  await settle();
  return { client, joining };
}

beforeEach(() => {
  jest.clearAllMocks();
  listeners.clear();
  onceListeners.clear();
  emits.length = 0;
  mockSocket.connected = false;
});

afterEach(() => {
  for (const client of clients) client.disconnect();
  clients.length = 0;
});

describe("wallet relay redelivery: socket", () => {
  // Fails without the code: the join carries no redelivery field.
  it("sends the state in the join, and again in a rejoin", async () => {
    const order: string[] = [];
    const handlers = makeHandlers(order);
    handlers.getDeliveryState.mockReturnValue({ epoch: EPOCH, last: 4 });
    const { client, joining } = await startJoin(handlers);
    expect(lastJoin()[1]).toEqual({
      channelId: "channel-1",
      clientType: "wallet",
      redelivery: { v: 1, epoch: EPOCH, last: 4 },
    });
    lastJoin()[2]?.({ ...base, redelivery: { v: 1, epoch: EPOCH, through: 4 } });
    await joining;
    emits.length = 0;

    handlers.getDeliveryState.mockReturnValue({ epoch: EPOCH, last: 6 });
    mockSocket.connected = false;
    listeners.get("disconnect")?.("transport close");
    mockSocket.connected = true;
    fireConnect();
    await settle();
    expect(lastJoin()[1]).toMatchObject({
      redelivery: { v: 1, epoch: EPOCH, last: 6 },
    });
    expect(client.isJoined()).toBe(false);
  });

  // Fails without the code: a client with no state would send a bare field.
  it("sends no redelivery field when the owner keeps no state", async () => {
    const handlers = makeHandlers([]);
    const client = new SocketClient("https://relay.example", {
      ...handlers,
      getDeliveryState: undefined,
    });
    clients.push(client);
    const connecting = client.connect();
    await settle();
    mockSocket.connected = true;
    fireConnect();
    await connecting;
    void client.joinChannel("channel-1").catch(() => undefined);
    await settle();
    expect(lastJoin()[1]).toEqual({ channelId: "channel-1", clientType: "wallet" });
  });

  // Fails without the code: the state update and the list wait for a promise
  // continuation, so a message event right behind the ack can overtake them.
  it("updates the state and queues the list inside the acknowledgement (C3)", async () => {
    const order: string[] = [];
    const handlers = makeHandlers(order);
    const { joining } = await startJoin(handlers);
    lastJoin()[2]?.({
      ...base,
      bufferedMessages: [frameOf(1), frameOf(2)],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    // No await between the acknowledgement and this check.
    expect(order).toEqual(["state:ack", "message:ct-1", "message:ct-2"]);
    const result = await joining;
    expect(result.redelivery).toEqual({ epoch: EPOCH, through: 0 });
    // The service must not queue the list a second time.
    expect(order).toHaveLength(3);
  });

  // Fails without the code: a malformed field is ignored and the join succeeds.
  it.each([
    [{ v: 2, epoch: EPOCH, through: 0 }],
    [{ v: 1, epoch: "bad epoch", through: 0 }],
    [{ v: 1, epoch: EPOCH, through: -1 }],
    [{ v: 1, epoch: EPOCH, through: 1.5 }],
    [{ v: 1, epoch: EPOCH }],
    [null],
    ["x"],
  ])("fails the join on a malformed redelivery: %j", async (redelivery) => {
    const order: string[] = [];
    const { joining } = await startJoin(makeHandlers(order));
    lastJoin()[2]?.({ ...base, redelivery });
    await expect(joining).rejects.toThrow(/malformed redelivery/);
    expect(order).toEqual([]);
  });

  // Fails without the code: legacy is not reported, so the service keeps state.
  it("reports an acknowledgement without redelivery as legacy and sends no confirmation (C2)", async () => {
    const order: string[] = [];
    const handlers = makeHandlers(order);
    const { client, joining } = await startJoin(handlers);
    lastJoin()[2]?.({ ...base, bufferedMessages: [frameOf(1)] });
    const result = await joining;
    expect(result.redelivery).toBeNull();
    expect(order).toEqual(["state:legacy"]);
    emits.length = 0;
    expect(client.confirmDelivery(EPOCH, 1)).toBe(false);
    expect(emits).toEqual([]);
  });

  // Fails without the code: there is no delivery_ack event at all.
  it("emits delivery_ack only after an acknowledgement with redelivery, and not after a disconnect", async () => {
    const { client, joining } = await startJoin(makeHandlers([]));
    lastJoin()[2]?.({ ...base, redelivery: { v: 1, epoch: EPOCH, through: 0 } });
    await joining;
    emits.length = 0;
    expect(client.confirmDelivery(EPOCH, 3)).toBe(true);
    expect(emits).toEqual([
      ["delivery_ack", { channelId: "channel-1", epoch: EPOCH, through: 3 }, undefined],
    ]);
    mockSocket.connected = false;
    listeners.get("disconnect")?.("transport close");
    emits.length = 0;
    expect(client.confirmDelivery(EPOCH, 4)).toBe(false);
    expect(emits).toEqual([]);
  });
});

describe("wallet relay redelivery: deferred list", () => {
  // Fails without the code: the list reaches onMessage inside the join even
  // when the caller asked to queue it later.
  it("updates the state but leaves the list to the caller when asked", async () => {
    const order: string[] = [];
    const handlers = makeHandlers(order);
    const client = new SocketClient("https://relay.example", handlers);
    clients.push(client);
    const connecting = client.connect();
    await settle();
    mockSocket.connected = true;
    fireConnect();
    await connecting;
    const joining = client.joinChannel("channel-1", { deferList: true });
    await settle();
    lastJoin()[2]?.({
      ...base,
      bufferedMessages: [frameOf(1)],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    const result = await joining;
    expect(order).toEqual(["state:ack"]);
    expect(result.bufferedMessages).toHaveLength(1);
    expect(result.redelivery).toEqual({ epoch: EPOCH, through: 0 });
  });
});

describe("wallet relay redelivery: numbered frames before a join answer", () => {
  const live = (n: number | undefined) => ({
    id: "channel-1",
    clientType: "dapp",
    message: `live-${n ?? "plain"}`,
    ...(n === undefined ? {} : { deliveryEpoch: EPOCH, deliveryNumber: n }),
  });

  // Fails without the code: the numbered frame is handled, marks last past a
  // list this client never received, and the next claim releases that list.
  it("drops a numbered message until a join answer is applied, and lets plain ones through", async () => {
    const order: string[] = [];
    const handlers = makeHandlers(order);
    const { joining } = await startJoin(handlers);
    listeners.get("message")?.(live(5));
    listeners.get("message")?.(live(undefined));
    expect(order).toEqual(["message:live-plain"]);
    lastJoin()[2]?.({ ...base, redelivery: { v: 1, epoch: EPOCH, through: 0 } });
    await joining;
    listeners.get("message")?.(live(6));
    expect(order).toEqual(["message:live-plain", "state:ack", "message:live-6"]);
  });

  // Fails without the code: a late answer is ignored but the numbered frames
  // that follow it are handled anyway.
  it("keeps dropping numbered messages after a join answer that came too late", async () => {
    jest.useFakeTimers();
    try {
      const order: string[] = [];
      const { joining } = await startJoin(makeHandlers(order));
      const outcome = joining.then(
        () => "joined",
        () => "failed",
      );
      jest.advanceTimersByTime(10001);
      await expect(outcome).resolves.toBe("failed");
      lastJoin()[2]?.({ ...base, redelivery: { v: 1, epoch: EPOCH, through: 0 } });
      listeners.get("message")?.(live(1));
      expect(order).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  // Fails without the code: a failing list is queued before it is checked.
  it("queues nothing and applies no state when the list fails validation", async () => {
    const order: string[] = [];
    const handlers = { ...makeHandlers(order), validateList: jest.fn(() => false) };
    const { joining } = await startJoin(handlers);
    lastJoin()[2]?.({
      ...base,
      bufferedMessages: [frameOf(1)],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    await expect(joining).rejects.toThrow(/malformed buffered message/);
    expect(order).toEqual([]);
    listeners.get("message")?.(live(2));
    expect(order).toEqual([]);
  });
});

describe("wallet relay redelivery: unusable bodies in a join list", () => {
  const bodyFrame = (message: unknown, n?: number) => ({
    id: "channel-1",
    clientType: "dapp",
    message,
    ...(n === undefined ? {} : { deliveryEpoch: EPOCH, deliveryNumber: n }),
  });

  // Fails without the code: one numbered number body fails every join.
  it.each([[5], [true], [[1, 2]]])(
    "accepts a numbered entry with an unusable body: %j",
    async (body) => {
      const order: string[] = [];
      const { joining } = await startJoin(makeHandlers(order));
      lastJoin()[2]?.({
        ...base,
        bufferedMessages: [bodyFrame(body, 1), frameOf(2)],
        redelivery: { v: 1, epoch: EPOCH, through: 0 },
      });
      await expect(joining).resolves.toMatchObject({ redelivery: { epoch: EPOCH } });
      expect(order).toEqual(["state:ack", "message:" + String(body), "message:ct-2"]);
    },
  );

  // Pins dev: an unnumbered unusable body still fails the join.
  it("fails the join for an unnumbered unusable body", async () => {
    const { joining } = await startJoin(makeHandlers([]));
    lastJoin()[2]?.({
      ...base,
      bufferedMessages: [bodyFrame(5)],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    await expect(joining).rejects.toThrow(/malformed buffered message/);
  });
});

describe("wallet relay redelivery: consume-only entries in a list", () => {
  const entry = (message: unknown, n = 1) => ({
    id: "channel-1",
    clientType: "dapp",
    ...(message === undefined ? {} : { message }),
    deliveryEpoch: EPOCH,
    deliveryNumber: n,
  });

  // Fails without the code: the two validators disagree about an oversized string.
  it("accepts a numbered oversized string entry", async () => {
    const { joining } = await startJoin(makeHandlers([]));
    lastJoin()[2]?.({
      ...base,
      bufferedMessages: [entry("x".repeat(256 * 1024 + 1))],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    await expect(joining).resolves.toMatchObject({ redelivery: { epoch: EPOCH } });
  });

  // Pins dev: a numbered entry with no body fails the join.
  it.each([[undefined], [null]])("rejects a numbered entry whose message is %s", async (body) => {
    const { joining } = await startJoin(makeHandlers([]));
    lastJoin()[2]?.({
      ...base,
      bufferedMessages: [{ ...entry(undefined), message: body }],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    await expect(joining).rejects.toThrow(/malformed buffered message/);
  });
});
