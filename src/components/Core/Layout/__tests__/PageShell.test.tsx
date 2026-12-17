/** @jest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { PageShell } from "../PageShell";
import { Card } from "@/components/UI/Card";
import { SEO } from "@/components/SEO/SEO";

jest.mock("@/utils", () => ({
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));

afterEach(cleanup);

it.each([
  ["default", "max-w-2xl"],
  ["wide", "max-w-3xl"],
] as const)(
  "places the heading before the card at %s width",
  (width, maxWidth) => {
    const { container } = render(
      <PageShell title="Accounts" subtitle="Manage your wallets" width={width}>
        <Card>Account content</Card>
      </PageShell>,
    );
    const heading = screen.getByRole("heading", { level: 1, name: "Accounts" });
    const content = screen.getByText("Account content");
    const frame = heading.closest("header")?.parentElement;
    expect(frame?.classList.contains(maxWidth)).toBe(true);
    expect(frame?.classList.contains("px-4")).toBe(true);
    expect(frame?.classList.contains("pt-8")).toBe(true);
    expect(frame?.classList.contains("pb-8")).toBe(true);
    expect(
      heading.compareDocumentPosition(content) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(content.contains(heading)).toBe(false);
    expect(screen.getByText("Manage your wallets").closest("header")).toBe(
      heading.closest("header"),
    );
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    // A menu destination: no Back unless the page asks for one.
    expect(container.querySelector("[data-page-back]")).toBeNull();
  },
);

it("puts a sub-page's Back on its own row above the heading", () => {
  render(
    <PageShell
      title="Disclaimer"
      back={<button type="button">Back</button>}
      action={<button type="button">Add</button>}
    >
      <Card>Legal text</Card>
    </PageShell>,
  );
  const heading = screen.getByRole("heading", { level: 1, name: "Disclaimer" });
  const back = screen.getByRole("button", { name: "Back" });
  const header = heading.closest("header");
  // First in the page frame, outside the heading row, which keeps its
  // action beside the title.
  expect(header?.parentElement?.firstElementChild).toBe(back);
  expect(header?.contains(back)).toBe(false);
  expect(screen.getByRole("button", { name: "Add" }).closest("header")).toBe(
    header,
  );
});

it("keeps the optional action in the wrapping heading row and preserves its handler", () => {
  const add = jest.fn();
  render(
    <PageShell title="Address Book" action={<button onClick={add}>Add</button>}>
      <Card>Recipients</Card>
    </PageShell>,
  );
  const heading = screen.getByRole("heading", { level: 1 });
  const button = screen.getByRole("button", { name: "Add" });
  expect(button.closest("header")).toBe(heading.closest("header"));
  expect(heading.closest("header")?.classList.contains("flex-wrap")).toBe(true);
  expect(button.parentElement?.classList.contains("ml-auto")).toBe(true);
  expect(heading.closest("header")?.querySelector("p")).toBeNull();
  fireEvent.click(button);
  expect(add).toHaveBeenCalledTimes(1);
});

it("lets a compact title keep its action on the row unless a subtitle needs it", () => {
  const view = render(
    <PageShell compactTitle title="Active account" action={<span>Badge</span>}>
      <Card>Balance</Card>
    </PageShell>,
  );
  const column = () => {
    const element = screen.getByRole("heading", { level: 1 }).parentElement;
    if (!element) throw new Error("The title column is missing");
    return element;
  };
  // A small reserve for the title, so a narrow phone keeps the action beside it.
  expect(column().classList.contains("flex-[1_1_8rem]")).toBe(true);
  expect(column().classList.contains("flex-[1_1_16rem]")).toBe(false);

  view.rerender(
    <PageShell
      compactTitle
      title="Start"
      subtitle="Create or import an account"
      action={<span>Badge</span>}
    >
      <Card>Setup</Card>
    </PageShell>,
  );
  expect(column().classList.contains("flex-[1_1_16rem]")).toBe(true);
  expect(column().classList.contains("flex-[1_1_8rem]")).toBe(false);

  view.rerender(
    <PageShell title="Address Book" action={<span>Add</span>}>
      <Card>Recipients</Card>
    </PageShell>,
  );
  expect(column().classList.contains("flex-[1_1_16rem]")).toBe(true);
});

it("uses the default width and preserves status announcements in a rich title", () => {
  render(
    <PageShell title={<span aria-live="polite">Waiting for approval</span>}>
      <Card>Transaction details</Card>
    </PageShell>,
  );
  const heading = screen.getByRole("heading", {
    level: 1,
    name: "Waiting for approval",
  });
  expect(heading.querySelector('[aria-live="polite"]')).toBeTruthy();
  expect(heading.closest('[data-page-shell="default"]')).toBeTruthy();
});

it("updates the document and social titles when navigating between shells", async () => {
  const view = render(
    <HelmetProvider>
      <PageShell title="Address Book" seoTitle="Address Book">
        <Card>Recipients</Card>
      </PageShell>
    </HelmetProvider>,
  );
  await waitFor(() => {
    expect(document.title).toBe("Address Book | MyQRLWallet");
  });
  view.rerender(
    <HelmetProvider>
      <PageShell
        title="dApp connections"
        width="wide"
        seoTitle="dApp Connections"
      >
        <Card>Sessions</Card>
      </PageShell>
    </HelmetProvider>,
  );
  await waitFor(() => {
    expect(document.title).toBe("dApp Connections | MyQRLWallet");
  });
  expect(
    document
      .querySelector('meta[property="og:title"]')
      ?.getAttribute("content"),
  ).toBe("dApp Connections | MyQRLWallet");
  expect(
    document
      .querySelector('meta[name="twitter:title"]')
      ?.getAttribute("content"),
  ).toBe("dApp Connections | MyQRLWallet");
});

it("preserves route metadata when the route supplies its own SEO", async () => {
  render(
    <HelmetProvider>
      <SEO
        title="Create Account"
        description="Create a quantum-resistant account."
      />
      <PageShell title="Create new account">
        <Card>Password fields</Card>
      </PageShell>
    </HelmetProvider>,
  );
  await waitFor(() => {
    expect(document.title).toBe("Create Account | MyQRLWallet");
  });
  expect(
    document.querySelector('meta[name="description"]')?.getAttribute("content"),
  ).toBe("Create a quantum-resistant account.");
});
