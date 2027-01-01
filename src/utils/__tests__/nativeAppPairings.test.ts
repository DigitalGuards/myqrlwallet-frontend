// The native bridge exists only in the embedded build, which the app ships.
jest.mock("@/utils/embeddedRuntime", () => ({
  ...jest.requireActual<typeof import("@/utils/embeddedRuntime")>(
    "@/utils/embeddedRuntime",
  ),
  IS_EMBEDDED_BUILD: true,
  HAS_NATIVE_BRIDGE: true,
}));

const originals = (["window", "navigator"] as const).map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);

describe("the pairings for the app's own list of dApps", () => {
  const postMessage = jest.fn((_message: string) => undefined);
  const pairings = [
    { channelId: "here", awaySince: null },
    { channelId: "away", awaySince: 5 },
  ];

  const sendIn = async (
    capabilities: Record<string, unknown>,
  ): Promise<boolean> => {
    jest.resetModules();
    const value = Object.assign(new EventTarget(), {
      ReactNativeWebView: {
        postMessage,
        injectedObjectJson: () =>
          JSON.stringify({ qrlWalletCapabilities: capabilities }),
      },
    });
    Object.defineProperty(globalThis, "window", { configurable: true, value });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent: "MyQRLWallet test WebView" },
    });
    const { sendDAppPairings } = await import("../nativeApp");
    return sendDAppPairings(pairings);
  };

  beforeEach(() => {
    postMessage.mockClear();
  });
  afterAll(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  it("go to an app that takes them", async () => {
    await expect(sendIn({ dappPairings: true })).resolves.toBe(true);
    const sent: unknown = JSON.parse(postMessage.mock.calls[0]?.[0] ?? "null");
    expect(sent).toMatchObject({ type: "DAPP_PAIRINGS", payload: { pairings } });
  });

  it.each([{}, { dappPairings: "yes" }])(
    "stay here with an app that says %j",
    async (capabilities) => {
      await expect(sendIn(capabilities)).resolves.toBe(false);
      expect(postMessage).not.toHaveBeenCalled();
    },
  );
});
