/** @jest-environment jsdom */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import DesktopSettings from "../DesktopSettings";
import { applyLanguage, i18n } from "@/i18n";
import { languages } from "@/i18n/languages";
import { useLanguagePreference } from "@/i18n/useLanguagePreference";
import { LANGUAGE_STORAGE_KEY } from "@/i18n/preference";
import { logger } from "@/utils/log";

const mockOpenDesktopSettings = jest.fn(() => Promise.resolve());
const mockLock = jest.fn(() => Promise.resolve());

jest.mock("@/config/runtimeProfile", () => ({
  profileStorageKey: (key: string) => key,
}));
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => false }));
jest.mock("@/utils", () =>
  jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn"),
);
jest.mock("@/desktop/bridge", () => ({
  desktopSigner: {
    openDesktopSettings: () => mockOpenDesktopSettings(),
    lock: () => mockLock(),
  },
}));
let mockIsNarrow = false;
jest.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mockIsNarrow }));

const setLanguage = jest.fn();

function SettingsPage() {
  useLanguagePreference();
  return (
    <HelmetProvider>
      <DesktopSettings />
    </HelmetProvider>
  );
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockIsNarrow = false;
  localStorage.clear();
  Object.defineProperty(window, "qrlWallet", {
    configurable: true,
    value: { setLanguage },
  });
  await applyLanguage("en");
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "qrlWallet");
  jest.restoreAllMocks();
});

it.each(languages)(
  "renders only language, theme and native security controls in $code",
  async ({ code }) => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, JSON.stringify(code));
    const { container } = render(<SettingsPage />);
    await waitFor(() => {
      expect(i18n.resolvedLanguage).toBe(code);
    });
    const t = i18n.getFixedT(code, ["settings", "common"]);
    expect(
      screen.getByRole("heading", { name: t("common:settings"), level: 1 }),
    ).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: t("language") }),
    ).toHaveProperty("value", code);
    // Five languages and the three theme choices.
    expect(screen.getAllByRole("option")).toHaveLength(8);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(container.querySelectorAll("section")).toHaveLength(2);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    for (const key of [
      "changePin",
      "network",
      "autoLock",
      "showTokens",
      "showNfts",
      "export",
      "logoutHint",
      "version",
      "sessions",
    ] as const) {
      expect(screen.queryByText(t(key), { exact: true })).toBeNull();
    }
    expect(setLanguage).toHaveBeenLastCalledWith(code);
    expect(mockOpenDesktopSettings).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", {
        name: `${t("desktopSecurity")} ${t("desktopSecurityHint")}`,
      }),
    );
    await waitFor(() => {
      expect(mockOpenDesktopSettings).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("alert")).toBeNull();

    const next = code === "en" ? "de" : "en";
    fireEvent.change(screen.getByLabelText(t("language")), {
      target: { value: next },
    });
    const tNext = i18n.getFixedT(next, ["settings", "common"]);
    await waitFor(() => {
      expect(setLanguage).toHaveBeenLastCalledWith(next);
    });
    expect(await screen.findByLabelText(tNext("language"))).toHaveProperty(
      "value",
      next,
    );
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe(
      JSON.stringify(next),
    );
  },
);

it("shows a localized native settings error and clears it on retry", async () => {
  localStorage.setItem(LANGUAGE_STORAGE_KEY, '"de"');
  const failure = new Error("Window unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  mockOpenDesktopSettings.mockRejectedValueOnce(failure);
  render(<SettingsPage />);
  await screen.findByRole("combobox", { name: "Sprache" });
  fireEvent.click(screen.getByRole("button"));
  expect((await screen.findByRole("alert")).textContent).toBe(
    i18n.t("settings:desktopSecurityError"),
  );
  expect(report).toHaveBeenCalledWith(
    "Failed to open desktop security settings:",
    failure,
  );
  fireEvent.click(screen.getByRole("button"));
  await waitFor(() => {
    expect(mockOpenDesktopSettings).toHaveBeenCalledTimes(2);
  });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers the lock in a window too narrow for the side menu", async () => {
  mockIsNarrow = true;
  const failure = new Error("Signer unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  render(<SettingsPage />);
  await screen.findByRole("combobox", { name: "Language" });
  const lock = screen.getByRole("button", { name: "Lock wallet" });
  fireEvent.click(lock);
  expect(mockLock).toHaveBeenCalledTimes(1);
  expect(mockOpenDesktopSettings).not.toHaveBeenCalled();
  mockLock.mockRejectedValueOnce(failure);
  fireEvent.click(lock);
  await waitFor(() => {
    expect(report).toHaveBeenCalledWith(
      "Failed to lock desktop wallet:",
      failure,
    );
  });
});
