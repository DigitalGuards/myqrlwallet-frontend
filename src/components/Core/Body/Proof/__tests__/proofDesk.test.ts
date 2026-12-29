/** @jest-environment jsdom */
import { configure, runInAction } from "mobx";
import {
  quoteSeal,
  SEAL_WALLET_CHANGED,
  SealPinError,
  sendSeal,
  unlockForSeal,
} from "@/stores/proofSeal";
import type QrlStore from "@/stores/qrlStore";
import type { TransactionStatus } from "@/stores/qrlStore";
import { deferred } from "@/test-utils/deferred";
import { malformed } from "@/test-utils/malformed";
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
import { lookUp, sealBy, type Answer } from "@/utils/proof/lookup";
import { readFile } from "@/utils/proof/readFile";
import {
  readSealedFiles,
  rememberSealedFile,
  type SealedFile,
} from "@/utils/proof/sealedFiles";
import { ProofDesk } from "../proofDesk";

let mockDesktop = false;
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
}));
const mockSave = jest.fn<Promise<boolean>, [string]>();
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => false,
  saveChosenFile: (fingerprint: string) => mockSave(fingerprint),
}));
jest.mock("@/config/runtimeProfile", () => ({
  profileStorageKey: (key: string) => key,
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

const HASH = `0x${"7".repeat(128)}`;
const SCOPE = { genesisHash: "0xabc", contract: CONTRACT, account: ME };

let store: ReturnType<typeof proofWallet>;
let desk: ProofDesk;
let end: () => void;

const flush = () => jest.advanceTimersByTimeAsync(0);
const move = (status: Partial<TransactionStatus>) => {
  runInAction(() => {
    store.transactionStatus = { ...store.transactionStatus, ...status };
  });
};
const file = (name = "Contract.pdf", text = "abc") => new File([text], name);
const entry = (more: Partial<SealedFile> = {}): SealedFile => ({
  fingerprint: FP,
  name: "Contract.pdf",
  size: 3,
  asked: NOW * 1000,
  sent: true,
  seal: null,
  ...more,
});

beforeAll(() => {
  configure({ enforceActions: "never", useProxies: "always" });
});
beforeEach(async () => {
  jest.useFakeTimers({ now: NOW * 1000 });
  mockDesktop = false;
  window.localStorage.clear();
  jest.mocked(readFile).mockReset().mockResolvedValue(FP);
  jest.mocked(lookUp).mockReset().mockResolvedValue(NONE);
  jest.mocked(sealBy).mockReset().mockResolvedValue(null);
  jest.mocked(quoteSeal).mockReset().mockResolvedValue(FEE);
  jest.mocked(unlockForSeal).mockReset().mockResolvedValue("test mnemonic");
  jest.mocked(sendSeal).mockReset().mockImplementation(() => {
    move({ state: "preparing" });
    return Promise.resolve(true);
  });
  store = proofWallet();
  // The desk reads a handful of fields, and the fixture has exactly those.
  desk = new ProofDesk(malformed<QrlStore>(store));
  end = desk.start();
  await flush();
});
afterEach(() => {
  end();
  jest.useRealTimers();
});

describe("a file on the desk", () => {
  it("is read, asked for, and offered a seal with its price", async () => {
    const reading = deferred<string>();
    jest.mocked(readFile).mockReturnValueOnce(reading.promise);
    const taken = desk.take([file()]);
    expect(desk.stage).toBe("reading");
    jest.mocked(readFile).mock.calls[0]?.[1](0.5);
    expect(desk.desk).toMatchObject({ part: 0.5, file: { size: 3 } });
    const asking = deferred<Answer>();
    jest.mocked(lookUp).mockReturnValueOnce(asking.promise);
    reading.resolve(FP);
    await flush();
    expect(desk.stage).toBe("asking");
    asking.resolve(NONE);
    await taken;
    await flush();
    expect(desk.stage).toBe("none");
    expect(desk.offers).toBe(true);
    expect(desk.fee).toBe(FEE);
    expect(lookUp).toHaveBeenCalledWith(
      {
        contract: CONTRACT,
        chainId: "0x7e7e",
        genesisHash: network.genesisHash,
        url: network.url,
      },
      FP,
      ME,
    );
  });

  it.each([
    ["several", [file(), file("b")]],
    ["empty", [file("folder", "")]],
  ])("is refused when it is %s", async (problem, files) => {
    await desk.take(files);
    expect(desk.desk).toEqual({ step: "empty", problem });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("that cannot be read says so, and the next one still counts", async () => {
    jest.mocked(readFile).mockRejectedValueOnce(new Error("gone"));
    await desk.take([file()]);
    expect(desk.desk).toEqual({ step: "empty", problem: "unreadable" });

    const slow = deferred<string>();
    jest.mocked(readFile).mockReturnValueOnce(slow.promise);
    void desk.take([file("slow")]);
    const signal = jest.mocked(readFile).mock.calls[1]?.[2];
    await desk.take([file("quick")]);
    expect(signal?.aborted).toBe(true);
    slow.resolve("9".repeat(128));
    await flush();
    expect(desk.desk).toMatchObject({ fingerprint: FP, file: { name: "quick" } });
  });

  it("never shows a late answer for an earlier file", async () => {
    const late = deferred<Answer>();
    jest.mocked(lookUp).mockReturnValueOnce(late.promise);
    void desk.take([file("first")]);
    await flush();
    jest.mocked(readFile).mockResolvedValueOnce("9".repeat(128));
    await desk.take([file("second")]);
    late.resolve(sealedBy(OTHER));
    await flush();
    expect(desk.stage).toBe("none");
  });

  it("that could not be checked is not called unsealed, and offers no seal", async () => {
    jest.mocked(lookUp).mockResolvedValueOnce(UNKNOWN);
    await desk.take([file()]);
    expect(desk.stage).toBe("unknown");
    expect(desk.offers).toBe(false);
    await desk.seal("1234");
    // A second look works.
    await desk.check();
    expect(desk.stage).toBe("none");
  });

  it("is saved once at a time, and a late answer says nothing about the next file", async () => {
    const saving = deferred<boolean>();
    mockSave.mockReset().mockReturnValueOnce(saving.promise);
    await desk.save();
    expect(mockSave).not.toHaveBeenCalled();
    await desk.take([file("photo.jpg")]);
    const saved = desk.save();
    await desk.save();
    expect(desk.copy).toBe("saving");
    expect(mockSave.mock.calls).toEqual([[FP]]);
    await desk.take([file("another.jpg")]);
    expect(desk.copy).toBeNull();
    saving.resolve(true);
    await saved;
    expect(desk.copy).toBeNull();
  });

  it("sealed by others can be sealed too, on request", async () => {
    jest.mocked(lookUp).mockResolvedValue(sealedBy(OTHER));
    await desk.take([file()]);
    expect(desk.stage).toBe("sealed");
    expect(desk.offers).toBe(false);
    expect(quoteSeal).not.toHaveBeenCalled();
    desk.offer();
    await flush();
    expect(desk.fee).toBe(FEE);
  });

  it("sealed by this account elsewhere gets its name into the list", async () => {
    jest.mocked(lookUp).mockResolvedValue(sealedBy(ME, ME));
    await desk.take([file()]);
    expect(desk.files).toEqual([entry({ seal: { time: NOW, block: 9 } })]);
    desk.offer();
    desk.close();
    expect(desk.stage).toBe("empty");
    const [listed] = desk.files;
    if (!listed) throw new Error("Expected a file in the list");
    desk.open(listed);
    await flush();
    expect(desk.desk).toMatchObject({ step: "known", file: { blob: null } });
    expect(desk.files).toHaveLength(1);
  });

  it("is asked for again when the account or the network changes", async () => {
    await desk.take([file()]);
    jest.mocked(lookUp).mockResolvedValue(sealedBy(OTHER, OTHER));
    runInAction(() => {
      store.activeAccount.accountAddress = OTHER;
    });
    expect(desk.stage).toBe("asking");
    await flush();
    expect(lookUp).toHaveBeenLastCalledWith(expect.anything(), FP, OTHER);
    expect(desk.stage).toBe("sealed");
    runInAction(() => {
      store.activeNetwork = { ...network, proofContract: "" };
    });
    await flush();
    expect(desk.stage).toBe("unknown");
  });
});

describe("sealing", () => {
  const sealedNow = () => {
    jest.mocked(lookUp).mockResolvedValue(sealedBy(ME, ME));
  };
  const sending = async () => {
    await desk.take([file()]);
    await flush();
    await desk.seal("1234");
    expect(desk.stage).toBe("preparing");
  };

  it("signs the price that was on the screen, and says sealed when the contract does", async () => {
    await sending();
    expect(sendSeal).toHaveBeenCalledWith(
      store,
      { contract: CONTRACT, fingerprint: FP },
      { mnemonic: "test mnemonic", approvedFee: FEE.approved },
    );
    expect(desk.files).toEqual([]);
    move({ state: "pending", txHash: HASH });
    expect(desk.stage).toBe("way");
    expect(desk.files).toEqual([entry()]);

    // The receipt is there, and the node that answers lags behind.
    move({ state: "confirmed" });
    await flush();
    expect(desk.stage).toBe("way");
    expect(desk.fresh).toBe(false);
    sealedNow();
    await jest.advanceTimersByTimeAsync(2500);
    expect(desk.stage).toBe("sealed");
    expect(desk.fresh).toBe(true);
    expect(desk.files).toEqual([entry({ seal: { time: NOW, block: 9 } })]);
    expect(store.transactionStatus.state).toBe("idle");
  });

  it("takes nothing from an earlier send that left its result behind", async () => {
    const receipt = {
      transactionHash: HASH,
      blockHash: HASH,
      blockNumber: 9n,
      gasUsed: 1n,
      status: 0n,
    };
    for (const earlier of [
      { state: "failed", receipt },
      { state: "confirmed", receipt: { ...receipt, status: 1n } },
      { state: "pending", receipt: null },
    ] as const) {
      await desk.take([file()]);
      await flush();
      move({ ...earlier, txHash: HASH });
      jest.mocked(lookUp).mockClear();
      await desk.seal("1234");
      await jest.advanceTimersByTimeAsync(15_000);
      // Asked once, before signing. The file waits for this seal's own answer.
      expect(lookUp).toHaveBeenCalledTimes(1);
      expect(readSealedFiles(SCOPE)).toEqual([
        expect.objectContaining({ fingerprint: FP, sent: false, seal: null }),
      ]);
      expect(desk.stage).toBe("preparing");
      desk.close();
    }
  });

  it("does not call it sealed when the contract never shows it", async () => {
    await sending();
    move({ state: "pending", txHash: HASH });
    jest.mocked(lookUp).mockResolvedValue(UNKNOWN);
    move({ state: "confirmed" });
    await jest.advanceTimersByTimeAsync(15_000);
    expect(desk.stage).toBe("unread");
    expect(desk.fresh).toBe(false);
    sealedNow();
    await desk.confirm();
    expect(desk.stage).toBe("sealed");
  });

  it("finds the seal by itself when the wait for the receipt ended", async () => {
    await sending();
    move({ state: "pending", txHash: HASH });
    move({ state: "timeout" });
    expect(desk.stage).toBe("late");
    sealedNow();
    jest.mocked(sealBy).mockResolvedValue({ time: NOW, block: 9 });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(desk.stage).toBe("sealed");
    expect(desk.fresh).toBe(true);
  });

  it("shows a wrong PIN beside the PIN, and sends nothing", async () => {
    await desk.take([file()]);
    await flush();
    const shown = { key: "settings:incorrectPin" as const, count: 2 };
    jest.mocked(unlockForSeal).mockRejectedValueOnce(new SealPinError(shown));
    await desk.seal("9999");
    expect(desk.pinError).toEqual(shown);
    expect(desk.stage).toBe("none");
    expect(desk.fee).toBe(FEE);
    expect(sendSeal).not.toHaveBeenCalled();
  });

  it("stops when the wallet changed while the PIN was checked", async () => {
    await desk.take([file()]);
    await flush();
    jest
      .mocked(unlockForSeal)
      .mockRejectedValueOnce(new Error(SEAL_WALLET_CHANGED));
    await desk.seal("1234");
    expect(desk.pinError).toEqual({ key: "transfer:walletChanged" });
    expect(sendSeal).not.toHaveBeenCalled();
    await flush();
    expect(desk.fee).toBe(FEE);
  });

  it.each([
    ["the seal is there by now", () => sealedBy(ME, ME), "sealed"],
    ["the network does not answer", () => UNKNOWN, "unknown"],
  ])("sends nothing when %s", async (_name, answer, stage) => {
    await desk.take([file()]);
    await flush();
    jest.mocked(lookUp).mockResolvedValueOnce(answer());
    await desk.seal("1234");
    expect(desk.stage).toBe(stage);
    expect(sendSeal).not.toHaveBeenCalled();
  });

  it("waits for the price, and for one seal at a time", async () => {
    jest.mocked(quoteSeal).mockRejectedValueOnce(new Error("no estimate"));
    await desk.take([file()]);
    await flush();
    expect(desk.feeError).toBe("no estimate");
    await desk.seal("1234");
    expect(unlockForSeal).not.toHaveBeenCalled();
    await desk.quote();
    void desk.seal("1234");
    void desk.seal("1234");
    await flush();
    expect(sendSeal).toHaveBeenCalledTimes(1);
    // A file dropped by accident does not break it off.
    await desk.take([file("other")]);
    expect(desk.stage).toBe("preparing");
  });

  it("sends nothing after the page was left", async () => {
    await desk.take([file()]);
    await flush();
    const unlocking = deferred<string>();
    jest.mocked(unlockForSeal).mockReturnValueOnce(unlocking.promise);
    void desk.seal("1234");
    end();
    unlocking.resolve("test mnemonic");
    await flush();
    expect(sendSeal).not.toHaveBeenCalled();
    expect(readSealedFiles(SCOPE)).toEqual([]);
  });

  it("gives the store's reason when it stops, and offers the new price", async () => {
    await sending();
    move({ state: "failed", error: "The fee went up" });
    expect(desk.stage).toBe("stopped");
    const dearer = { ...FEE, expected: 6n };
    jest.mocked(quoteSeal).mockResolvedValue(dearer);
    desk.back();
    await flush();
    expect(desk.stage).toBe("none");
    expect(desk.fee).toBe(dearer);
    expect(store.transactionStatus.state).toBe("idle");
  });

  it("lets the extension sign, without a price of its own", async () => {
    store.activeAccountSource = "extension";
    await desk.take([file()]);
    await flush();
    expect(quoteSeal).not.toHaveBeenCalled();
    await desk.seal("");
    expect(unlockForSeal).not.toHaveBeenCalled();
    expect(sendSeal).toHaveBeenCalledWith(store, expect.anything(), null);
    move({ state: "awaiting-approval" });
    expect(desk.stage).toBe("approve");
    expect(desk.busy).toBe(true);
    // Approved in the end, long after somebody went back.
    desk.back();
    await flush();
    expect(desk.files).toEqual([]);
    jest.mocked(sealBy).mockResolvedValue({ time: NOW, block: 9 });
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(desk.files).toEqual([entry({ seal: { time: NOW, block: 9 } })]);
  });

  it("lets the signer of the desktop app sign, and names the price itself", async () => {
    end();
    mockDesktop = true;
    desk = new ProofDesk(malformed<QrlStore>(store));
    end = desk.start();
    const pricing = deferred<typeof FEE>();
    jest.mocked(quoteSeal).mockReturnValueOnce(pricing.promise);
    await desk.take([file()]);
    await flush();
    await desk.seal("");
    expect(sendSeal).not.toHaveBeenCalled();
    pricing.resolve(FEE);
    await flush();
    expect(desk.fee).toBe(FEE);
    await desk.seal("");
    expect(unlockForSeal).not.toHaveBeenCalled();
    expect(sendSeal).toHaveBeenCalledWith(
      store,
      { contract: CONTRACT, fingerprint: FP },
      null,
    );
    move({ state: "awaiting-approval" });
    expect(desk.stage).toBe("approve");
  });
});

describe("a seal that is on its way", () => {
  it("still shows when the file is opened again, and turns into a seal by itself", async () => {
    rememberSealedFile(SCOPE, entry());
    window.dispatchEvent(new Event("storage"));
    await desk.take([file()]);
    expect(desk.stage).toBe("way");
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(desk.stage).toBe("late");
    jest.mocked(sealBy).mockResolvedValue({ time: NOW, block: 9 });
    jest.mocked(lookUp).mockResolvedValue(sealedBy(ME, ME));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(desk.stage).toBe("sealed");
    expect(desk.files).toEqual([entry({ seal: { time: NOW, block: 9 } })]);
  });

  it("is not paid for twice when others have sealed the file as well", async () => {
    jest.mocked(lookUp).mockResolvedValue(sealedBy(OTHER));
    rememberSealedFile(SCOPE, entry());
    window.dispatchEvent(new Event("storage"));
    await desk.take([file()]);
    expect(desk.stage).toBe("sealed");
    expect(desk.waits).toBe(true);
    desk.offer();
    await flush();
    await desk.seal("1234");
    expect(unlockForSeal).not.toHaveBeenCalled();
    expect(sendSeal).not.toHaveBeenCalled();

    // It never came, so the file can be sealed after all.
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(desk.waits).toBe(false);
    await desk.seal("1234");
    expect(sendSeal).toHaveBeenCalledTimes(1);
  });

  it("can be given up, and the file is offered a seal again", async () => {
    rememberSealedFile(SCOPE, entry({ asked: NOW * 1000 - 6 * 60_000 }));
    window.dispatchEvent(new Event("storage"));
    desk.open(entry());
    await flush();
    expect(desk.stage).toBe("late");
    desk.again();
    await flush();
    expect(desk.stage).toBe("none");
    expect(desk.offers).toBe(true);
    expect(desk.fee).toEqual(FEE);
    expect(readSealedFiles(SCOPE)).toEqual([]);
  });
});

describe("an account without enough Quanta", () => {
  it("gets a new price by itself, and keeps the last one up meanwhile", async () => {
    jest.mocked(quoteSeal).mockResolvedValue({ ...FEE, short: true });
    await desk.take([file()]);
    await flush();
    expect(desk.fee?.short).toBe(true);
    const next = deferred<typeof FEE>();
    jest.mocked(quoteSeal).mockReturnValueOnce(next.promise);
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(desk.fee?.short).toBe(true);
    next.resolve(FEE);
    await flush();
    expect(desk.fee?.short).toBe(false);
    jest.mocked(quoteSeal).mockClear();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(quoteSeal).not.toHaveBeenCalled();
  });
});

describe("the list", () => {
  it("drops what the network refused, and what never came", async () => {
    await desk.take([file()]);
    await flush();
    await desk.seal("1234");
    move({ state: "pending", txHash: HASH });
    move({
      state: "failed",
      receipt: {
        transactionHash: HASH,
        blockHash: HASH,
        blockNumber: 9n,
        gasUsed: 1n,
        status: 0n,
      },
    });
    expect(desk.stage).toBe("stopped");
    expect(readSealedFiles(SCOPE)).toEqual([]);

    rememberSealedFile(SCOPE, entry({ asked: Date.now() - 25 * 3600 * 1000 }));
    jest.mocked(sealBy).mockRejectedValueOnce(new Error("offline"));
    await desk.settle();
    expect(desk.files).toHaveLength(1);
    await desk.settle();
    expect(desk.files).toEqual([]);
  });

  it("shows the newest first and asks only while something is on its way", async () => {
    const old = { time: NOW - 500, block: 2 };
    rememberSealedFile(SCOPE, entry({ seal: old }));
    rememberSealedFile(
      SCOPE,
      entry({ fingerprint: "9".repeat(128), asked: NOW * 1000 - 900_000, seal: { time: NOW - 900, block: 1 } }),
    );
    window.dispatchEvent(new Event("storage"));
    expect(desk.files.map(({ seal }) => seal?.block)).toEqual([2, 1]);
    jest.mocked(sealBy).mockClear();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(sealBy).not.toHaveBeenCalled();
  });
});
