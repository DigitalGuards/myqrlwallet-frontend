import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import type { To } from "react-router";

let mockNative = false;
let mockDesktop = false;
const mockOpenNativeSettings = jest.fn<() => void>();
const mockOpenNativeDApps = jest.fn<() => boolean>();
const mockOpenDesktopSettings = jest.fn<() => Promise<void>>();

jest.mock("@/router/router", () => ({
  ROUTES: { SETTINGS: "/settings", DAPP_SESSIONS: "/dapp-sessions" },
}));
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => mockNative,
  openNativeSettings: () => {
    mockOpenNativeSettings();
  },
  openNativeDApps: () => mockOpenNativeDApps(),
}));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  desktopSigner: { openDesktopSettings: () => mockOpenDesktopSettings() },
}));

import { navigateTo } from "../navigation";

const navigate = jest.fn<(target: To | number) => void | Promise<void>>();

beforeEach(() => {
  jest.clearAllMocks();
  mockNative = false;
  mockDesktop = false;
  navigate.mockReturnValue(undefined);
  mockOpenNativeDApps.mockReturnValue(false);
  mockOpenDesktopSettings.mockResolvedValue(undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

it.each([false, true])(
  "opens mobile settings with desktop bridge present: %s",
  (desktop) => {
    mockNative = true;
    mockDesktop = desktop;
    navigateTo("/settings", navigate);
    expect(mockOpenNativeSettings).toHaveBeenCalledTimes(1);
    expect(mockOpenDesktopSettings).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "routes settings in the renderer with desktop: %s",
  (desktop) => {
    mockDesktop = desktop;
    navigateTo("/settings", navigate);
    expect(navigate).toHaveBeenCalledWith("/settings");
    expect(mockOpenNativeSettings).not.toHaveBeenCalled();
    expect(mockOpenDesktopSettings).not.toHaveBeenCalled();
  },
);

it.each(["web", "mobile", "desktop"])(
  "keeps other routes in the renderer on %s",
  (platform) => {
    mockNative = platform === "mobile";
    mockDesktop = platform === "desktop";
    navigateTo("/transfer", navigate);
    expect(navigate).toHaveBeenCalledWith("/transfer");
    expect(mockOpenNativeSettings).not.toHaveBeenCalled();
    expect(mockOpenDesktopSettings).not.toHaveBeenCalled();
  },
);

it("leaves the connected dApps to the app when it has the screen", () => {
  mockNative = true;
  mockOpenNativeDApps.mockReturnValue(true);
  navigateTo("/dapp-sessions", navigate);
  expect(mockOpenNativeDApps).toHaveBeenCalledTimes(1);
  expect(navigate).not.toHaveBeenCalled();
});

it.each(["web", "mobile", "desktop"])(
  "shows the wallet's own page of dApps on %s without that screen",
  (platform) => {
    mockNative = platform === "mobile";
    mockDesktop = platform === "desktop";
    navigateTo("/dapp-sessions", navigate);
    expect(navigate).toHaveBeenCalledWith("/dapp-sessions");
  },
);

it("asks the app for its dApps screen on that route only", () => {
  mockNative = true;
  mockOpenNativeDApps.mockReturnValue(true);
  navigateTo("/address-book", navigate);
  navigateTo("/settings", navigate);
  expect(mockOpenNativeDApps).not.toHaveBeenCalled();
  expect(navigate.mock.calls).toEqual([["/address-book"]]);
});

it("keeps synchronous and asynchronous router calls intact", async () => {
  navigateTo("/settings", navigate);
  navigate.mockReturnValueOnce(Promise.resolve());
  navigateTo("/transfer", navigate);
  await Promise.resolve();
  expect(navigate.mock.calls).toEqual([["/settings"], ["/transfer"]]);
});

it.each(["desktop", "router"])(
  "preserves a rejected %s navigation promise",
  async (kind) => {
    const failure = new Error("navigation rejected");
    const rejection = Promise.reject(failure);
    const observed = expect(rejection).rejects.toBe(failure);
    const logged = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mockDesktop = kind === "desktop";
    navigate.mockReturnValueOnce(rejection);

    navigateTo("/settings", navigate);
    await observed;
    expect(logged).not.toHaveBeenCalled();
  },
);

it("keeps synchronous router errors visible to the caller", () => {
  const failure = new Error("route failed");
  navigate.mockImplementationOnce(() => {
    throw failure;
  });
  expect(() => {
    navigateTo("/transfer", navigate);
  }).toThrow(failure);
});
