/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import MobileNav from "../MobileNav";
import { AppSidebar } from "../app-sidebar";
import { pageBack } from "@/router/pageBack";
import { ROUTES, type RoutePath } from "@/router/routes";

/**
 * This opens every entry of the real side menu and the real phone bar and
 * checks the Back table agrees: a page the phone's bar links to has no Back,
 * and a page only the side menu lists shows it on a phone only. A new menu
 * entry cannot quietly break either.
 */

const mockNavigate = jest.fn((_path: string): void => undefined);
let mockDesktop = false;
/** The MyQRLProof contract of the active network. */
let mockProof = "";
jest.mock("react-router", () => ({
  useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: "/" }),
}));
jest.mock("@/router/router", () => ({
  ROUTES: jest.requireActual<typeof import("@/router/routes")>(
    "@/router/routes",
  ).ROUTES,
}));
jest.mock("@/utils/logout", () => ({ handleLogout: jest.fn() }));
jest.mock("@/utils/logoutRemoves", () => ({
  logoutRemoves: () => new Promise(() => undefined),
}));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
  desktopSigner: { lock: () => Promise.resolve() },
}));
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => false,
  openNativeDApps: () => false,
}));
jest.mock("@/stores/store", () => ({
  useStore: () => ({
    dappConnectStore: { sessionCount: 0 },
    qrlStore: {
      activeAccount: { accountAddress: "" },
      activeNetwork: { proofContract: mockProof },
    },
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
  mockNavigate.mockClear();
  mockDesktop = false;
  mockProof = "";
});
afterEach(cleanup);

const routePaths = new Set<string>(Object.values(ROUTES));
const isRoute = (path: string): path is RoutePath => routePaths.has(path);

/** Opens every entry and returns where each one went, in its order. */
function menuTargets(menu: ReactNode): RoutePath[] {
  render(<>{menu}</>);
  // Log out and Lock end the session: they open no page.
  for (const button of screen.getAllByRole("button")) fireEvent.click(button);
  return mockNavigate.mock.calls.map(([path]) => {
    if (!isRoute(path)) throw new Error(`${path} is not a route`);
    return path;
  });
}

const PHONE_BAR = [
  ROUTES.HOME,
  ROUTES.ACCOUNT_LIST,
  ROUTES.TOOLS,
  ROUTES.SETTINGS,
];
const SIDE_MENU = [
  ROUTES.HOME,
  ROUTES.ACCOUNT_LIST,
  ROUTES.TRANSFER,
  ROUTES.ADDRESS_BOOK,
  ROUTES.DAPP_SESSIONS,
  ROUTES.CREATE_TOKEN,
  ROUTES.SETTINGS,
];

it("links the phone's bar to pages without Back only", () => {
  const targets = menuTargets(<MobileNav />);
  expect(targets).toEqual(PHONE_BAR);
  for (const target of targets)
    expect([target, pageBack(target)]).toEqual([target, undefined]);
});

it.each([false, true])(
  "shows no Back beside the side menu that lists the page (desktop: %s)",
  (desktop) => {
    mockDesktop = desktop;
    const targets = menuTargets(<AppSidebar />);
    expect(targets).toEqual(SIDE_MENU);
    for (const target of targets)
      expect([target, pageBack(target)?.phoneOnly ?? "no Back"]).toEqual([
        target,
        PHONE_BAR.some((path) => path === target) ? "no Back" : true,
      ]);
  },
);

it.each([false, true])(
  "lists Proof among the tools where the network has the contract (desktop: %s)",
  (desktop) => {
    mockDesktop = desktop;
    mockProof = `Q${"b".repeat(128)}`;
    expect(menuTargets(<AppSidebar />)).toEqual(
      SIDE_MENU.flatMap((path) =>
        path === ROUTES.CREATE_TOKEN ? [ROUTES.PROOF, path] : [path],
      ),
    );
    expect(pageBack(ROUTES.PROOF)).toMatchObject({
      fallback: ROUTES.TOOLS,
      phoneOnly: true,
    });
  },
);
