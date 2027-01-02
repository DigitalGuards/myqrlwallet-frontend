/** @jest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { observable, runInAction } from "mobx";
import { useEffect } from "react";
import type { TransactionStatus } from "@/stores/qrlStore";
import type { SendSigner } from "@/utils/sendStatus";
import type { ApprovedFee } from "@/utils/web3/feePolicy";
import { copyToClipboard } from "@/utils/nativeApp";
import { reportError } from "@/utils/reportError";
import Transfer from "../Transfer";
import { SendStatus } from "../SendStatus";

import { decryptStoredSeedWithPin } from "@/utils/crypto";
import { getRemainingAttempts, checkLockout } from "@/utils/crypto/pinAttemptTracker";

const FROM = `Q${"1".repeat(128)}`;
const TO = `Q${"2".repeat(128)}`;
const CONTRACT = `Q${"3".repeat(128)}`;
const HASH = `0x${"a".repeat(128)}`;
const NEXT_HASH = `0x${"c".repeat(128)}`;
const mockFetchBalance = jest.fn<Promise<unknown>, []>();
jest.mock("@/utils/reportError", () => ({ reportError: jest.fn() }));
const mockNavigate = jest.fn();
let mockDesktop = false;
let mockAsset = "native";
let mockStore: ReturnType<typeof fixture>;

jest.mock("react-router", () => ({
  useLocation: () => ({ state: null }),
  useNavigate: () => mockNavigate,
  useSearchParams: () => [new URLSearchParams({ asset: mockAsset }), jest.fn()],
}));
jest.mock("@/stores/store", () => ({ useStore: () => mockStore }));
jest.mock("@/utils", () => ({
  log: jest.fn(),
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
}));
jest.mock("@/router/router", () => ({
  ROUTES: {
    HOME: "/",
    IMPORT_ACCOUNT: "/import",
    TRANSACTION_HISTORY: "/tx-history",
  },
}));
jest.mock("@/config", () => ({
  QRL_PROVIDER: {
    TEST_NET: {
      url: "https://rpc.example",
      explorer: "https://explorer.example",
    },
  },
  getExplorerAddressUrl: () => "https://explorer.example/address",
  getExplorerTxUrl: (hash: string) => `https://explorer.example/tx/${hash}`,
}));
jest.mock("@/desktop/bridge", () => ({
  get isDesktop() {
    return mockDesktop;
  },
}));
jest.mock("@/utils/storage", () => ({
  StorageUtil: {
    getBlockChain: () => Promise.resolve("TEST_NET"),
    getEncryptedSeed: () => Promise.resolve("fixture"),
  },
}));
jest.mock("@/utils/crypto", () => ({
  DeviceCredentialUnavailableError: class extends Error {},
  decryptStoredSeedWithPin: jest.fn(() => Promise.resolve({ mnemonic: "fixture" })),
  getAddressFromMnemonicAsync: () => Promise.resolve(`Q${"1".repeat(128)}`),
}));
jest.mock("@/utils/nativeWalletMutation", () => ({
  walletMutations: { captureGeneration: () => 0, isCurrent: () => true },
}));
jest.mock("@/utils/nativeApp", () => ({
  copyToClipboard: jest.fn(() => Promise.resolve(true)),
  openExternalUrl: jest.fn(),
  isInNativeApp: () => false,
  isIPhone: () => false,
  requestQRScan: jest.fn(),
  subscribeToNativeMessages: () => jest.fn(),
  triggerHaptic: jest.fn(),
}));
jest.mock("@/utils/web3", () => ({
  fetchBalance: () => mockFetchBalance(),
  isValidQrlAddress: () => true,
}));
jest.mock("@/hooks/useNetworkQrnsRecipient", () => ({
  useNetworkQrnsRecipient: () => ({
    status: "success",
    address: `Q${"2".repeat(128)}`,
    bindingKey: "recipient",
    captureSubmission: (input: string) => ({
      input,
      address: `Q${"2".repeat(128)}`,
      bindingKey: "recipient",
    }),
    revalidateSubmission: () => `Q${"2".repeat(128)}`,
  }),
}));
function MockFee({ onQuote }: { onQuote: (fee: ApprovedFee) => void }) {
  useEffect(() => {
    onQuote({
      gasLimit: 21000n,
      quote: { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n },
    });
  }, [onQuote]);
  return null;
}
jest.mock("../GasFeeNotice/GasFeeNotice", () => ({ GasFeeNotice: MockFee }));
jest.mock("../../AddressBook/AddressBookPicker", () => ({
  AddressBookPicker: () => null,
}));
jest.mock("@/components/SEO/SEO", () => ({ SEO: () => null }));
jest.mock("@/components/UI/PinInput/PinInput", () => ({
  PinInput: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (value: string) => void;
  }) => (
    <input
      aria-label="PIN"
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    />
  ),
}));

function idle(): TransactionStatus {
  return {
    state: "idle",
    txHash: null,
    receipt: null,
    error: null,
  };
}
function fixture(signer: SendSigner, token: boolean) {
  mockDesktop = signer === "desktop";
  mockAsset = token ? CONTRACT : "native";
  const qrlStore = observable(
    {
      activeAccount: { accountAddress: FROM },
      activeAccountSource: signer === "desktop" ? "seed" : signer,
      qrlConnection: { blockchain: "TEST_NET" },
      qrlInstance: {},
      getAccountBalance: () => "10",
      estimateNativeTransferFee: () => Promise.resolve("0.001"),
      transactionStatus: idle(),
      resetTransactionStatus: () => {
        runInAction(() => {
          qrlStore.transactionStatus = idle();
        });
      },
      signAndSendTransaction: jest.fn<Promise<boolean>, unknown[]>(),
      sendTransactionViaProvider: jest.fn<Promise<boolean>, unknown[]>(),
    },
    { signAndSendTransaction: false, sendTransactionViaProvider: false },
  );
  const tokenStore = {
    visibleTokenList: [
      {
        address: CONTRACT,
        name: "Token",
        symbol: "TOK",
        decimals: 6,
        amount: "10",
      },
    ],
    sendToken: jest.fn<Promise<boolean>, unknown[]>(),
  };
  const fail = () => {
    runInAction(() => {
      qrlStore.transactionStatus = {
        ...idle(),
        state: signer === "seed" ? "failed" : "rejected",
        error:
          signer === "seed"
            ? "Node rejected the transaction"
            : "The approval request was cancelled.",
      };
    });
    return Promise.resolve(false);
  };
  qrlStore.signAndSendTransaction.mockImplementation(fail);
  qrlStore.sendTransactionViaProvider.mockImplementation(fail);
  tokenStore.sendToken.mockImplementation(fail);
  return { qrlStore, tokenStore };
}

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  localStorage.clear();
  mockFetchBalance.mockResolvedValue(10000000n);
  jest.mocked(decryptStoredSeedWithPin).mockResolvedValue({ mnemonic: "fixture", hexSeed: "00" });
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: MockResizeObserver,
  });
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: jest.fn(),
  });
  mockStore = fixture("mobile", false);
});
afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

it.each<SendSigner>(["extension", "mobile", "desktop"])(
  "names the %s approval surface and reviewed values",
  (signer) => {
    const state: TransactionStatus = {
      ...idle(),
      state: "awaiting-approval",
      details: {
        from: FROM,
        to: TO,
        amount: "1.234567",
        asset: "Quanta",
        signer,
        blockchain: "TEST_NET",
      },
    };
    render(<SendStatus status={state} onBack={jest.fn()} />);
    expect(screen.getByRole("heading").textContent).toBe(
      "Waiting for approval",
    );
    expect(
      screen.getByText(
        signer === "extension"
          ? "Approve this transaction in the MyQRLWallet extension"
          : signer === "mobile"
            ? "Approve this transaction in the MyQRLWallet app on your phone"
            : "Approve this transaction in the MyQRLWallet desktop signer",
      ),
    ).toBeTruthy();
    expect(screen.getByText("1.234567 Quanta")).toBeTruthy();
    expect(screen.getByLabelText(`QRL address ${TO}`)).toBeTruthy();
    expect(
      screen.queryByText(/submitted|broadcast|included in a block/i),
    ).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  },
);

it.each(["pending", "confirmed", "failed", "timeout"] as const)(
  "calls a payment with a hash sent and offers no way back to the form (%s)",
  (state) => {
    render(
      <SendStatus
        status={{ ...idle(), state, txHash: HASH, error: "Specific outcome" }}
        onBack={jest.fn()}
      />,
    );
    expect(screen.getByRole("heading").textContent).toBe("Signed and sent");
    expect(screen.getByText(/waiting to be included in a block/)).toBeTruthy();
    expect(screen.queryByText("Specific outcome")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  },
);

it.each([false, true])(
  "keeps form values after every signer's unsuccessful send (token=%s)",
  async (token) => {
    for (const signer of ["seed", "extension", "mobile", "desktop"] as const) {
      mockStore = fixture(signer, token);
      render(<Transfer />);
      await act(() => {
        fireEvent.change(screen.getByPlaceholderText("QRL address or QNS name"), {
          target: { value: TO },
        });
        fireEvent.change(screen.getByPlaceholderText("Enter amount"), {
          target: { value: "1.234567" },
        });
        if (signer === "seed")
          fireEvent.change(screen.getByLabelText("PIN"), {
            target: { value: "123456" },
          });
        return Promise.resolve();
      });
      const submit = screen.getByRole("button", {
        name: token ? "Send TOK" : "Send Quanta",
      });
      await waitFor(() => {
        expect(submit.hasAttribute("disabled")).toBe(false);
      });
      await act(() => {
        fireEvent.click(submit);
        return Promise.resolve();
      });
      expect(screen.getByRole("heading").textContent).toBe(
        signer === "seed" ? "Transaction failed" : "Transaction rejected",
      );
      await act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Back to form" }));
        return Promise.resolve();
      });
      expect(screen.getByDisplayValue(TO)).toBeTruthy();
      expect(screen.getByDisplayValue("1.234567")).toBeTruthy();
      const send = token
        ? mockStore.tokenStore.sendToken
        : signer === "mobile" || signer === "extension"
          ? mockStore.qrlStore.sendTransactionViaProvider
          : mockStore.qrlStore.signAndSendTransaction;
      expect(send).toHaveBeenCalledTimes(1);
      cleanup();
    }
  },
);

/** Sets the shared status the way a send or its receipt does. */
function setStatus(patch: Partial<TransactionStatus>) {
  act(() => {
    runInAction(() => {
      mockStore.qrlStore.transactionStatus = { ...idle(), ...patch };
    });
  });
}

it("hands a payment over to the history once, as soon as it has its hash", () => {
  render(<Transfer />);
  setStatus({ state: "preparing" });
  setStatus({ state: "awaiting-approval" });
  expect(mockNavigate).not.toHaveBeenCalled();
  setStatus({ state: "pending", txHash: HASH });
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith("/tx-history", { replace: true });
  expect(screen.getByRole("heading").textContent).toBe("Signed and sent");
  setStatus({ state: "confirmed", txHash: HASH });
  expect(mockNavigate).toHaveBeenCalledTimes(1);
});

it.each(["pending", "confirmed", "failed", "timeout"] as const)(
  "is a form for the next payment while an earlier one is %s",
  (state) => {
    setStatus({ state, txHash: HASH });
    render(<Transfer />);
    expect(screen.getByPlaceholderText("Enter amount")).toBeTruthy();
    expect(mockNavigate).not.toHaveBeenCalled();
    setStatus({ state: "pending", txHash: NEXT_HASH });
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith("/tx-history", {
      replace: true,
    });
  },
);

it("cancels the form without ending the wait for an earlier payment", () => {
  setStatus({ state: "pending", txHash: HASH });
  const waiting = mockStore.qrlStore.transactionStatus;
  render(<Transfer />);
  fireEvent.change(screen.getByPlaceholderText("Enter amount"), {
    target: { value: "1.234567" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByDisplayValue("1.234567")).toBeNull();
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith("/");
  expect(mockStore.qrlStore.transactionStatus).toBe(waiting);
});

it("reports a hand-over that could not open the history", async () => {
  const error = new Error("Navigation failed");
  mockNavigate.mockRejectedValueOnce(error);
  render(<Transfer />);
  setStatus({ state: "pending", txHash: HASH });
  await waitFor(() => {
    expect(reportError).toHaveBeenCalledWith(
      "Failed to open the history:",
      error,
    );
  });
  expect(screen.getByRole("heading").textContent).toBe("Signed and sent");
});

it.each(["rejected", "failed"] as const)(
  "shows the %s reason and a return action",
  (state) => {
    const onBack = jest.fn();
    render(
      <SendStatus
        status={{ ...idle(), state, error: "Specific outcome" }}
        onBack={onBack}
      />,
    );
    expect(screen.getByText("Specific outcome")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to form" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  },
);

it("keeps a shared pending status without a hash in preparation", () => {
  render(
    <SendStatus
      status={{ ...idle(), state: "pending" }}
      onBack={jest.fn()}
    />,
  );
  expect(screen.getByRole("heading").textContent).toBe("Preparing transaction");
  expect(screen.queryByText(/signed and broadcast/i)).toBeNull();
  expect(screen.queryByRole("button", { name: "Back to form" })).toBeNull();
});

describe.each([false, true])("returning during a send (token=%s)", (token) => {
  it("keeps form values when leaving an approval", async () => {
    mockStore = fixture("extension", token);
    const send = token
      ? mockStore.tokenStore.sendToken
      : mockStore.qrlStore.sendTransactionViaProvider;
    send.mockImplementation(() => {
      runInAction(() => {
        mockStore.qrlStore.transactionStatus = {
          ...idle(),
          state: "awaiting-approval",
        };
      });
      return new Promise<boolean>(() => undefined);
    });
    render(<Transfer />);
    await act(() => {
      fireEvent.change(screen.getByPlaceholderText("QRL address or QNS name"), {
        target: { value: TO },
      });
      fireEvent.change(screen.getByPlaceholderText("Enter amount"), {
        target: { value: "1.234567" },
      });
      return Promise.resolve();
    });
    const submit = screen.getByRole("button", {
      name: token ? "Send TOK" : "Send Quanta",
    });
    await waitFor(() => {
      expect(submit.hasAttribute("disabled")).toBe(false);
    });
    await act(() => {
      fireEvent.click(submit);
      return Promise.resolve();
    });
    expect(screen.getByRole("heading").textContent).toBe(
      "Waiting for approval",
    );
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Back to form" }));
      return Promise.resolve();
    });
    expect(mockStore.qrlStore.transactionStatus.state).toBe("idle");
    expect(screen.getByDisplayValue(TO)).toBeTruthy();
    expect(screen.getByDisplayValue("1.234567")).toBeTruthy();
    expect(
      screen.getByDisplayValue("1.234567").hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen
        .getByRole("button", { name: token ? "Send TOK" : "Send Quanta" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

it.each([false, true])(
  "limits wrong PINs for transfers (token=%s)",
  async (token) => {
    mockStore = fixture("seed", token);
    jest
      .mocked(decryptStoredSeedWithPin)
      .mockRejectedValue(
        Object.assign(new Error("Incorrect PIN"), { code: "INCORRECT_PIN" }),
      );
    render(<Transfer />);
    fireEvent.change(screen.getByPlaceholderText("QRL address or QNS name"), {
      target: { value: TO },
    });
    fireEvent.change(screen.getByPlaceholderText("Enter amount"), {
      target: { value: "1" },
    });
    for (let attempt = 1; attempt <= 6; attempt++) {
      fireEvent.change(screen.getByLabelText("PIN"), {
        target: { value: `99999${attempt}` },
      });
      const submit = screen.getByRole("button", {
        name: token ? "Send TOK" : "Send Quanta",
      });
      await waitFor(() => {
        expect(submit.hasAttribute("disabled")).toBe(false);
      });
      await act(() => {
        fireEvent.click(submit);
        return Promise.resolve();
      });
      const failures = Math.min(attempt, 5);
      expect(getRemainingAttempts()).toBe(5 - failures);
      expect(decryptStoredSeedWithPin).toHaveBeenCalledTimes(failures);
      expect(
        screen.getByText(
          attempt >= 5
            ? "Too many failed attempts. Please wait 15 minutes."
            : `Incorrect PIN. ${5 - attempt} attempt${attempt === 4 ? "" : "s"} remaining.`,
        ),
      ).toBeTruthy();
    }
    expect(checkLockout().isLocked).toBe(true);
    expect(mockStore.qrlStore.signAndSendTransaction).not.toHaveBeenCalled();
    expect(mockStore.tokenStore.sendToken).not.toHaveBeenCalled();
  },
);

it.each([false, true])("surfaces a rejected remote send and retains the entered values (token=%s)", async (token) => {
  mockStore = fixture("mobile", token);
  const send = token ? mockStore.tokenStore.sendToken : mockStore.qrlStore.sendTransactionViaProvider;
  send.mockRejectedValueOnce(new Error("Signer disconnected"));
  render(<Transfer />);
  fireEvent.change(screen.getByPlaceholderText("QRL address or QNS name"), { target: { value: TO } });
  fireEvent.change(screen.getByPlaceholderText("Enter amount"), { target: { value: "1.234567" } });
  const submit = screen.getByRole("button", { name: token ? "Send TOK" : "Send Quanta" });
  await waitFor(() => { expect(submit.hasAttribute("disabled")).toBe(false); });
  fireEvent.click(submit);
  expect(await screen.findByText("Transfer failed: Signer disconnected")).toBeTruthy();
  expect(screen.getByDisplayValue(TO)).toBeTruthy();
  expect(screen.getByDisplayValue("1.234567")).toBeTruthy();
  expect(send).toHaveBeenCalledTimes(1);
});

it("rejects a malformed token balance and leaves the balance at zero", async () => {
  mockStore = fixture("mobile", true);
  mockFetchBalance.mockResolvedValueOnce({ balance: "10000000" });
  render(<Transfer />);
  await waitFor(() => {
    expect(reportError).toHaveBeenCalledWith("Error fetching token balance:", new Error("Invalid token balance."));
  });
  expect(screen.getByText("0.0 TOK")).toBeTruthy();
  expect(mockStore.tokenStore.sendToken).not.toHaveBeenCalled();
});

it("reports failed address copying", async () => {
  const error = new Error("Clipboard unavailable");
  jest.mocked(copyToClipboard).mockRejectedValueOnce(error);
  render(<Transfer />);
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await waitFor(() => { expect(reportError).toHaveBeenCalledWith("Failed to copy address:", error); });
});
