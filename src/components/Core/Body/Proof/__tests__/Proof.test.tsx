/** @jest-environment jsdom */
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
} from "@/test-utils/fakeRouterHistory";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { configure, runInAction } from "mobx";
import type { ReactNode } from "react";
import {
  quoteSeal,
  SealPinError,
  sendSeal,
  unlockForSeal,
} from "@/stores/proofSeal";
import type { TransactionStatus } from "@/stores/qrlStore";
import { deferred } from "@/test-utils/deferred";
import {
  CONTRACT,
  FEE,
  FP,
  ME,
  network,
  NONE,
  NOW,
  OTHER,
  proofWallet,
  sealedBy,
  UNKNOWN,
} from "@/test-utils/proof";
import { resolveNativeBack } from "@/utils/nativeBack";
import { lookUp, sealBy } from "@/utils/proof/lookup";
import { readFile } from "@/utils/proof/readFile";
import { rememberSealedFile, type SealedFile } from "@/utils/proof/sealedFiles";
import Proof from "../Proof";

jest.mock("react-router", () => ({
  ...mockRouterModule(),
  Link: ({ to, children }: { to: string; children?: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
jest.mock("@/router/router", () => ({
  ROUTES: jest.requireActual<typeof import("@/router/routes")>(
    "@/router/routes",
  ).ROUTES,
}));
// The index also loads the wallet's crypto, which jsdom cannot run.
jest.mock("@/utils", () => ({
  cn: jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn").cn,
}));
jest.mock("@/components/SEO/SEO", () => ({ SEO: () => null }));
let mockDesktop = false;
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
}));
/** The phone app the page runs in, or null for a browser. */
let mockPhone: "ios" | "android" | null = null;
/** What the app does with a request for a copy, or null for an app that saves none. */
let mockSaves: ((fingerprint: string) => Promise<boolean>) | null = null;
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => mockPhone !== null,
  isIOSNativeApp: () => mockPhone === "ios",
  nativeDeclaresAndroid: () => mockPhone === "android",
  nativeSavesFiles: () => mockSaves !== null,
  saveChosenFile: (fingerprint: string) =>
    mockSaves?.(fingerprint) ?? Promise.resolve(false),
}));
jest.mock("@/config/runtimeProfile", () => ({
  profileStorageKey: (key: string) => key,
}));
// The network table reads Vite's import.meta, which jest cannot load.
jest.mock("@/config", () => ({
  getExplorerAddressUrl: (address: string) =>
    `https://explorer.example/address/${address}`,
  getExplorerTxUrl: (hash: string) => `https://explorer.example/tx/${hash}`,
}));
jest.mock("@/utils/proof/readFile", () => ({ readFile: jest.fn() }));
jest.mock("@/utils/proof/lookup", () => ({
  ...jest.requireActual<typeof import("@/utils/proof/lookup")>(
    "@/utils/proof/lookup",
  ),
  lookUp: jest.fn(),
  sealBy: jest.fn(),
}));
jest.mock("@/stores/proofSeal", () => {
  class MockPinError extends Error {
    shown: unknown;
    constructor(mockShown: unknown) {
      super("pin");
      this.shown = mockShown;
    }
  }
  return {
    SEAL_WALLET_CHANGED: "Wallet changed while preparing the transaction",
    SealPinError: MockPinError,
    quoteSeal: jest.fn(),
    unlockForSeal: jest.fn(),
    sendSeal: jest.fn(),
  };
});
let mockQrlStore: ReturnType<typeof proofWallet>;
jest.mock("@/stores/store", () => ({
  useStore: () => ({ qrlStore: mockQrlStore }),
}));

const HASH = `0x${"7".repeat(128)}`;
const SITE = `https://myqrlproof.com/s/${FP}`;
/** NOW is 26 December 2026, 23:00 UTC. */
const DAY = "26 December 2026";
const PIN = "135790";

/** A finger, and no mouse. */
let touch = false;

const flush = (ms = 0) => act(() => jest.advanceTimersByTimeAsync(ms));
const move = async (status: Partial<TransactionStatus>) => {
  act(() => {
    runInAction(() => {
      mockQrlStore.transactionStatus = {
        ...mockQrlStore.transactionStatus,
        ...status,
      };
    });
  });
  await flush();
};
const open = async () => {
  render(<Proof />);
  await flush();
};
const file = (name = "Contract.pdf", text = "abc") => new File([text], name);
const choose = async (chosen: File = file()) => {
  fireEvent.change(screen.getByLabelText(/Choose a file|Check another file/), {
    target: { files: [chosen] },
  });
  await flush();
};
const headline = () => screen.getByRole("status").textContent;
const button = (name: string) => screen.queryByRole("button", { name });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await flush();
};
const pinCells = () => screen.queryAllByLabelText(/^PIN digit/);
const typePin = () => {
  const [first] = pinCells();
  if (!first) throw new Error("Expected a field for the PIN");
  fireEvent.paste(first, { clipboardData: { getData: () => PIN } });
};
const target = (name: string | RegExp) =>
  screen.getByRole("link", { name }).getAttribute("href");

beforeAll(() => {
  configure({ enforceActions: "never", useProxies: "always" });
  window.scrollTo = jest.fn();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: touch }),
  });
});
beforeEach(() => {
  jest.useFakeTimers({ now: NOW * 1000 });
  mockDesktop = false;
  mockPhone = null;
  mockSaves = null;
  touch = false;
  window.localStorage.clear();
  fakeHistory.reset("/proof");
  mockQrlStore = proofWallet();
  jest.mocked(readFile).mockReset().mockResolvedValue(FP);
  jest.mocked(lookUp).mockReset().mockResolvedValue(NONE);
  jest.mocked(sealBy).mockReset().mockResolvedValue(null);
  jest.mocked(quoteSeal).mockReset().mockResolvedValue(FEE);
  jest.mocked(unlockForSeal).mockReset().mockResolvedValue("test mnemonic");
  jest.mocked(sendSeal).mockReset().mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

describe("the start of the page", () => {
  it("says what a seal is worth, and what a test network is worth", async () => {
    await open();
    expect(screen.getByText("Seal a file today, prove the date later.")).toBeTruthy();
    expect(screen.getByText(/It does not replace a notary\./).textContent).toBe(
      "This proves a date. It does not replace a notary. A test network can be wiped, and your seals go with it.",
    );
    expect(button("Back to the start")).toBeNull();
    // The way back to Tools, on a phone. The side menu lists the page itself.
    expect(button("Back")?.parentElement?.className).toContain("md:hidden");
  });

  it("leaves the test network out on the main network", async () => {
    mockQrlStore.activeNetwork = { ...network, id: "MAIN_NET_V3" };
    await open();
    expect(screen.queryByText(/A test network can be wiped/)).toBeNull();
  });

  it("says so on a network without the contract, and takes no file there", async () => {
    const away = { ...network, proofContract: "" };
    mockQrlStore.activeNetwork = away;
    await open();
    expect(screen.getByRole("heading").textContent).toBe("MyQRLProof");
    expect(
      screen.getByText("MyQRLProof is not available on this network."),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/Choose a file/)).toBeNull();
    fireEvent.drop(window, {
      dataTransfer: { types: ["Files"], files: [file()] },
    });
    await flush();
    expect(readFile).not.toHaveBeenCalled();
    act(() => {
      runInAction(() => {
        mockQrlStore.activeNetwork = network;
      });
    });
    await flush();
    expect(screen.getByLabelText(/Choose a file/)).toBeTruthy();
    expect(screen.queryByText(/not available/)).toBeNull();
  });

  it("takes one file that is dropped anywhere, and says so when there are two", async () => {
    await open();
    const drop = async (...files: File[]) => {
      fireEvent.drop(window, { dataTransfer: { types: ["Files"], files } });
      await flush();
    };
    await drop(file("a"), file("b"));
    expect(screen.getByRole("alert").textContent).toMatch(/^One file at a time/);
    await drop(file("a"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(headline()).toBe("Nobody has sealed this file yet");
  });
});

describe("sealing a file", () => {
  it("shows the fee, takes the PIN, and says sealed once the contract does", async () => {
    await open();
    await choose();
    expect(headline()).toBe("Nobody has sealed this file yet");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2 }));
    expect(
      screen.getByText(`Checked up to block 7, on ${DAY} at 23:00 UTC.`),
    ).toBeTruthy();
    expect(screen.getByText("\u2248 0.00137 Quanta")).toBeTruthy();
    expect(screen.getByText("Ready for a seal")).toBeTruthy();
    expect(button("Seal this file")).toHaveProperty("disabled", true);

    typePin();
    await press("Seal this file");
    expect(unlockForSeal).toHaveBeenCalledWith(
      mockQrlStore,
      ME,
      PIN,
      expect.anything(),
    );
    expect(sendSeal).toHaveBeenCalledWith(
      mockQrlStore,
      { contract: CONTRACT, fingerprint: FP },
      { mnemonic: "test mnemonic", approvedFee: FEE.approved },
    );
    await move({ state: "pending", txHash: HASH });
    expect(headline()).toBe("On its way");
    expect(screen.getByText("Seal on its way")).toBeTruthy();
    expect(target(/^View transaction/)).toBe(`https://explorer.example/tx/${HASH}`);

    jest.mocked(lookUp).mockResolvedValue(sealedBy(ME, ME));
    await move({ state: "confirmed" });
    expect(headline()).toBe("Sealed");
    expect(
      screen.getByText(
        `Your seal is on the chain since ${DAY} at 23:00 UTC, in block 9. Keep this exact file: it is the one that the seal fits.`,
      ),
    ).toBeTruthy();
    expect(target("Print or share")).toBe(SITE);
    expect(pinCells()).toHaveLength(0);

    await press("Back to the start");
    expect(screen.getByRole("button", { name: /^Contract\.pdf/ }).textContent).toBe(
      `Contract.pdf${DAY} at 23:00 UTC`,
    );
  });

  it("empties the PIN after a wrong one, and says how often it may still be tried", async () => {
    const unlocking = deferred<string>();
    jest.mocked(unlockForSeal).mockReturnValueOnce(unlocking.promise);
    await open();
    await choose();
    typePin();
    await press("Seal this file");
    // Nobody changes the file while the PIN is being checked.
    const another = screen.getByLabelText("Check another file");
    expect(another).toHaveProperty("disabled", true);
    unlocking.reject(
      new SealPinError({ key: "settings:incorrectPin", count: 2 }),
    );
    await flush();
    expect(another).toHaveProperty("disabled", false);
    expect(screen.getByRole("alert").textContent).toBe(
      "Incorrect PIN. 2 attempts remaining.",
    );
    expect(pinCells().map((cell) => cell.getAttribute("value"))).toEqual(
      Array(6).fill(""),
    );
    expect(sendSeal).not.toHaveBeenCalled();
  });

  it("gives the reason when it fails, and claims nothing about the file", async () => {
    await open();
    await choose();
    typePin();
    await press("Seal this file");
    await move({ state: "failed", error: "The node is busy" });
    expect(headline()).toBe("Transaction failed");
    expect(screen.getByText("The node is busy")).toBeTruthy();
    await press("Back to the file");
    expect(headline()).toBe("Nobody has sealed this file yet");
    expect(pinCells()).toHaveLength(6);
  });

  it("asks for Quanta before it asks for a PIN", async () => {
    jest.mocked(quoteSeal).mockResolvedValue({ ...FEE, short: true });
    await open();
    await choose();
    expect(screen.getByRole("alert").textContent).toBe(
      "This account does not have enough Quanta for the network fee.",
    );
    expect(target("Get free test Quanta")).toBe("https://explorer.example/faucet");
    expect(pinCells()).toHaveLength(0);
    expect(button("Seal this file")).toBeNull();
  });

  it("leaves the PIN and the fee to an extension", async () => {
    mockQrlStore.activeAccountSource = "extension";
    await open();
    await choose();
    expect(
      screen.getByText("Your signer shows the network fee before you approve."),
    ).toBeTruthy();
    expect(pinCells()).toHaveLength(0);
    await press("Seal this file");
    expect(unlockForSeal).not.toHaveBeenCalled();
    await move({ state: "awaiting-approval" });
    expect(headline()).toBe("Waiting for approval");
    expect(button("Back to the start")).toHaveProperty("disabled", true);
  });

  it("shows the fee in the desktop app, and leaves the approval to its signer", async () => {
    mockDesktop = true;
    await open();
    await choose();
    expect(screen.getByText("≈ 0.00137 Quanta")).toBeTruthy();
    expect(pinCells()).toHaveLength(0);
    await press("Seal this file");
    expect(unlockForSeal).not.toHaveBeenCalled();
    await move({ state: "awaiting-approval" });
    expect(headline()).toBe("Waiting for approval");
    expect(
      screen.getByText("Approve this transaction in the MyQRLWallet desktop signer"),
    ).toBeTruthy();
  });

  it("asks for Quanta in the desktop app as well", async () => {
    mockDesktop = true;
    jest.mocked(quoteSeal).mockResolvedValue({ ...FEE, short: true });
    await open();
    await choose();
    expect(screen.getByRole("alert").textContent).toBe(
      "This account does not have enough Quanta for the network fee.",
    );
    expect(button("Seal this file")).toBeNull();
  });

  it("needs an account, and checks a file without one", async () => {
    mockQrlStore.activeAccount.accountAddress = "";
    await open();
    await choose();
    expect(headline()).toBe("Nobody has sealed this file yet");
    expect(
      screen.getByText("To seal a file you need an account in this wallet."),
    ).toBeTruthy();
    expect(pinCells()).toHaveLength(0);
  });

  it("does not ask for an account while the wallet is still being read", async () => {
    const needsAccount = "To seal a file you need an account in this wallet.";
    mockQrlStore.activeAccount.accountAddress = "";
    mockQrlStore.accountPending = "loading";
    await open();
    await choose();
    expect(screen.getByText("Nobody has sealed this file yet")).toBeTruthy();
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(screen.queryByText(needsAccount)).toBeNull();

    mockQrlStore.accountPending = "unreachable";
    await flush();
    expect(button("Retry")).toBeTruthy();
    expect(screen.queryByText(needsAccount)).toBeNull();

    act(() => {
      runInAction(() => {
        mockQrlStore.accountPending = null;
        mockQrlStore.activeAccount.accountAddress = ME;
      });
    });
    await flush();
    expect(button("Seal this file")).toBeTruthy();
    expect(pinCells()).not.toHaveLength(0);
  });
});

describe("checking a file", () => {
  /** Puts Contract.pdf into the list of this account. */
  const listed = (seal: SealedFile["seal"]) => {
    rememberSealedFile(
      { genesisHash: network.genesisHash, contract: CONTRACT, account: ME },
      {
        fingerprint: FP,
        name: "Contract.pdf",
        size: 3,
        asked: NOW * 1000,
        sent: true,
        seal,
      },
    );
  };
  const fromList = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Contract\.pdf/ }));
    await flush();
  };

  it("does not call it unsealed when the network gives no answer", async () => {
    jest.mocked(lookUp).mockResolvedValueOnce(UNKNOWN);
    await open();
    await choose();
    expect(headline()).toBe("Could not check");
    expect(screen.getByText("Not checked yet")).toBeTruthy();
    expect(screen.queryByText(/Nobody has sealed/)).toBeNull();
    expect(button("Seal this file")).toBeNull();
    jest.mocked(lookUp).mockResolvedValue(sealedBy(OTHER));
    await press("Try again");
    expect(headline()).toBe(`This file was sealed on ${DAY}`);
  });

  it("shows who sealed it, and opens the form for another seal on request", async () => {
    jest.mocked(lookUp).mockResolvedValue(sealedBy(OTHER));
    await open();
    await choose();
    expect(headline()).toBe(`This file was sealed on ${DAY}`);
    expect(
      screen.getByText(
        "At 23:00 UTC, in block 9. Not one byte has changed since.",
      ),
    ).toBeTruthy();
    const seals = screen.getByRole("heading", { name: "1 seal" }).parentElement;
    if (!seals) throw new Error("Expected the list of seals");
    expect(within(seals).getAllByRole("listitem")).toHaveLength(1);
    expect(seals.innerHTML).toContain(`https://explorer.example/address/${OTHER}`);
    expect(within(seals).queryByText(/You/)).toBeNull();
    expect(pinCells()).toHaveLength(0);
    await press("Add my seal");
    expect(pinCells()).toHaveLength(6);
  });

  it("shows a seal of others while the own one is on its way, and offers no second one", async () => {
    listed(null);
    jest.mocked(lookUp).mockResolvedValue(sealedBy(OTHER));
    await open();
    await choose();
    expect(headline()).toBe(`This file was sealed on ${DAY}`);
    expect(screen.getByText("Your seal is on its way.")).toBeTruthy();
    expect(button("Add my seal")).toBeNull();
    expect(pinCells()).toHaveLength(0);
    await flush(5 * 60_000);
    expect(screen.queryByText("Your seal is on its way.")).toBeNull();
    expect(button("Add my seal")).toBeTruthy();
  });

  it("links a seal from the list to no transaction of another page", async () => {
    listed(null);
    await open();
    await move({ state: "confirmed", txHash: HASH });
    await fromList();
    expect(headline()).toBe("On its way");
    expect(screen.queryByRole("link", { name: /^View transaction/ })).toBeNull();
    await flush(5 * 60_000);
    expect(button("Seal it again")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^View transaction/ })).toBeNull();
  });

  it("claims nothing about the bytes of a file from the list", async () => {
    listed({ time: NOW, block: 9 });
    jest.mocked(lookUp).mockResolvedValue(sealedBy(ME, ME));
    await open();
    await fromList();
    expect(headline()).toBe(`This file was sealed on ${DAY}`);
    expect(screen.queryByText(/Not one byte/)).toBeNull();
    // Every seal is their own, and the certificate names it.
    expect(screen.queryByRole("heading", { name: "1 seal" })).toBeNull();
    expect(screen.getByText("You")).toBeTruthy();
  });

  it("starts each file, and the start itself, at the top", async () => {
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    await open();
    root.scrollTop = 400;
    await choose();
    expect(root.scrollTop).toBe(0);
    root.scrollTop = 300;
    // A seal that arrives does not take the page away from somebody's eyes.
    jest.mocked(lookUp).mockResolvedValue(sealedBy(OTHER));
    act(() => {
      runInAction(() => {
        mockQrlStore.activeAccount.accountAddress = OTHER;
      });
    });
    await flush();
    expect(headline()).toBe(`This file was sealed on ${DAY}`);
    expect(root.scrollTop).toBe(300);
    await press("Back to the start");
    expect(root.scrollTop).toBe(0);
    root.remove();
  });

  it("links to the website only for the contract that the website reads", async () => {
    mockQrlStore.activeNetwork = {
      ...network,
      proofContract: `Q${"3".repeat(128)}`,
    };
    jest.mocked(lookUp).mockResolvedValue(sealedBy(ME, ME));
    await open();
    await choose();
    expect(headline()).toBe(`This file was sealed on ${DAY}`);
    expect(screen.queryByRole("link", { name: "Print or share" })).toBeNull();
  });
});

describe("on a phone", () => {
  const field = () => screen.getByLabelText(/Choose a file|Check another file/);
  const photo = () => file("IMG_0042.HEIC");
  const HINT = "A photo, a contract, anything";
  const SAVE = "Save this exact file";
  const sealIt = async () => {
    typePin();
    await press("Seal this file");
    jest.mocked(lookUp).mockResolvedValue(sealedBy(ME, ME));
    await move({ state: "confirmed", txHash: HASH });
    expect(headline()).toBe("Sealed");
  };
  beforeEach(() => {
    touch = true;
  });

  it("offers the file that was sealed in a browser, which may have converted it", async () => {
    await open();
    expect(field().getAttribute("accept")).toBeNull();
    expect(screen.getByText(HINT)).toBeTruthy();
    await choose(photo());
    expect(screen.getByText(/^Save this exact file as well\./)).toBeTruthy();
    expect(button(SAVE)).toBeTruthy();
    await sealIt();
    expect(button(SAVE)).toBeTruthy();
  });

  it.each([
    ["ios", "application/octet-stream"],
    ["android", null],
  ] as const)(
    "offers no copy in the %s app that cannot save one",
    async (phone, type) => {
      mockPhone = phone;
      await open();
      expect(field().getAttribute("accept")).toBe(type);
      expect(screen.queryByText(HINT)).toBeNull();
      await choose(photo());
      expect(field().getAttribute("accept")).toBe(type);
      expect(screen.getByText(/^Keep this exact file afterwards\./)).toBeTruthy();
      expect(button(SAVE)).toBeNull();
      await sealIt();
      expect(button(SAVE)).toBeNull();
    },
  );

  it("lets the Android app save the sealed photo, and says when it is there", async () => {
    const answers = [deferred<boolean>(), deferred<boolean>()] as const;
    const save = jest
      .fn<Promise<boolean>, [string]>()
      .mockReturnValueOnce(answers[0].promise)
      .mockReturnValueOnce(answers[1].promise);
    mockPhone = "android";
    mockSaves = save;
    await open();
    await choose(photo());
    expect(screen.getByText(/^Save this exact file as well\./)).toBeTruthy();
    await press(SAVE);
    expect(button(SAVE)?.hasAttribute("disabled")).toBe(true);
    answers[0].resolve(false);
    await flush();
    expect(screen.getByRole("alert").textContent).toMatch(/could not be saved/);
    expect(button(SAVE)?.hasAttribute("disabled")).toBe(false);
    await press(SAVE);
    expect(screen.queryByRole("alert")).toBeNull();
    answers[1].resolve(true);
    await flush();
    expect(button("Saved in Downloads")?.hasAttribute("disabled")).toBe(true);
    expect(save.mock.calls).toEqual([[FP], [FP]]);
    await sealIt();
    expect(button("Saved in Downloads")).toBeTruthy();
    // Another file has no copy yet.
    jest.mocked(lookUp).mockResolvedValue(NONE);
    await choose(photo());
    expect(button(SAVE)).toBeTruthy();
  });

  it.each([
    ["a browser", null, "IMG_0042.HEIC", ME, true],
    ["a browser", null, "IMG_0042.HEIC", null, false],
    ["the Android app", "android", "IMG_0042.HEIC", ME, true],
    ["the Android app", "android", "IMG_0042.HEIC", null, false],
    ["the Android app", "android", "Contract.pdf", ME, false],
    ["the iPhone app", "ios", "IMG_0042.HEIC", ME, false],
  ] as const)(
    "in %s (%s), %s that %s sealed earlier offers a copy: %s",
    async (_, phone, name, mine, offers) => {
      mockPhone = phone;
      if (phone === "android") mockSaves = () => Promise.resolve(true);
      jest.mocked(lookUp).mockResolvedValue(sealedBy(mine ?? OTHER, mine));
      await open();
      await choose(file(name));
      expect(headline()).toBe(`This file was sealed on ${DAY}`);
      expect(button(SAVE) !== null).toBe(offers);
    },
  );

  it("offers a copy of any other file in the Android app once it is sealed", async () => {
    mockPhone = "android";
    mockSaves = () => Promise.resolve(true);
    await open();
    await choose();
    expect(button(SAVE)).toBeNull();
    await sealIt();
    await press(SAVE);
    expect(button("Saved in Downloads")).toBeTruthy();
  });

  it.each([
    ["the Android app", "android", "", "IMG_0042.HEIC", true],
    ["the Android app", "android", "", "PXL_0042.dng", true],
    ["the Android app", "android", "", "clip.MP4", true],
    ["the Android app", "android", "", "contract.pdf", false],
    ["the iPhone app", "ios", "", "IMG_0042.HEIC", false],
    ["a browser on Android", null, "Linux; Android 17", "IMG_0042.HEIC", true],
    ["another browser", null, "Windows NT 10.0", "IMG_0042.HEIC", false],
  ] as const)(
    "%s (%s %s) with %s tells that Android can change it: %s",
    async (_, phone, system, name, tells) => {
      mockPhone = phone;
      const agent = jest
        .spyOn(window.navigator, "userAgent", "get")
        .mockReturnValue(`Mozilla/5.0 (${system})`);
      await open();
      await choose(file(name));
      agent.mockRestore();
      const words = screen.getByText(/^Did you expect a seal\?/).textContent;
      expect(words.includes("Android can remove the location")).toBe(tells);
    },
  );

  it("leaves the file before the page with Android's Back, and holds while the PIN is checked", async () => {
    mockPhone = "android";
    const navigate = jest.fn();
    const back = async () => {
      act(() => {
        expect(resolveNativeBack(navigate, "/proof")).toBe("handled");
      });
      await flush();
    };
    const unlocking = deferred<string>();
    jest.mocked(unlockForSeal).mockReturnValueOnce(unlocking.promise);
    await open();
    await choose();
    typePin();
    await press("Seal this file");
    await back();
    expect(headline()).toBe("Nobody has sealed this file yet");
    unlocking.reject(new SealPinError({ key: "settings:incorrectPin", count: 2 }));
    await flush();
    await back();
    expect(button("Back to the start")).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    await back();
    expect(navigate).toHaveBeenCalledWith("/tools", { replace: true });
  });
});
