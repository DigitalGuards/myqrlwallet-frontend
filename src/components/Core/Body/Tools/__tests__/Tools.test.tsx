/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import Tools from "../Tools";

const mockNavigate = jest.fn();
jest.mock("react-router", () => ({ useNavigate: () => mockNavigate }));
jest.mock("@/router/router", () => ({
  ROUTES: { SETTINGS: "/settings", DAPP_SESSIONS: "/dapp-sessions" },
}));
jest.mock("@/desktop/bridge", () => ({ isDesktop: false }));
/** Whether the phone app has its own screen of connected dApps. */
let mockDAppsScreen = false;
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => mockDAppsScreen,
  openNativeDApps: () => mockDAppsScreen,
}));
/** The MyQRLProof contract of the active network. */
let mockProof = "";
jest.mock("@/stores/store", () => ({
  useStore: () => ({
    qrlStore: { activeNetwork: { proofContract: mockProof } },
  }),
}));
jest.mock("@/components/Core/Layout/PageShell", () => ({
  PageShell: ({ title, children }: { title: ReactNode; children: ReactNode }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));

afterEach(() => {
  cleanup();
  mockNavigate.mockReset();
  mockProof = "";
  mockDAppsScreen = false;
});

it("lists each tool with a line about it and opens its page", () => {
  render(<Tools />);
  expect(screen.getByRole("heading", { name: "Tools" })).toBeTruthy();
  const rows = screen.getAllByRole("button");
  expect(rows.map((row) => row.textContent)).toEqual([
    "ContactsAddresses you have saved",
    "dAppsSites connected to your wallet",
    "Create a tokenYour own token on the QRL network",
  ]);
  for (const row of rows) fireEvent.click(row);
  expect(mockNavigate.mock.calls).toEqual([
    ["/address-book"],
    ["/dapp-sessions"],
    ["/create-token"],
  ]);
});

it("leaves the connected dApps to the phone app's own screen", () => {
  mockDAppsScreen = true;
  render(<Tools />);
  for (const row of screen.getAllByRole("button")) fireEvent.click(row);
  expect(mockNavigate.mock.calls).toEqual([
    ["/address-book"],
    ["/create-token"],
  ]);
});

it("has a row for Proof where the network has the contract", () => {
  mockProof = `Q${"b".repeat(128)}`;
  render(<Tools />);
  expect(screen.getAllByRole("button")).toHaveLength(4);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Proof Seal a file today, prove the date later",
    }),
  );
  expect(mockNavigate).toHaveBeenCalledWith("/proof");
});
