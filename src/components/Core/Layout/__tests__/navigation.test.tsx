/** @jest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import MobileNav from "../MobileNav";
import { AppSidebar } from "../app-sidebar";
import { handleLogout } from "@/utils/logout";
import { desktopSigner } from "@/desktop/bridge";
import { deferred } from "@/test-utils/deferred";
import { logger } from "@/utils/log";

const mockNavigate = jest.fn(
  (_path: string): void | Promise<void> => undefined,
);
let mockDesktop = false;
let mockInApp = false;
let mockPathname = "/";
let mockSessions = 0;
jest.mock("react-router", () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: mockPathname }),
}));
jest.mock("@/utils/logout", () => ({ handleLogout: jest.fn() }));
jest.mock("@/utils/logoutRemoves", () => ({
  logoutRemoves: () => Promise.resolve("wallet"),
}));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  desktopSigner: { lock: jest.fn() },
}));
const mockOpenNativeSettings = jest.fn();
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => mockInApp,
  openNativeSettings: () => {
    mockOpenNativeSettings();
  },
}));
jest.mock("@/router/router", () => ({
  ROUTES: jest.requireActual<typeof import("@/router/routes")>(
    "@/router/routes",
  ).ROUTES,
}));
jest.mock("@/stores/store", () => ({
  useStore: () => ({
    dappConnectStore: { sessionCount: mockSessions },
    qrlStore: { activeAccount: { accountAddress: "" }, activeNetwork: undefined },
  }),
}));
jest.mock("mobx-react-lite", () => ({
  observer: (component: unknown) => component,
}));
jest.mock("../../Header/MyQRLWalletLogo/MyQRLWalletLogo", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/UI/sidebar", () => {
  const Container = ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    Sidebar: Container,
    SidebarContent: Container,
    SidebarFooter: Container,
  };
});

beforeEach(() => {
  jest.resetAllMocks();
  mockDesktop = false;
  mockInApp = false;
  mockPathname = "/";
  mockSessions = 0;
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

/** Opens the question from the menu, which logs nobody out by itself. */
async function openQuestion(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await Promise.resolve();
  });
  screen.getByRole("dialog", { name: "Log out of this browser?" });
  expect(handleLogout).not.toHaveBeenCalled();
}

it("keeps logout and its navigation fire-and-forget", async () => {
  const navigation = deferred<undefined>();
  const logout = deferred<undefined>();
  const failure = new Error("Navigation unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  const order: string[] = [];
  mockNavigate.mockImplementationOnce(() => {
    order.push("navigate");
    return navigation.promise;
  });
  jest.mocked(handleLogout).mockImplementationOnce((navigate) => {
    order.push("logout");
    navigate("/");
    order.push("after navigation");
    return logout.promise;
  });
  render(<AppSidebar />);
  await openQuestion();
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  expect(order).toEqual(["logout", "navigate", "after navigation"]);
  expect(mockNavigate).toHaveBeenCalledWith("/");
  await act(async () => {
    navigation.reject(failure);
    logout.resolve(undefined);
    await logout.promise;
  });
  expect(report).toHaveBeenCalledWith(
    "Failed to navigate after logout:",
    failure,
  );
  expect(handleLogout).toHaveBeenCalledTimes(1);
});

it("reports logout rejection", async () => {
  const failure = new Error("Logout failed");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  jest.mocked(handleLogout).mockRejectedValueOnce(failure);
  render(<AppSidebar />);
  await openQuestion();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await Promise.resolve();
  });
  expect(report).toHaveBeenCalledWith("Error during logout:", failure);
  expect(mockNavigate).not.toHaveBeenCalled();
});

it("reports desktop lock rejection without logging out", async () => {
  mockDesktop = true;
  const failure = new Error("Signer unavailable");
  const report = jest
    .spyOn(logger, "error")
    .mockImplementation(() => undefined);
  jest.mocked(desktopSigner).lock.mockRejectedValueOnce(failure);
  render(<AppSidebar />);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Lock" }));
    await Promise.resolve();
  });
  expect(report).toHaveBeenCalledWith(
    "Failed to lock desktop wallet:",
    failure,
  );
  expect(handleLogout).not.toHaveBeenCalled();
});

const names = () =>
  screen.getAllByRole("button").map((button) => button.textContent);
const litNames = () =>
  screen
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-current") === "page")
    .map((button) => button.textContent);

it("gives the phone's bar four places and no way to log out", () => {
  render(<MobileNav />);
  expect(names()).toEqual(["Home", "Accounts", "Tools", "Settings"]);
});

it("lists the places, the tools, Settings and Log out in the side menu", () => {
  render(<AppSidebar />);
  expect(names()).toEqual([
    "Home",
    "Accounts",
    "Send",
    "Contacts",
    "dApps",
    "Create a token",
    "Settings",
    "Log out",
  ]);
  const tools = within(screen.getByRole("group", { name: "Tools" }));
  expect(
    tools.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Contacts", "dApps", "Create a token"]);
});

it("locks from the last row of the desktop app", async () => {
  mockDesktop = true;
  const lock = jest
    .spyOn(desktopSigner, "lock")
    .mockReturnValueOnce(new Promise(() => undefined));
  render(<AppSidebar />);
  expect(names().slice(-2)).toEqual(["Settings", "Lock"]);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Lock" }));
    await Promise.resolve();
  });
  expect(lock).toHaveBeenCalledTimes(1);
});

it("ends with Settings in the phone app, which has a screen of its own", () => {
  mockInApp = true;
  render(<AppSidebar />);
  expect(names().slice(-1)).toEqual(["Settings"]);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  expect(mockOpenNativeSettings).toHaveBeenCalledTimes(1);
  expect(mockNavigate).not.toHaveBeenCalled();
});

it.each([
  ["/transfer", "Home", "Send"],
  ["/address-book", "Tools", "Contacts"],
  ["/settings", "Settings", "Settings"],
])("lights one entry on %s", (pathname, phone, sideMenu) => {
  mockPathname = pathname;
  const bar = render(<MobileNav />);
  expect(litNames()).toEqual([phone]);
  bar.unmount();
  render(<AppSidebar />);
  expect(litNames()).toEqual([sideMenu]);
});

it("counts the connected dApps in the desktop app", () => {
  mockSessions = 2;
  const web = render(<AppSidebar />);
  expect(screen.getByRole("button", { name: "dApps" })).toBeTruthy();
  web.unmount();
  mockDesktop = true;
  render(<AppSidebar />);
  expect(
    screen.getByRole("button", { name: "dApps 2 connected dApps" }).textContent,
  ).toBe("dApps2");
});
