/** @jest-environment jsdom */
import { createHash } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DONATION_ADDRESS } from "@/config/donation";
import DonationLine from "../DonationLine";
import { copyToClipboard } from "@/utils/nativeApp";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock("@/utils/nativeApp", () => ({ copyToClipboard: jest.fn(() => Promise.resolve(true)) }));
jest.mock("@/utils/log", () => ({ logger: { error: jest.fn() } }));

const mockFlags = { embedded: false, native: false, desktop: false };
jest.mock("@/utils/embeddedRuntime", () => ({
  get IS_EMBEDDED_BUILD() {
    return mockFlags.embedded;
  },
}));
jest.mock("@/config/runtimeProfile", () => ({
  get IS_NATIVE_BUILD() {
    return mockFlags.native;
  },
}));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockFlags.desktop;
  },
}));


afterEach(() => {
  cleanup();
  mockFlags.embedded = false;
  mockFlags.native = false;
  mockFlags.desktop = false;
});

describe("donation address", () => {
  it("is the exact string and its checksum verifies", () => {
    expect(DONATION_ADDRESS).toBe(
      "Q010600f1aa482a9f0ef3f5bc1f31c11a2e4a5632820e0ef74c0aa139d1b0efeabbda19fff05d22",
    );
    const bytes = Buffer.from(DONATION_ADDRESS.slice(1), "hex");
    expect(bytes).toHaveLength(39);
    const digest = createHash("sha256").update(bytes.subarray(0, 35)).digest();
    expect(digest.subarray(digest.length - 4).toString("hex")).toBe(
      DONATION_ADDRESS.slice(-8),
    );
  });
});

describe("DonationLine", () => {
  it("shows the label and full address and copies the exact address", async () => {
    render(<DonationLine />);
    expect(screen.getByText("donationAddressLabel")).toBeTruthy();
    expect(screen.getByText(DONATION_ADDRESS)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "copyDonationAddress" }));
    await waitFor(() => {
      expect(copyToClipboard).toHaveBeenCalledWith(DONATION_ADDRESS);
    });
    await screen.findByRole("button", { name: "donationAddressCopied" });
  });

  it.each(["embedded", "native", "desktop"] as const)("renders nothing in the %s build", (flag) => {
    mockFlags[flag] = true;
    const { container } = render(<DonationLine />);
    expect(container.textContent).toBe("");
    expect(container.innerHTML).not.toContain(DONATION_ADDRESS);
  });
});
