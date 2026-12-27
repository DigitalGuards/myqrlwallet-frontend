/** @jest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { DONATION_ADDRESS } from "@/config/donation";
import Layout from "../Layout";

jest.mock("@/components/UI/sidebar", () => ({
  SidebarProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/components/Core/Layout/app-sidebar", () => ({
  AppSidebar: () => null,
}));
jest.mock("@/components/Core/Layout/MobileNav", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/Core/Layout/Footer", () => ({
  __esModule: true,
  default: () => null,
  FooterLinks: () => null,
}));
jest.mock("@/components/Core/Header/MyQRLWalletLogo/MyQRLWalletLogo", () => ({
  __esModule: true,
  default: () => null,
}));

afterEach(cleanup);

// The address stands on the settings page only.
it("adds no donation address around a page", () => {
  render(<Layout>the page</Layout>);
  expect(screen.getByRole("main").textContent).toBe("the page");
  expect(document.body.textContent).not.toContain(DONATION_ADDRESS);
});
