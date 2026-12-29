import { isRecord } from "../guards";

// The native bridge exists only in the embedded build, which the app ships.
jest.mock("@/utils/embeddedRuntime", () => ({
  ...jest.requireActual<typeof import("@/utils/embeddedRuntime")>(
    "@/utils/embeddedRuntime",
  ),
  IS_EMBEDDED_BUILD: true,
  HAS_NATIVE_BRIDGE: true,
}));

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  "navigator",
);
const FINGERPRINT = "ab".repeat(64);

describe("a copy of the chosen file, saved by the app", () => {
  let eventTarget: EventTarget;
  let postMessage: jest.Mock<undefined, [string]>;

  const runIn = (userAgent: string, capabilities: Record<string, unknown>) => {
    eventTarget = new EventTarget();
    postMessage = jest.fn((_message: string) => undefined);
    Object.assign(eventTarget, {
      ReactNativeWebView: {
        postMessage,
        injectedObjectJson: () =>
          JSON.stringify({ qrlWalletCapabilities: capabilities }),
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: eventTarget,
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent },
    });
  };
  const request = (): Record<string, unknown> => {
    const message: unknown = JSON.parse(postMessage.mock.calls[0]?.[0] ?? "null");
    if (!isRecord(message) || !isRecord(message["payload"]))
      throw new Error("Expected a request to the app");
    return { type: message["type"], ...message["payload"] };
  };
  const answer = (type: string, payload: Record<string, unknown>) =>
    eventTarget.dispatchEvent(
      new CustomEvent("nativeMessage", { detail: { type, payload } }),
    );

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    runIn("MyQRLWallet test WebView", { saveFile: true });
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  afterAll(() => {
    if (originalWindow)
      Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (originalNavigator)
      Object.defineProperty(globalThis, "navigator", originalNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  });

  it.each([
    [{ saveFile: true }, true],
    [{ saveFile: "yes" }, false],
    [{}, false],
  ])("is offered with %p: %s", async (capabilities, offered) => {
    runIn("MyQRLWallet test WebView", capabilities);
    const { nativeSavesFiles } = await import("../nativeApp");
    expect(nativeSavesFiles()).toBe(offered);
  });

  it.each([
    [true, true],
    [false, false],
    ["true", false],
  ])("names the fingerprint, and takes %p for its own request as %s", async (saved, result) => {
    const { saveChosenFile } = await import("../nativeApp");
    const done = jest.fn();
    const saving = saveChosenFile(FINGERPRINT).then(done);
    const { type, requestId, documentId, fingerprint } = request();
    expect([type, fingerprint]).toEqual(["SAVE_FILE", FINGERPRINT]);
    expect(requestId).toMatch(/^[0-9a-f]{32}$/);
    answer("SAVE_FILE_RESPONSE", { documentId, requestId: "0".repeat(32), saved: true });
    answer("SAVE_FILE_RESPONSE", { documentId: "0".repeat(32), requestId, saved: true });
    answer("SHARE_SUCCESS", { documentId, requestId, saved: true });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(done).not.toHaveBeenCalled();
    answer("SAVE_FILE_RESPONSE", { documentId, requestId, saved });
    await saving;
    expect(done).toHaveBeenCalledWith(result);
  });

  it("ends without a copy when the app never answers, or is not there", async () => {
    const { saveChosenFile } = await import("../nativeApp");
    const saving = saveChosenFile(FINGERPRINT);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    await expect(saving).resolves.toBe(false);
    Object.assign(eventTarget, { ReactNativeWebView: undefined });
    await expect(saveChosenFile(FINGERPRINT)).resolves.toBe(false);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
