import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSend = jest.fn<(type: string, payload?: Record<string, unknown>) => boolean>(
  () => true,
);
let mockInApp = true;
let mockCapabilities: Record<string, unknown> | null = { connectDiagnostics: true };
let mockCapabilitiesThrow = false;

jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => mockInApp,
  sendToNative: (type: string, payload?: Record<string, unknown>) =>
    mockSend(type, payload),
}));
jest.mock("@/config/runtimeProfile", () => ({
  readNativeCapabilities: () => {
    if (mockCapabilitiesThrow) throw new Error("capabilities unreadable");
    return mockCapabilities;
  },
}));

import {
  connectDiagnostic,
  joinRefusalCode,
  requestClass,
  resetConnectDiagnosticsForTests,
  sha256Hex,
} from "../connectDiagnostics";

const CHANNEL = "0e7c3a52-1111-4222-8333-444455556666";
const ADDRESS = `Q${"ab".repeat(64)}`;

beforeEach(() => {
  resetConnectDiagnosticsForTests();
  mockSend.mockClear();
  mockSend.mockImplementation(() => true);
  mockInApp = true;
  mockCapabilities = { connectDiagnostics: true };
  mockCapabilitiesThrow = false;
});

describe("sha256Hex", () => {
  // Fails without the code: the tag would be wrong, so lines could not be tied to one pairing.
  it.each(["", "abc", CHANNEL, "x".repeat(1000), "é".repeat(40)])(
    "matches the reference digest for %#",
    (input) => {
      expect(sha256Hex(input)).toBe(createHash("sha256").update(input).digest("hex"));
    },
  );
});

describe("sending", () => {
  // Fails without the code: nothing is sent, or the tag is not the first four hex characters.
  it("sends the fixed payload with the tag of the channel id", () => {
    connectDiagnostic("join_refused", CHANNEL, { n: 2, code: "wallet_already_connected" });
    expect(mockSend).toHaveBeenCalledTimes(1);
    const [type, payload] = mockSend.mock.calls[0] ?? [];
    expect(type).toBe("CONNECT_DIAGNOSTIC");
    expect(payload).toEqual({
      event: "join_refused",
      tag: createHash("sha256").update(CHANNEL).digest("hex").slice(0, 4),
      n: 2,
      code: "wallet_already_connected",
    });
  });

  // Fails without the code: a send happens without the capability, or outside the app.
  it.each([
    ["no capability object", () => { mockCapabilities = null; }],
    ["capability false", () => { mockCapabilities = { connectDiagnostics: false }; }],
    ["capability not a boolean true", () => { mockCapabilities = { connectDiagnostics: "yes" }; }],
    ["not in the app", () => { mockInApp = false; }],
  ])("sends nothing with %s", (_label, arrange) => {
    arrange();
    connectDiagnostic("socket_up", CHANNEL);
    expect(mockSend).not.toHaveBeenCalled();
  });

  // Fails without the code: a failing bridge or unreadable capabilities throw into the connect code.
  it("never throws, whatever the bridge does", () => {
    mockSend.mockImplementation(() => {
      throw new Error("bridge down");
    });
    expect(() => { connectDiagnostic("socket_up", CHANNEL); }).not.toThrow();
    mockCapabilitiesThrow = true;
    expect(() => { connectDiagnostic("socket_down", CHANNEL); }).not.toThrow();
  });

  // Fails without the code: the module returns a promise or awaits something.
  it("sends synchronously, before it returns", () => {
    connectDiagnostic("dapp_left", CHANNEL);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  // Fails without the code: n is not bounded or not an integer.
  it.each([
    [12345.7, 9999],
    [-5, 0],
    [3.9, 3],
  ])("keeps n inside 0 to 9999: %s", (input, expected) => {
    connectDiagnostic("decrypt_failure", CHANNEL, { n: input });
    expect(mockSend.mock.calls[0]?.[1]?.["n"]).toBe(expected);
  });

  // Fails without the code: a NaN or infinite count is sent.
  it.each([Number.NaN, Number.POSITIVE_INFINITY])("drops n when it is %s", (input) => {
    connectDiagnostic("decrypt_failure", CHANNEL, { n: input });
    expect(mockSend.mock.calls[0]?.[1]).not.toHaveProperty("n");
  });

  // Fails without the code: a code that does not belong to the event is sent.
  it("drops a code that is not one of the event's words", () => {
    connectDiagnostic("request_out", CHANNEL, { code: "wallet_already_connected" });
    connectDiagnostic("socket_up", CHANNEL, { code: "approved" });
    expect(mockSend.mock.calls[0]?.[1]).toEqual({ event: "request_out", tag: expect.any(String) });
    expect(mockSend.mock.calls[1]?.[1]).toEqual({ event: "socket_up", tag: expect.any(String) });
  });

  // Fails without the code: no tag is left out when there is no channel.
  it("sends no tag without a channel id", () => {
    connectDiagnostic("socket_up");
    connectDiagnostic("socket_up", null);
    connectDiagnostic("socket_up", "");
    for (const call of mockSend.mock.calls) expect(call[1]).toEqual({ event: "socket_up" });
  });
});

describe("capability", () => {
  // Fails without the code: the injected object is parsed again for every event.
  it("remembers a positive capability for the life of the page and still checks the app first", () => {
    connectDiagnostic("socket_up");
    expect(mockSend).toHaveBeenCalledTimes(1);
    mockCapabilities = null;
    connectDiagnostic("socket_down");
    expect(mockSend).toHaveBeenCalledTimes(2);
    mockInApp = false;
    connectDiagnostic("socket_up");
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  // Fails without the code: a negative answer is remembered and a later grant is missed.
  it("does not remember a missing capability", () => {
    mockCapabilities = null;
    connectDiagnostic("socket_up");
    expect(mockSend).not.toHaveBeenCalled();
    mockCapabilities = { connectDiagnostics: true };
    connectDiagnostic("socket_up");
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});

describe("what can never be in the payload", () => {
  // Fails without the code: an address, a channel id, an origin or an error text reaches the app.
  it("carries none of the inputs that are not fixed words", () => {
    const hostile = [
      ADDRESS,
      "https://dapp.example/path?x=1",
      "Error: Relay send acknowledgement timeout at DAppConnectService.ts:3314",
      "qrl_sendTransaction",
      "0x" + "ab".repeat(32),
      "Evil dApp name",
    ];
    for (const text of hostile) {
      Reflect.apply(connectDiagnostic, undefined, [
        "fail_closed",
        ADDRESS,
        { n: 7, code: text, extra: text, origin: text, address: text, message: text },
      ]);
      Reflect.apply(connectDiagnostic, undefined, [
        text,
        CHANNEL,
        { n: text, code: text },
      ]);
    }
    expect(mockSend.mock.calls.length).toBeGreaterThan(0);
    for (const [, payload] of mockSend.mock.calls) {
      const json = JSON.stringify(payload);
      for (const text of [...hostile, CHANNEL]) expect(json).not.toContain(text);
      expect(Object.keys(payload ?? {}).every((key) => ["event", "tag", "n", "code"].includes(key))).toBe(true);
      if (typeof payload?.["tag"] === "string") expect(payload["tag"]).toMatch(/^[0-9a-f]{4}$/);
    }
  });
});

describe("classes", () => {
  // Fails without the code: a method name leaks, or a class is wrong.
  it.each([
    ["qrl_requestAccounts", "accounts"],
    ["qrl_sendTransaction", "transaction"],
    ["qrl_signTransaction", "transaction"],
    ["qrl_signMessage", "sign"],
    ["qrl_signTypedData", "sign"],
    ["wallet_switchQrlChain", "chain"],
    ["qrl_getBalance", "other"],
    ["anything_else", "other"],
  ])("%s is %s", (method, expected) => {
    expect(requestClass(method)).toBe(expected);
  });

  it("maps the relay's conflict text to its word and everything else to other", () => {
    expect(joinRefusalCode("A wallet participant is already connected")).toBe("wallet_already_connected");
    expect(joinRefusalCode("Channel is full (max 2 participants)")).toBe("other");
  });
});
