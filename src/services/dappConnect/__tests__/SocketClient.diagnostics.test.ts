/**
 * @jest-environment jsdom
 *
 * Connection events the socket client reports to the app's diagnostics.
 */
import { beforeEach, afterEach, describe, expect, it, jest } from "@jest/globals";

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
const mockDiag = jest.fn();

jest.mock("@/utils/nativeApp", () => ({
  logToNative: () => undefined,
  isInNativeApp: () => false,
}));
jest.mock("socket.io-client", () => ({ io: () => mockSocket }));
jest.mock("../connectDiagnostics", () => ({
  ...jest.requireActual<typeof import("../connectDiagnostics")>("../connectDiagnostics"),
  connectDiagnostic: (...args: unknown[]) => mockDiag(...args),
}));

import { SocketClient } from "@/services/dappConnect/SocketClient";

const EPOCH = "c".repeat(32);
const CHANNEL = "channel-1";
const handlers = () => ({
  onMessage: jest.fn(),
  onConnected: jest.fn(),
  onDisconnected: jest.fn(),
  onReconnected: jest.fn(),
  onReconnectAbandoned: jest.fn(),
  onRejoinAbandoned: jest.fn(),
  onParticipantsChanged: jest.fn(),
  onTerminated: jest.fn(),
});
const JOIN_OK = { success: true, bufferedMessages: [], channelPublicKey: null, terminated: false };

function fireConnect(): void {
  listeners.get("connect")?.();
  const waiting = [...(onceListeners.get("connect") ?? [])];
  onceListeners.get("connect")?.clear();
  for (const handler of waiting) handler();
}
function ackLast(event: string, response: unknown): boolean {
  for (let i = emits.length - 1; i >= 0; i -= 1) {
    const entry = emits[i];
    if (entry && entry[0] === event && entry[2]) {
      const ack = entry[2];
      entry[2] = undefined;
      ack(response);
      return true;
    }
  }
  return false;
}
async function settle(turns = 12): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
}
const calls = (event: string) => mockDiag.mock.calls.filter((c) => c[0] === event);

async function pairedClient(): Promise<{ client: SocketClient; events: ReturnType<typeof handlers> }> {
  const events = handlers();
  const client = new SocketClient("https://relay.example", events);
  clients.push(client);
  const connecting = client.connect();
  await settle();
  mockSocket.connected = true;
  fireConnect();
  await connecting;
  const joining = client.joinChannel(CHANNEL);
  await settle();
  ackLast("join_channel", JOIN_OK);
  await joining;
  emits.length = 0;
  mockDiag.mockClear();
  return { client, events };
}
async function dropAndComeBack(): Promise<void> {
  mockSocket.connected = false;
  listeners.get("disconnect")?.("transport close");
  mockSocket.connected = true;
  fireConnect();
  await settle();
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
  jest.useRealTimers();
});

describe("socket client diagnostics", () => {
  // Fails without the code: no socket_up before the channel is known, or no tag after.
  it("reports socket_up without a channel at first and with the channel after a join", async () => {
    const events = handlers();
    const client = new SocketClient("https://relay.example", events);
    clients.push(client);
    const connecting = client.connect();
    await settle();
    mockSocket.connected = true;
    fireConnect();
    await connecting;
    expect(calls("socket_up")).toEqual([["socket_up", null]]);
    const joining = client.joinChannel(CHANNEL);
    await settle();
    expect(calls("join_ok")).toEqual([]);
    ackLast("join_channel", JOIN_OK);
    await joining;
    expect(calls("join_ok")).toEqual([["join_ok", CHANNEL]]);
  });

  // Fails without the code: the drop is not reported.
  it("reports socket_down and socket_up around a transport drop", async () => {
    await pairedClient();
    await dropAndComeBack();
    expect(calls("socket_down")).toEqual([["socket_down", CHANNEL]]);
    expect(calls("socket_up")).toEqual([["socket_up", CHANNEL]]);
  });

  // Fails without the code: a refusal is reported with the wrong word, or not at all.
  it.each([
    ["A wallet participant is already connected", "wallet_already_connected"],
    ["Join rate limit exceeded", "other"],
  ])("reports join_refused with the word for %s", async (text, code) => {
    await pairedClient();
    await dropAndComeBack();
    ackLast("join_channel", { success: false, error: text });
    await settle();
    expect(calls("join_refused")).toEqual([["join_refused", CHANNEL, { n: 0, code }]]);
    expect(JSON.stringify(mockDiag.mock.calls)).not.toContain(text);
  });

  // Fails without the code: the abandon is not reported, or without the attempt count.
  it("reports rejoin_abandoned once the retries are spent", async () => {
    const { events } = await pairedClient();
    jest.useFakeTimers();
    await dropAndComeBack();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (events.onRejoinAbandoned.mock.calls.length > 0) break;
      if (!ackLast("join_channel", { success: false, error: "Join rate limit exceeded" })) break;
      await settle();
      jest.advanceTimersByTime(60_000);
      await settle();
    }
    expect(events.onRejoinAbandoned).toHaveBeenCalledTimes(1);
    expect(calls("rejoin_abandoned")).toEqual([["rejoin_abandoned", CHANNEL, { n: 6 }]]);
  });

  // Fails without the code: the relay's list is not reported, or an empty one is.
  it("reports redelivery_list with the count, and only for a non-empty list", async () => {
    const events = handlers();
    const client = new SocketClient("https://relay.example", events);
    clients.push(client);
    const connecting = client.connect();
    await settle();
    mockSocket.connected = true;
    fireConnect();
    await connecting;
    const joining = client.joinChannel(CHANNEL);
    await settle();
    const frame = (n: number) => ({
      id: CHANNEL, clientType: "dapp", message: `ct-${n}`, deliveryEpoch: EPOCH, deliveryNumber: n,
    });
    ackLast("join_channel", {
      ...JOIN_OK,
      bufferedMessages: [frame(1), frame(2)],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    await joining;
    expect(calls("redelivery_list")).toEqual([["redelivery_list", CHANNEL, { n: 2 }]]);
    mockDiag.mockClear();
    await dropAndComeBack();
    ackLast("join_channel", { ...JOIN_OK, redelivery: { v: 1, epoch: EPOCH, through: 2 } });
    await settle();
    expect(calls("redelivery_list")).toEqual([]);
  });

  // Fails without the code: the 10 s send timeout is not reported.
  it("reports send_ack_timeout when a send is never acknowledged", async () => {
    const { client } = await pairedClient();
    jest.useFakeTimers();
    const sending = client.sendMessage({ id: CHANNEL, clientType: "wallet", message: "x" });
    sending.catch(() => undefined);
    jest.advanceTimersByTime(10_001);
    await expect(sending).rejects.toThrow(/acknowledgement timeout/);
    expect(calls("send_ack_timeout")).toEqual([["send_ack_timeout", CHANNEL]]);
  });

  // Fails without the code: a timeout is reported although the acknowledgement came.
  it("reports no timeout for an acknowledged send", async () => {
    const { client } = await pairedClient();
    const sending = client.sendMessage({ id: CHANNEL, clientType: "wallet", message: "x" });
    ackLast("message", { success: true });
    await sending;
    expect(calls("send_ack_timeout")).toEqual([]);
  });

  // Fails without the code: a superseded rejoin's late answer is reported as joined.
  it("reports no join_ok for an acknowledgement of a superseded rejoin", async () => {
    await pairedClient();
    await dropAndComeBack();
    // A second drop retires the rejoin that is on the wire.
    mockSocket.connected = false;
    listeners.get("disconnect")?.("transport close");
    ackLast("join_channel", JOIN_OK);
    await settle();
    expect(calls("join_ok")).toEqual([]);
  });

  // Fails without the code: a terminated channel is reported as joined.
  it("reports no join_ok for a terminated channel", async () => {
    await pairedClient();
    await dropAndComeBack();
    ackLast("join_channel", { ...JOIN_OK, terminated: true });
    await settle();
    expect(calls("join_ok")).toEqual([]);
    expect(calls("join_refused")).toEqual([]);
  });

  // Fails without the code: a list that fails validation shows up as a relay refusal.
  it("reports no join_refused and no join_ok for a list that fails validation", async () => {
    const events = { ...handlers(), validateList: jest.fn(() => false) };
    const client = new SocketClient("https://relay.example", events);
    clients.push(client);
    const connecting = client.connect();
    await settle();
    mockSocket.connected = true;
    fireConnect();
    await connecting;
    mockDiag.mockClear();
    const joining = client.joinChannel(CHANNEL);
    joining.catch(() => undefined);
    await settle();
    ackLast("join_channel", {
      ...JOIN_OK,
      bufferedMessages: [{ id: CHANNEL, clientType: "dapp", message: "x", deliveryEpoch: EPOCH, deliveryNumber: 1 }],
      redelivery: { v: 1, epoch: EPOCH, through: 0 },
    });
    await expect(joining).rejects.toThrow(/malformed buffered message/);
    expect(calls("join_refused")).toEqual([]);
    expect(calls("join_ok")).toEqual([]);
  });
});
