/** @jest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { configure, observable } from "mobx";
import DAppApprovalModal from "../DAppApprovalModal";
import DAppConnectConsentModal from "../DAppConnectConsentModal";
import DAppConnectStore from "@/stores/dappConnectStore";
import { dappConnectService } from "@/services/dappConnect/DAppConnectService";
import { RequestHandler } from "@/services/dappConnect/RequestHandler";
import { desktopSigner } from "@/desktop/bridge";
import { quoteFees, type FeeQuote } from "@/stores/qrlStore";
import type { SignatureResult } from "@/desktop/bridge";
import type { PendingDAppRequest } from "@/services/dappConnect/types";

import { decryptStoredSeedWithPin } from "@/utils/crypto";
import { APPROVAL_ARMING_MS, APPROVAL_REARM_EVENT, notifyApprovalLocked } from "@/hooks/useArmingWindow";
import { checkLockout, getRemainingAttempts } from "@/utils/crypto/pinAttemptTracker";
import { PinVerificationError } from "@/utils/crypto/verifyPinWithLimit";
import { logger } from "@/utils/log";
import StorageUtil from "@/utils/storage/storage";
import { deferred } from "@/test-utils/deferred";
import { SignTypedDataParamsSchema } from "@/utils/signing";
import { vaultCalldata, vaultPayload, vaultReviewTime, vaultTestAddress } from "@/utils/signing/__tests__/quantaVaultFixtures";
import { recognizeVaultRequest, vaultApprovalBlocked } from "@/utils/signing/quantaVault";
import { QRL_ZERO_ADDRESS } from "@/utils/web3/address";
import type { TokenInterface } from "@/constants/tokens";
import { isRecord } from "@/utils/guards";
let mockNativePin = "";
let mockInNativeApp = false;
let mockDesktop = true;
const address = `Q${"a".repeat(128)}`;
const mockTokenStore: { tokenList: TokenInterface[] } = { tokenList: [] };
let mockDappStore: DAppConnectStore;
let rejectRequestSpy: jest.SpiedFunction<typeof dappConnectService.rejectRequest>;
let approveRequestSpy: jest.SpiedFunction<typeof dappConnectService.approveRequest>;
let mockActiveNetwork: { name: string } | undefined;
const mockQrlStore = {
  activeAccount: observable({ accountAddress: address }),
  qrlConnection: { blockchain: "TEST_NET" },
  qrlAccounts: { isLoading: false },
  qrlInstance: { requestManager: { send: () => Promise.resolve("0x301825") } },
  get activeNetwork() { return mockActiveNetwork; },
  assertNetworkReady: jest.fn(() => Promise.resolve()),
};
let mockV3Profile = false;

// The arming window is real only where a test turns it on.
let mockRealArming = false;
jest.mock("@/hooks/useArmingWindow", () => {
  const actual = jest.requireActual<typeof import("@/hooks/useArmingWindow")>("@/hooks/useArmingWindow");
  return {
    ...actual,
    useArmingWindow: (ms?: number) =>
      mockRealArming ? actual.useArmingWindow(ms) : { armed: true, isArmed: () => true, rearm: () => undefined },
  };
});
jest.mock("@/stores/store", () => ({
  useStore: () => ({
    dappConnectStore: mockDappStore,
    qrlStore: mockQrlStore,
    tokenStore: mockTokenStore,
  }),
}));
jest.mock("react-router", () => ({ useNavigate: () => jest.fn() }));
jest.mock("@/stores/qrlStore", () => ({
  quoteFees: jest.fn(),
}));
jest.mock("@/services/dappConnect/DAppConnectService", () => ({
  DEFAULT_RELAY_URL: "https://relay.example",
  dappConnectService: {
    setHandlers: jest.fn(),
    getActiveSessions: () => [],
    reconnectAll: () => Promise.resolve(),
    rejectRequest: jest.fn(),
    approveRequest: jest.fn(),
    sessionNetworkError: jest.fn(() => null),
  },
}));
jest.mock("@/services/dappConnect/qrUri", () => ({
  parseConnectionURI: () => Promise.resolve({ relayUrl: "https://relay.example" }),
}));
jest.mock("@/desktop/bridge", () => ({
  ...jest.requireActual<typeof import("@/desktop/bridge")>("@/desktop/bridge"),
  get isDesktop() { return mockDesktop; },
}));
jest.mock("@/config", () => ({
  getExplorerTxUrl: () => "https://explorer.example/tx",
}));
jest.mock("@/config/runtimeProfile", () => ({
  get IS_V3_PROFILE() { return mockV3Profile; },
  profileStorageKey: (key: string) => key,
}));
jest.mock("@/utils/crypto", () => ({ decryptStoredSeedWithPin: jest.fn(), DeviceCredentialUnavailableError: class extends Error {} }));
jest.mock("@/utils/storage/storage", () => ({ __esModule: true, default: { getBlockChain: () => Promise.resolve("TEST_NET"), getEncryptedSeed: () => Promise.resolve("fixture") } }));
jest.mock("@/utils/nativeWalletMutation", () => ({ walletMutations: { captureGeneration: () => 0, isCurrent: () => true } }));
jest.mock("@/utils/nativeApp", () => ({ isIOSNativeApp: () => false, isInNativeApp: () => mockInNativeApp, getNativeInjectedPin: () => mockNativePin, clearNativeInjectedPin: jest.fn() }));
jest.mock("@/hooks/useHasNativeInjectedPin", () => ({
  useHasNativeInjectedPin: () => Boolean(mockNativePin),
}));
jest.mock("@/utils/formatting", () => ({ formatQuantaValue: () => "0" }));
jest.mock("@/utils", () =>
  jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn"),
);
jest.mock("@theqrl/web3", () => ({ utils: {} }));
jest.mock("@/utils/signing", () => {
  const { TextEncoder, TextDecoder } =
    jest.requireActual<typeof import("node:util")>("node:util");
  Object.defineProperty(globalThis, "TextEncoder", {
    configurable: true,
    value: TextEncoder,
  });
  Object.defineProperty(globalThis, "TextDecoder", {
    configurable: true,
    value: TextDecoder,
  });
  return {
    __esModule: true,
    ...jest.requireActual<typeof import("@/utils/signing")>("@/utils/signing"),
  };
});

function request(method: string, id: string | number = 1): PendingDAppRequest {
  const params =
    method === "qrl_signTypedData"
      ? [
          address,
          {
            types: {
              QRLDomain: [
                { name: "name", type: "string" },
                { name: "chainId", type: "uint256" },
              ],
              Recipients: [{ name: "accounts", type: "address[]" }],
            },
            primaryType: "Recipients",
            domain: { name: "Approval test", chainId: "3151909" },
            message: {
              accounts: Array.from(
                { length: 12 },
                (_, index) => `Q${(index + 1).toString(16).padStart(128, "0")}`,
              ),
            },
          },
        ]
      : method === "qrl_signMessage"
        ? [address, "0x68656c6c6f"]
        : method === "qrl_requestAccounts"
          ? []
          : method === "wallet_switchQrlChain" || method === "wallet_addQrlChain"
            ? [{ chainId: "0x301825" }]
            : [{ from: address, to: address, value: "0x0" }];
  return {
    id,
    sessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    method,
    params,
    dappInfo: {
      name: "Test dApp",
      url: "https://dapp.example",
      chainId: "0x301825",
    },
    timestamp: Date.now(),
  };
}

beforeEach(() => {
  mockInNativeApp = false;
  mockRealArming = false;
  mockNativePin = "";
  mockDesktop = true;
  mockTokenStore.tokenList = [];
  localStorage.clear();
  configure({ enforceActions: "never" });
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(quoteFees).mockReset().mockResolvedValue({
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    expectedFeePerGas: 1n,
  });
  mockV3Profile = false;
  mockActiveNetwork = undefined;
  mockDappStore = new DAppConnectStore();
  rejectRequestSpy = jest.spyOn(dappConnectService, "rejectRequest");
  approveRequestSpy = jest.spyOn(dappConnectService, "approveRequest");
});

describe.each([false, true])("typed-data chain check (desktop=%s)", (desktop) => {
  let signTypedDataSpy: jest.SpiedFunction<typeof desktopSigner.signTypedData>;
  beforeEach(() => { mockDesktop = desktop; });

  function attemptBlockedApproval() {
    const button = screen.getByRole("button", { name: "Approve" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("type")).toBe("button");
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.submit(screen.getByRole("dialog"));
    if (!desktop) {
      const input = screen.getByPlaceholderText("Enter PIN");
      fireEvent.change(input, { target: { value: "123456" } });
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.change(input, { target: { value: "" } });
    }
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    expect(signTypedDataSpy).not.toHaveBeenCalled();
    expect(approveRequestSpy).not.toHaveBeenCalled();
    expect(rejectRequestSpy).not.toHaveBeenCalled();
    expect(screen.queryByText("Please enter your PIN")).toBeNull();
  }

  beforeEach(() => {
    signTypedDataSpy = jest.spyOn(desktopSigner, "signTypedData").mockReturnValue(new Promise(() => undefined));
  });

  it.each(["0x301825", "0x1"])("waits for %s and shows any mismatch warning", async (chainId) => {
    const read = deferred<string>();
    const send = jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send").mockReturnValueOnce(read.promise);
    await showApproval("qrl_signTypedData");
    expect(screen.getByText("Checking the network...")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" }).getAttribute("aria-describedby")).toBe("approval-chain-hint");
    attemptBlockedApproval();
    await act(async () => { read.resolve(chainId); await read.promise; });
    expect(screen.queryByText("Checking the network...")).toBeNull();
    if (chainId === "0x1") {
      const warning = screen.getByRole("alert");
      expect(warning.textContent).toContain("differs from the connected chain (1)");
    } else {
      expect(screen.queryByRole("alert")).toBeNull();
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
    await approve();
    if (desktop) expect(signTypedDataSpy).toHaveBeenCalledTimes(1);
    else expect(screen.getByText("Please enter your PIN")).toBeTruthy();
  });

  it("blocks a failed check and keeps retry pending until it succeeds", async () => {
    const error = new Error("RPC unavailable");
    const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    const retry = deferred<string>();
    const send = jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send")
      .mockRejectedValueOnce(error).mockReturnValueOnce(retry.promise);
    await showApproval("qrl_signTypedData");
    expect(warn).toHaveBeenCalledWith(
      "[DAppConnect] Could not read the wallet chain id for typed-data review:", error,
    );
    const failure = screen.getByRole("alert");
    expect(failure.textContent).toBe("The wallet could not check its network, so this request cannot be approved yet.");
    // The hint under the buttons names the failed check.
    expect(document.getElementById("approval-reason")?.textContent).toBe(
      "The wallet could not check its network, so this request cannot be approved yet.",
    );
    attemptBlockedApproval();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByText("Checking the network...")).toBeTruthy();
    expect(document.getElementById("approval-reason")?.textContent).toBe("Waiting for the network check");
    attemptBlockedApproval();
    await act(async () => { retry.resolve("0x301825"); await retry.promise; });
    expect(send).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
  });

  it("preserves approval for a domain without chainId and makes no chain read", async () => {
    const send = jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send");
    const params = SignTypedDataParamsSchema.parse(request("qrl_signTypedData").params);
    params[1].types["QRLDomain"] = [{ name: "name", type: "string" }];
    delete params[1].domain["chainId"];
    await showApproval("qrl_signTypedData", params);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByText("Checking the network...")).toBeNull();
    expect(screen.getByText("This domain has no chain ID. The signature is not bound to a chain.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
  });

  it("checks a zero chain ID", async () => {
    jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send").mockReturnValueOnce(new Promise(() => undefined));
    const params = SignTypedDataParamsSchema.parse(request("qrl_signTypedData").params);
    params[1].domain["chainId"] = 0;
    await showApproval("qrl_signTypedData", params);
    expect(screen.getByText("Checking the network...")).toBeTruthy();
    attemptBlockedApproval();
  });

  it.each(["resolve", "reject"])("ignores a late %s after an identical request replaces the review", async (outcome) => {
    const old = deferred<string>();
    const next = deferred<string>();
    const send = jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send")
      .mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    await showApproval("qrl_signTypedData");
    act(() => {
      const replacement = request("qrl_signTypedData");
      mockDappStore.pendingRequests = [replacement];
      mockDappStore.currentApproval = replacement;
    });
    await act(async () => {
      if (outcome === "reject") old.reject(new Error("Old network failed"));
      else old.resolve("0x1");
      await Promise.resolve();
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByText("Checking the network...")).toBeTruthy();
    attemptBlockedApproval();
    await act(async () => { next.resolve("0x301825"); await next.promise; });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("fee preview lifetime", () => {
  it.each(["resolve", "reject"])(
    "ignores a stale quote that finishes with %s while a new request is waiting",
    async (outcome) => {
      mockDesktop = false;
      let finish: () => void = () => { throw new Error("Quote did not start"); };
      jest.mocked(quoteFees).mockReturnValueOnce(new Promise<FeeQuote>((resolve, reject) => {
        finish = () => {
          if (outcome === "reject") reject(new Error("Node unavailable"));
          else resolve({ maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, expectedFeePerGas: 1n });
        };
      }));
      jest.mocked(quoteFees).mockReturnValueOnce(new Promise<FeeQuote>(() => undefined));
      await showApproval("qrl_sendTransaction");
      const next = request("qrl_sendTransaction", 2);
      act(() => {
        mockDappStore.pendingRequests = [next];
        mockDappStore.currentApproval = next;
      });
      await act(() => {
        finish();
        return Promise.resolve();
      });
      expect(quoteFees).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(true);
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(approveRequestSpy).not.toHaveBeenCalled();
    },
  );

  it("keeps a completed quote across PIN edits", async () => {
    mockDesktop = false;
    await showApproval("qrl_sendTransaction");
    fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "123456" } });
    expect(quoteFees).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
  });

  it("quotes again when the reviewed transaction content changes", async () => {
    mockDesktop = false;
    await showApproval("qrl_sendTransaction");
    await act(async () => {
      const approval = mockDappStore.currentApproval;
      if (!approval) throw new Error("Expected current approval");
      approval.params = [{ from: address, to: address, value: "0x1", gas: "0x5209" }];
      await jest.advanceTimersByTimeAsync(1);
    });
    expect(quoteFees).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
  });
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function showApproval(method: string, params?: unknown[], origin?: string): Promise<PendingDAppRequest> {
  const pending = request(method);
  if (params) pending.params = params;
  if (origin) pending.dappInfo.url = origin;
  mockDappStore.pendingRequests = [pending];
  mockDappStore.currentApproval = pending;
  mockDappStore.approvalModalOpen = true;
  render(<DAppApprovalModal />);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(400);
  });
  return pending;
}

async function approve(): Promise<void> {
  await act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    return Promise.resolve();
  });
}

describe("dApp session on another network", () => {
  const MISMATCH =
    "This dApp was connected on QRL Testnet v3 (Private), and the wallet is now on QRL 2.0 Mainnet. Switch the wallet back to QRL Testnet v3 (Private) or reconnect the dApp.";

  it.each(["qrl_signMessage", "qrl_signTypedData", "qrl_sendTransaction", "qrl_signTransaction"])(
    "refuses %s before signing and answers the dApp with the reason on Close",
    async (method) => {
      mockV3Profile = true;
      const signMessage = jest.spyOn(desktopSigner, "signMessage");
      const signTypedData = jest.spyOn(desktopSigner, "signTypedData");
      const signAndSend = jest.spyOn(desktopSigner, "signAndSendTransaction");
      const signOnly = jest.spyOn(desktopSigner, "signTransactionOnly");
      const sessionNetworkError = jest
        .spyOn(dappConnectService, "sessionNetworkError")
        .mockReturnValue(MISMATCH);
      const pending = await showApproval(method);
      await approve();

      expect(sessionNetworkError).toHaveBeenCalledWith(pending.sessionId);
      expect(screen.getByRole("alert").textContent).toBe(MISMATCH);
      expect(signMessage).not.toHaveBeenCalled();
      expect(signTypedData).not.toHaveBeenCalled();
      expect(signAndSend).not.toHaveBeenCalled();
      expect(signOnly).not.toHaveBeenCalled();
      expect(approveRequestSpy).not.toHaveBeenCalled();
      expect(rejectRequestSpy).not.toHaveBeenCalled();

      fireEvent.click(screen.getByText("Close", { selector: "button" }));
      expect(rejectRequestSpy).toHaveBeenCalledWith(
        pending.sessionId,
        pending.id,
        MISMATCH,
        4100,
      );
    },
  );

  it("leaves account requests to the account flow", async () => {
    mockV3Profile = true;
    const sessionNetworkError = jest.spyOn(dappConnectService, "sessionNetworkError");
    const pending = await showApproval("qrl_requestAccounts");
    await approve();
    expect(sessionNetworkError).not.toHaveBeenCalled();
    expect(approveRequestSpy).toHaveBeenCalledWith(pending.sessionId, pending.id, [address]);
  });
});

describe("transaction network row", () => {
  it.each([
    ["QRL 2.0 Mainnet", "QRL 2.0 Mainnet"],
    ["QRL Testnet v3 (Private)", "QRL Testnet v3 (Private)"],
  ])("names the active network %s in the review", async (name, shown) => {
    mockV3Profile = true;
    mockActiveNetwork = { name };
    await showApproval("qrl_sendTransaction");
    const value = screen.getByText(shown);
    expect(value.parentElement?.textContent).toBe(`Network${shown}`);
  });

  it("shows no network row before the wallet knows its network", async () => {
    mockV3Profile = true;
    await showApproval("qrl_sendTransaction");
    expect(screen.queryByText("Network")).toBeNull();
  });

  it("keeps the legacy profile's single-network review as it was", async () => {
    mockActiveNetwork = { name: "QRL 2.0 Testnet" };
    await showApproval("qrl_sendTransaction");
    expect(screen.queryByText("Network")).toBeNull();
  });
});

describe("network request details", () => {
  it.each(["0x003018aB", `0x${"aB".repeat(32)}`])(
    "shows the validated switch ID %s as received without reading the network",
    async (chainId) => {
      const send = jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send");
      const params = [{ chainId }];
      RequestHandler.validateRestrictedRequest("wallet_switchQrlChain", params);
      await showApproval("wallet_switchQrlChain", params);
      const value = screen.getByText(chainId);
      expect(value.getAttribute("dir")).toBe("ltr");
      expect(value.classList.contains("font-mono")).toBe(true);
      expect(value.parentElement?.textContent).toBe(`Requested chain ID${chainId}`);
      expect(screen.queryByText("Wallet chain ID")).toBeNull();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(["wallet_switchQrlChain", "wallet_addQrlChain"])(
    "%s never renders extra chainName or rpcUrls with bidi controls and a 10 kB string",
    async (method) => {
      const chainId = "0x003018aB";
      const chainName = "Untrusted network name";
      const rpcUrls = ["https://rpc.example/\u202euntrusted-network", "x".repeat(10 * 1024)];
      const params = [{ chainId, chainName, rpcUrls }];
      if (method === "wallet_switchQrlChain") {
        RequestHandler.validateRestrictedRequest(method, params);
      }
      await showApproval(method, params);
      const dialog = screen.getByRole("dialog");
      expect(screen.getByRole("region", { name: "Request details" }).textContent).toBe(
        method === "wallet_switchQrlChain" ? `Requested chain ID${chainId}` : "",
      );
      for (const untrusted of ["chainName", "rpcUrls", chainName, ...rpcUrls, "\u202e"]) {
        expect(dialog.outerHTML).not.toContain(untrusted);
      }
      expect(dialog.querySelector("pre")).toBeNull();
      if (method === "wallet_addQrlChain") expect(dialog.outerHTML).not.toContain(chainId);
    },
  );

  it.each([undefined, "0x", "0x12\u202e34", `0x${"f".repeat(65)}`, 123])(
    "omits an unvalidated switch ID (%s)",
    async (chainId) => {
      await showApproval("wallet_switchQrlChain", [{ chainId }]);
      expect(screen.getByRole("region", { name: "Request details" }).textContent).toBe("");
    },
  );

  it("refuses a tap when the requested switch ID changed after it was shown", async () => {
    await showApproval("wallet_switchQrlChain");
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
    act(() => {
      const approval = mockDappStore.currentApproval;
      if (approval) approval.params = [{ chainId: "0x003018aB" }];
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });
    expect(approveRequestSpy).not.toHaveBeenCalled();
    expect(rejectRequestSpy).not.toHaveBeenCalled();
  });

  it.each([false, true])("keeps add-network rejection (desktop=%s)", async (desktop) => {
    mockDesktop = desktop;
    const pending = await showApproval("wallet_addQrlChain");
    await approve();
    expect(rejectRequestSpy).toHaveBeenCalledWith(
      pending.sessionId, pending.id, "Adding networks is not supported by this wallet", 4200,
    );
    expect(approveRequestSpy).not.toHaveBeenCalled();
  });

  it.each([
    { desktop: false, chainId: "0x00301825", accepted: true },
    { desktop: false, chainId: "0x1", accepted: false },
    { desktop: true, chainId: "0x301825", accepted: false },
  ])("keeps switch behavior for $chainId (desktop=$desktop)", async ({ desktop, chainId, accepted }) => {
    mockDesktop = desktop;
    const pending = await showApproval("wallet_switchQrlChain", [{ chainId }]);
    await approve();
    if (accepted) {
      expect(approveRequestSpy).toHaveBeenCalledWith(pending.sessionId, pending.id, null);
      expect(rejectRequestSpy).not.toHaveBeenCalled();
    } else {
      expect(rejectRequestSpy).toHaveBeenCalledWith(pending.sessionId, pending.id, expect.any(String), 4902);
      expect(approveRequestSpy).not.toHaveBeenCalled();
    }
  });
});

describe('approval binding and reasons', () => {
  function collisionRequest(second: boolean, id: string | number) {
    const pending = request('qrl_signTypedData', id);
    pending.params = [address, {
      types: {
        QRLDomain: [{ name: 'name', type: 'string' }, { name: 'chainId', type: 'uint256' }],
        Review: [{ name: 'prefix', type: 'string' }, { name: 'order', type: 'Order' }],
        Order: second ? [{ name: 'a1b', type: 'uint256' }]
          : [{ name: 'a', type: 'uint256' }, { name: 'b', type: 'uint256' }],
      },
      primaryType: 'Review',
      domain: { name: 'Example', chainId: '3151909' },
      message: { prefix: 'Visible review context '.repeat(150), order: second ? { a1b: 23 } : { a: 1, b: 23 } },
    }];
    return pending;
  }

  it.each(['1', 1, 'other'])('starts fresh after rejecting a queued collision request with ID %p', async (id) => {
    mockDesktop = false;
    const first = collisionRequest(false, 1);
    const second = collisionRequest(true, id);
    RequestHandler.validateRestrictedRequest(first.method, first.params);
    RequestHandler.validateRestrictedRequest(second.method, second.params);
    const signing = await import('@/utils/signing');
    const digest = (pending: PendingDAppRequest) => signing.computeTypedDataDigest(signing.SignTypedDataParamsSchema.parse(pending.params)[1]);
    expect(digest(first)).not.toEqual(digest(second));
    await showApproval(first.method, first.params);
    expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(false);
    // The real store queue rejects numeric 1 independently of string "1".
    // Reuse of the same envelope ID is also a fresh review object.
    if (id === 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
      act(() => {
        mockDappStore.pendingRequests = [second];
        mockDappStore.currentApproval = second;
        mockDappStore.approvalModalOpen = true;
      });
    } else {
      act(() => { mockDappStore.pendingRequests.push(second); });
      fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    }
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    expect(mockDappStore.currentApproval?.id).toBe(id);
    expect(screen.queryByText('Please enter your PIN')).toBeNull();
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    await approve();
    expect(screen.getByText('Please enter your PIN')).toBeTruthy();
  });

  it('refuses a tap after a colliding typed subtree was edited in place, including its type definition', async () => {
    mockDesktop = false;
    const first = collisionRequest(false, 1);
    await showApproval(first.method, first.params);
    fireEvent.change(screen.getByPlaceholderText('Enter PIN'), { target: { value: '123456' } });
    act(() => {
      const approval = mockDappStore.currentApproval;
      if (approval) approval.params = collisionRequest(true, 1).params;
      fireEvent.keyDown(screen.getByPlaceholderText('Enter PIN'), { key: 'Enter' });
    });
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    // The unlock would start within moments of an accepted tap.
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    expect(approveRequestSpy).not.toHaveBeenCalled();
  });

  it('rejects a same-tick replacement object with identical content before React commits', async () => {
    mockDesktop = false;
    await showApproval('qrl_signMessage');
    fireEvent.change(screen.getByPlaceholderText('Enter PIN'), { target: { value: '123456' } });
    act(() => {
      mockDappStore.currentApproval = request('qrl_signMessage');
      fireEvent.keyDown(screen.getByPlaceholderText('Enter PIN'), { key: 'Enter' });
    });
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
  });

  it('focuses the PIN field without scrolling the review away from its first lines', async () => {
    mockDesktop = false;
    const focus = jest.spyOn(HTMLElement.prototype, 'focus');
    await showApproval('qrl_sendTransaction');
    const pinField = screen.getByPlaceholderText('Enter PIN');
    expect(focus.mock.contexts).toContain(pinField);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    focus.mockRestore();
  });

  it.each(['qrl_signMessage', 'qrl_signTypedData', 'qrl_sendTransaction', 'qrl_signTransaction'])(
    'inside the phone app no input holds the focus after mount for %s, whatever the page state', async (method) => {
      mockDesktop = false;
      mockNativePin = '';
      mockInNativeApp = true;
      for (const hidden of [false, true]) {
        if (hidden) Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        try {
          await showApproval(method);
          await act(async () => { await jest.advanceTimersByTimeAsync(100); });
          const pinField = screen.getByPlaceholderText('Enter PIN');
          expect(document.activeElement).not.toBe(pinField);
          expect(document.activeElement instanceof HTMLInputElement).toBe(false);
          // The dialog itself holds the focus, so Escape and the trap still work.
          expect(document.activeElement).toBe(screen.getByRole('dialog'));
          // A tap on the field focuses it.
          pinField.focus();
          expect(document.activeElement).toBe(pinField);
          // Escape still closes the dialog.
          fireEvent.keyDown(pinField, { key: 'Escape' });
        } finally {
          Reflect.deleteProperty(document, 'visibilityState');
        }
        cleanup();
        mockDappStore.approvalModalOpen = false;
      }
    },
  );

  it('in a plain browser the PIN field is focused at mount for a transaction too', async () => {
    mockDesktop = false;
    mockNativePin = '';
    mockInNativeApp = false;
    await showApproval('qrl_sendTransaction');
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Enter PIN'));
  });

  it.each(['qrl_requestAccounts', 'wallet_switchQrlChain', 'qrl_signMessage', 'qrl_signTypedData'])(
    'enables Approve for %s without any scrolling and shows no reason', async (method) => {
      await showApproval(method);
      expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(false);
      expect(document.getElementById('approval-reason')).toBeNull();
    },
  );

  it('names the fee check while a transaction quote is pending, then enables Approve', async () => {
    mockDesktop = false;
    let finish: (quote: FeeQuote) => void = () => { throw new Error('Quote not started'); };
    jest.mocked(quoteFees).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await showApproval('qrl_sendTransaction');
    expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(true);
    expect(document.getElementById('approval-reason')?.textContent).toBe('Waiting for the network fee');
    await act(async () => {
      finish({ maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, expectedFeePerGas: 1n });
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(false);
    expect(document.getElementById('approval-reason')).toBeNull();
  });

  it('names a failed fee check and keeps Approve disabled', async () => {
    mockDesktop = false;
    jest.mocked(quoteFees).mockReset().mockRejectedValue(new Error('RPC unavailable'));
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await showApproval('qrl_sendTransaction');
    expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(true);
    expect(document.getElementById('approval-reason')?.textContent).toBe(
      'The network fee could not be checked, so this cannot be approved yet.',
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('refuses PIN Enter after an in-place message edit', async () => {
    mockDesktop = false;
    await showApproval('qrl_signMessage');
    fireEvent.change(screen.getByPlaceholderText('Enter PIN'), { target: { value: '123456' } });
    act(() => {
      const approval = mockDappStore.currentApproval;
      if (approval?.params) approval.params[1] = '0x776f726c64';
      fireEvent.keyDown(screen.getByPlaceholderText('Enter PIN'), { key: 'Enter' });
    });
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    expect(screen.getByText('world')).toBeTruthy();
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    expect(approveRequestSpy).not.toHaveBeenCalled();
  });

  it('connects without any scrolling', async () => {
    const connect = jest.spyOn(mockDappStore, 'confirmDesktopConnect').mockResolvedValue({ success: true });
    mockDappStore.desktopConnectUri = 'qrlconnect://?q=fixture';
    render(<DAppConnectConsentModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    expect(screen.getByRole('button', { name: 'Connect' }).hasAttribute('disabled')).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })); await Promise.resolve(); });
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it.each(['Escape', 'Close', 'Cancel'])('keeps consent %s available', async (action) => {
    const connect = jest.spyOn(mockDappStore, 'confirmDesktopConnect');
    mockDappStore.desktopConnectUri = 'qrlconnect://?q=fixture';
    render(<DAppConnectConsentModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    if (action === 'Escape') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    else fireEvent.click(screen.getByRole('button', { name: action }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });
});

// Oracle generated on the unchanged fadf59e base (production files match
// origin/dev b1785b8). Settle mock IO before capture: fitted content is enabled.
describe('English fitted rendering', () => {
  function snapshot(action: 'Approve' | 'Connect') {
    expect(screen.getByRole('button', { name: action }).hasAttribute('disabled')).toBe(false);
    const copy = screen.getByRole('dialog').cloneNode(true);
    if (!(copy instanceof HTMLElement)) throw new Error('Missing dialog');
    copy.querySelectorAll('[aria-hidden=true], .sr-only').forEach((element) => { element.remove(); });
    expect({ text: copy.textContent,
      controls: [...copy.querySelectorAll('button,input')].map((element) => ({
        text: element.textContent, label: element.getAttribute('aria-label'),
        title: element.getAttribute('title'), placeholder: element.getAttribute('placeholder'),
        disabled: element.hasAttribute('disabled'),
      })),
    }).toMatchSnapshot();
  }
  it.each(['qrl_sendTransaction', 'qrl_signTransaction', 'qrl_signMessage', 'qrl_signTypedData', 'wallet_addQrlChain'])('%s', async (method) => {
    await showApproval(method);
    snapshot('Approve');
  });
  // These two screens add the account address and validated switch ID to the base.
  it.each(['qrl_requestAccounts', 'wallet_switchQrlChain'])('%s', async (method) => {
    await showApproval(method);
    snapshot('Approve');
  });
  it.each(['paste', 'link', 'deeplink'] as const)('consent %s', async (source) => {
    mockDappStore.desktopConnectUri = 'qrlconnect://?q=fixture';
    mockDappStore.desktopConnectSource = source;
    render(<DAppConnectConsentModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    snapshot('Connect');
  });
});

it.each(["", " \t\n"])("shows a fallback for a blank retryable request error (%j)", async (message) => {
  mockDesktop = false;
  jest.mocked(decryptStoredSeedWithPin).mockRejectedValueOnce(
    new PinVerificationError({ isLocked: false, remainingMs: 0, attemptsLeft: 5 }, message),
  );
  await showApproval("qrl_signMessage");
  expect(screen.queryByText("The request failed.")).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "123456" } });
  await approve();
  expect(screen.getByText("The request failed.")).toBeTruthy();
  expect(rejectRequestSpy).not.toHaveBeenCalled();
  fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "123457" } });
  expect(screen.queryByText("The request failed.")).toBeNull();
});

describe.each(["", " \t\n", "RPC unavailable"])("transaction error display (%j)", (message) => {
  it.each(["failed", "unknown"] as const)("keeps the %s outcome and original error", async (state) => {
    await showApproval("qrl_sendTransaction");
    act(() => { mockDappStore.setTxProgress(state, undefined, message); });
    const fallback = state === "failed" ? "The request failed." : "Transaction status is unavailable.";
    expect(screen.getByText(message.trim() ? message : fallback)).toBeTruthy();
    expect(mockDappStore.txError).toBe(message);
    expect(mockDappStore.txProgress).toBe(state);
    expect(rejectRequestSpy).not.toHaveBeenCalled();
    expect(approveRequestSpy).not.toHaveBeenCalled();
  });
});

it.each([
  ["Payload", "Typed data contains a circular type reference."],
  [`uint8${"[]".repeat(13)}`, "Typed data is nested too deeply."],
])("shows consistent typed-data preview errors for %s", async (fieldType, expected) => {
  await showApproval("qrl_signTypedData", [address, {
    types: {
      QRLDomain: [{ name: "name", type: "string" }],
      Payload: [{ name: "value", type: fieldType }],
    },
    primaryType: "Payload",
    domain: { name: "Validation test" },
    message: { value: [] },
  }]);
  expect(screen.getByText(expected)).toBeTruthy();
  expect(approveRequestSpy).not.toHaveBeenCalled();
  expect(rejectRequestSpy).not.toHaveBeenCalled();
});

it.each([
  ["cyclic type reference: Loop -> Loop", "Typed data contains a circular type reference."],
  ["type graph nesting too deep: Root -> Child", "Typed data is nested too deeply."],
])("keeps the desktop protocol error while displaying %s consistently", async (message, expected) => {
  jest.spyOn(desktopSigner, "signTypedData").mockRejectedValueOnce(new Error(message));
  const pending = await showApproval("qrl_signTypedData");
  await approve();
  expect(screen.getByRole("alert").textContent).toBe(expected);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(rejectRequestSpy).toHaveBeenCalledWith(pending.sessionId, pending.id, message, -32603);
});

it("logs a chain read failure and retains the network-switch rejection", async () => {
  mockDesktop = false;
  const error = new Error("RPC unavailable");
  const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
  jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send").mockRejectedValueOnce(error);
  const pending = await showApproval("wallet_switchQrlChain", [{ chainId: "0x301825" }]);
  await approve();
  expect(warn).toHaveBeenCalledWith("[DAppConnect] Could not verify the requested network:", error);
  expect(rejectRequestSpy).toHaveBeenCalledWith(
    pending.sessionId, pending.id, "The wallet could not verify the requested network", 4902,
  );
  expect(approveRequestSpy).not.toHaveBeenCalled();
});

it.each(["qrl_sendTransaction", "qrl_signTransaction"])(
  "retains the logged approval failure for %s when its chain read fails",
  async (method) => {
    const error = new Error("RPC unavailable");
    const log = jest.spyOn(logger, "log").mockImplementation(() => undefined);
    jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send").mockRejectedValueOnce(error);
    const pending = await showApproval(method, [{ from: address, to: address, chainId: "0x301825" }]);
    await approve();
    expect(log).toHaveBeenCalledWith("[DAppConnect] approval error:", error.message);
    expect(rejectRequestSpy).toHaveBeenCalledWith(
      pending.sessionId, pending.id, "Transaction failed. Please verify details and try again.", -32603,
    );
    expect(approveRequestSpy).not.toHaveBeenCalled();
  },
);

it.each(["", " \t\n", "Relay unavailable"])("keeps connection errors visible (%j)", async (message) => {
  mockDappStore.desktopConnectUri = "qrlconnect://?q=fixture";
  jest.spyOn(mockDappStore, "confirmDesktopConnect").mockResolvedValueOnce({ success: false, error: message });
  render(<DAppConnectConsentModal />);
  await act(async () => { await jest.advanceTimersByTimeAsync(400); });
  await act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    return Promise.resolve();
  });
  expect(screen.getByRole("alert").textContent).toBe(message.trim() ? message : "Connection failed");
});

describe.each([
  "qrl_signTypedData",
  "qrl_signMessage",
  "qrl_sendTransaction",
  "qrl_signTransaction",
  "qrl_requestAccounts",
])("%s dismissal", (method) => {
  it.each(["Escape", "Close", "Reject"])(
    "rejects through %s",
    async (action) => {
      const pending = await showApproval(method);
      if (action === "Escape")
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      else fireEvent.click(screen.getByRole("button", { name: action }));
      expect(rejectRequestSpy).toHaveBeenCalledWith(
        pending.sessionId,
        pending.id,
        "User rejected the request",
        4001,
      );
      expect(mockDappStore.currentApproval).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );
});

describe.each(["qrl_signTypedData", "qrl_signMessage"])(
  "%s desktop errors",
  (method) => {
    function signer() {
      return jest.spyOn(
        desktopSigner,
        method === "qrl_signTypedData" ? "signTypedData" : "signMessage",
      );
    }

    it("closes quietly after cancellation in the trusted window", async () => {
      signer().mockRejectedValue(
        new Error(
          "Error invoking remote method 'wallet:requestSignature': Error: user rejected signature",
        ),
      );
      const pending = await showApproval(method);
      await approve();
      expect(rejectRequestSpy).toHaveBeenCalledWith(
        pending.sessionId,
        pending.id,
        "User rejected the request",
        4001,
      );
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it.each([
      "signer refused signature",
      "signer locked",
      "boundary rejected request",
    ])(
      "keeps %s visible until Close rejects with the failure code",
      async (reason) => {
        signer().mockRejectedValue(
          new Error(
            `Error invoking remote method 'wallet:requestSignature': Error: ${reason}`,
          ),
        );
        const pending = await showApproval(method);
        await approve();
        expect(screen.getByRole("alert").textContent).toContain(reason);
        expect(screen.getByRole("dialog").textContent).not.toContain(
          "Error invoking remote method",
        );
        expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
        expect(rejectRequestSpy).not.toHaveBeenCalled();
        const close = screen.getAllByRole("button", { name: "Close" })[0];
        if (!close) throw new Error("Close action missing");
        fireEvent.click(close);
        expect(rejectRequestSpy).toHaveBeenCalledWith(
          pending.sessionId,
          pending.id,
          reason,
          -32603,
        );
        expect(screen.queryByRole("dialog")).toBeNull();
      },
    );

    it("preserves the failure code when Escape closes the error", async () => {
      signer().mockRejectedValue(new Error("signer locked"));
      const pending = await showApproval(method);
      await approve();
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(rejectRequestSpy).toHaveBeenCalledWith(
        pending.sessionId,
        pending.id,
        "signer locked",
        -32603,
      );
    });

    it("keeps an in-flight signature pending and isolates a late failure from the next approval", async () => {
      let rejectSigning: (reason: Error) => void = () => {
        throw new Error("Signing did not start");
      };
      signer().mockReturnValue(
        new Promise<SignatureResult>((_resolve, reject) => {
          rejectSigning = reject;
        }),
      );
      const pending = await showApproval(method);
      await approve();
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(rejectRequestSpy).not.toHaveBeenCalled();
      const next = request(method, 2);
      act(() => {
        mockDappStore.pendingRequests = [next];
        mockDappStore.currentApproval = next;
      });
      await act(() => {
        rejectSigning(new Error("signer locked"));
        return Promise.resolve();
      });
      expect(rejectRequestSpy).toHaveBeenCalledWith(
        pending.sessionId,
        pending.id,
        "signer locked",
        -32603,
      );
      expect(mockDappStore.currentApproval?.id).toBe(2);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
    });
  },
);

it.each(["Escape", "Close", "Cancel"])(
  "declines connect consent through %s",
  async (action) => {
    mockDappStore.desktopConnectUri = "qrlconnect://?q=fixture";
    render(<DAppConnectConsentModal />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(400);
    });
    if (action === "Escape")
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: action }));
    expect(mockDappStore.desktopConnectUri).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);


it.each(["qrl_signMessage", "qrl_signTypedData", "qrl_sendTransaction"])(
  "limits wrong PINs for %s approvals and keeps the prompt retryable",
  async (method) => {
    mockDesktop = false;
    jest
      .mocked(decryptStoredSeedWithPin)
      .mockRejectedValue(
        Object.assign(new Error("Incorrect PIN"), { code: "INCORRECT_PIN" }),
      );
    const pending = await showApproval(method);
    for (let attempt = 1; attempt <= 6; attempt++) {
      fireEvent.change(screen.getByPlaceholderText("Enter PIN"), {
        target: { value: `99999${attempt}` },
      });
      await approve();
      expect(getRemainingAttempts()).toBe(Math.max(0, 5 - attempt));
      expect(decryptStoredSeedWithPin).toHaveBeenCalledTimes(
        Math.min(attempt, 5),
      );
      expect(
        screen.getByText(
          attempt >= 5
            ? "Too many failed attempts. Please wait 15 minutes."
            : `Incorrect PIN. ${5 - attempt} attempt${attempt === 4 ? "" : "s"} remaining.`,
        ),
      ).toBeTruthy();
      expect(mockDappStore.currentApproval?.id).toBe(pending.id);
    }
    expect(checkLockout().isLocked).toBe(true);
    expect(approveRequestSpy).not.toHaveBeenCalled();
    expect(rejectRequestSpy).not.toHaveBeenCalled();
  },
);

describe.each([false, true])(
  "QuantaVault refund gate (desktop=%s)",
  (desktop) => {
    beforeEach(() => {
      mockDesktop = desktop;
    });

    it.each(["empty-call", "approval-empty"].flatMap((label) =>
      ["baseGas", "gasPrice", "gasToken", "refundReceiver"].map((field) => ({ label, field })),
    ))(
      "blocks $field in $label through button and PIN Enter",
      async ({ label, field }) => {
        const signer = jest
          .spyOn(desktopSigner, "signTypedData")
          .mockReturnValue(new Promise(() => undefined));
        const payload = vaultPayload(label);
        expect(vaultApprovalBlocked(payload)).toBe(false);
        const tx =
          label === "empty-call" ? payload.message : payload.message["tx"];
        if (!isRecord(tx)) throw new Error("Missing vault transaction");
        tx[field] =
          field === "gasToken" || field === "refundReceiver"
            ? address
            : "0x1";
        const recognized = recognizeVaultRequest(payload);
        if (!recognized || recognized.kind === "VaultMessage") throw new Error("Missing vault transaction");
        expect([
          recognized.tx.baseGas !== 0n && "baseGas",
          recognized.tx.gasPrice !== 0n && "gasPrice",
          recognized.tx.gasToken !== QRL_ZERO_ADDRESS && "gasToken",
          recognized.tx.refundReceiver !== QRL_ZERO_ADDRESS && "refundReceiver",
        ].filter(Boolean)).toEqual([field]);
        await showApproval("qrl_signTypedData", [address, payload]);
        // Once in the review and once as the reason line under the buttons.
        expect(screen.getAllByText(/the vault will reject this transaction/)).toHaveLength(2);
        expect(document.getElementById("approval-reason")?.textContent).toMatch(/the vault will reject this transaction/);
        const button = screen.getByRole("button", { name: "Approve" });
        expect(button.hasAttribute("disabled")).toBe(true);
        // Exercise a stale enabled DOM element as well as the keyboard path.
        button.removeAttribute("disabled");
        await approve();
        if (!desktop) {
          const pinInput = screen.getByPlaceholderText("Enter PIN");
          fireEvent.change(pinInput, { target: { value: "123456" } });
          await act(async () => {
            fireEvent.keyDown(pinInput, { key: "Enter" });
            await Promise.resolve();
          });
        }
        expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
        expect(signer).not.toHaveBeenCalled();
        expect(approveRequestSpy).not.toHaveBeenCalled();
      },
    );

    it("keeps local origin, chain and txGas warnings nonblocking and passes the same typed payload to the signer", async () => {
      const signer = jest
        .spyOn(desktopSigner, "signTypedData")
        .mockReturnValue(new Promise(() => undefined));
      const payload = vaultPayload();
      payload.message["txGas"] = "123456";
      const pending = await showApproval("qrl_signTypedData", [
        address,
        payload,
      ], "http://localhost:5173");
      expect(screen.getByText(/self-reported origin is outside/)).toBeTruthy();
      expect(screen.getByText(/differs from the connected chain/)).toBeTruthy();
      expect(screen.getByText(/txGas is nonzero/)).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Approve" })
          .hasAttribute("disabled"),
      ).toBe(false);
      await approve();
      if (desktop)
        expect(signer).toHaveBeenCalledWith(
          payload,
          address,
          expect.objectContaining({ channelId: pending.sessionId }),
        );
      else expect(screen.getByText("Please enter your PIN")).toBeTruthy();
    });

    it.each(["expired-validity", "zero-validity"])("keeps %s approvable after showing the expiry warning", async (label) => {
      jest.setSystemTime(Number(vaultReviewTime) * 1000);
      const signer = jest.spyOn(desktopSigner, "signTypedData").mockReturnValue(new Promise(() => undefined));
      const payload = vaultPayload(label);
      await showApproval("qrl_signTypedData", [address, payload]);
      expect(screen.getByText(/this approval has already expired and the vault will reject it/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
      await approve();
      if (desktop) expect(signer).toHaveBeenCalledWith(payload, address, expect.anything());
      else expect(screen.getByText("Please enter your PIN")).toBeTruthy();
    });

    it("forwards known tokens to the vault review on the connected chain", async () => {
      mockTokenStore.tokenList = [{ address: vaultTestAddress, symbol: "TEST", decimals: 6 }];
      const payload = vaultPayload();
      payload.domain["chainId"] = "3151909";
      payload.message["to"] = vaultTestAddress;
      payload.message["data"] = vaultCalldata("approve").data;
      await showApproval("qrl_signTypedData", [address, payload]);
      expect(screen.getByText("1.2345 TEST")).toBeTruthy();
    });
  },
);

it.each(["12a4", "123", "1234567"])("refuses the malformed PIN %p without spending an unlock attempt", async (pin) => {
  mockDesktop = false;
  await showApproval("qrl_signMessage");
  const input = screen.getByPlaceholderText("Enter PIN");
  expect(input.hasAttribute("maxlength")).toBe(false);
  fireEvent.change(input, { target: { value: pin } });
  await approve();
  expect(screen.getByText("PIN must be 4 to 6 digits")).toBeTruthy();
  expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
});

describe("answer codes for a desktop transaction that did not complete", () => {
  const txParams = () => [{ from: address, to: address, chainId: "0x301825" }];

  it("sends -32603 with the failure message when the node refuses the broadcast", async () => {
    jest.spyOn(desktopSigner, "signAndSendTransaction").mockRejectedValueOnce(
      new Error("insufficient funds for gas * price + value"),
    );
    const pending = await showApproval("qrl_sendTransaction", txParams());
    await approve();
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(rejectRequestSpy).toHaveBeenCalledTimes(1);
    expect(rejectRequestSpy).toHaveBeenCalledWith(
      pending.sessionId, pending.id, expect.stringMatching(/^Transaction failed: .+/), -32603,
    );
  });

  it("sends -32603 when signing a transaction without broadcast fails", async () => {
    jest.spyOn(desktopSigner, "signTransactionOnly").mockRejectedValueOnce(new Error("signer crashed"));
    const pending = await showApproval("qrl_signTransaction", txParams());
    await approve();
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(rejectRequestSpy).toHaveBeenCalledWith(
      pending.sessionId, pending.id, expect.stringMatching(/^Transaction failed: .+/), -32603,
    );
  });

  it.each(["qrl_sendTransaction", "qrl_signTransaction"])(
    "keeps 4001 when the user rejects %s in the desktop confirm window",
    async (method) => {
      const declined = new Error("Error invoking remote method 'signer:sign': Error: User rejected signature");
      jest.spyOn(desktopSigner, "signAndSendTransaction").mockRejectedValueOnce(declined);
      jest.spyOn(desktopSigner, "signTransactionOnly").mockRejectedValueOnce(declined);
      const pending = await showApproval(method, txParams());
      await approve();
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(rejectRequestSpy).toHaveBeenCalledTimes(1);
      expect(rejectRequestSpy).toHaveBeenCalledWith(
        pending.sessionId, pending.id, "User rejected the request", 4001,
      );
    },
  );

  it("answers a transaction chain that is not the wallet's with 4100 and the same generic message", async () => {
    const pending = await showApproval("qrl_sendTransaction", [{ from: address, to: address, chainId: "0x1" }]);
    await approve();
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(rejectRequestSpy).toHaveBeenCalledWith(
      pending.sessionId, pending.id, "Transaction failed. Please verify details and try again.", 4100,
    );
  });
});

describe("Close after a request the wallet cannot act on", () => {
  const other = `Q${"b".repeat(128)}`;
  it.each([
    ["qrl_signMessage", [address], -32602, /^Invalid qrl_signMessage params/],
    ["qrl_signTypedData", [address], -32602, /^Invalid qrl_signTypedData params/],
    ["qrl_signMessage", [other, "0x68656c6c6f"], 4100, /^Signer mismatch/],
    ["qrl_sendTransaction", [{ from: other, to: address }], 4100, /^Signer mismatch/],
  ] as const)("%s %j answers %i, not a decline", async (method, params, code, message) => {
    const pending = await showApproval(method, [...params]);
    await approve();
    expect(rejectRequestSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(message);
    fireEvent.click(screen.getByText("Close", { selector: "button" }));
    expect(rejectRequestSpy).toHaveBeenCalledWith(
      pending.sessionId, pending.id, expect.stringMatching(message), code,
    );
  });
});

describe("answer codes for a web wallet that cannot sign", () => {
  beforeEach(() => { mockDesktop = false; });

  it("sends -32603 when no stored seed exists for the account", async () => {
    jest.spyOn(StorageUtil, "getEncryptedSeed").mockResolvedValueOnce(null);
    const pending = await showApproval("qrl_sendTransaction", [{ from: address, to: address, chainId: "0x301825" }]);
    fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "123456" } });
    await approve();
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(rejectRequestSpy).toHaveBeenCalledWith(
      pending.sessionId, pending.id, "No encrypted seed found", -32603,
    );
  });
});

describe("which PIN signs", () => {
  const NATIVE = "654321";
  const TYPED = "123456";

  beforeEach(() => {
    mockDesktop = false;
    jest.mocked(decryptStoredSeedWithPin).mockReset();
  });

  it.each(["qrl_signMessage", "qrl_signTypedData", "qrl_sendTransaction"])(
    "the app's PIN signs %s and no PIN field shows", async (method) => {
      mockNativePin = NATIVE;
      jest.mocked(decryptStoredSeedWithPin).mockRejectedValue(new Error("stop"));
      await showApproval(method);
      expect(screen.queryByPlaceholderText("Enter PIN")).toBeNull();
      await approve();
      expect(decryptStoredSeedWithPin).toHaveBeenCalledTimes(1);
      expect(jest.mocked(decryptStoredSeedWithPin).mock.calls[0]?.[3]).toBe(NATIVE);
    },
  );

  it.each(["qrl_signMessage", "qrl_signTypedData", "qrl_sendTransaction"])(
    "without the app's PIN, %s shows the PIN field and refuses an empty PIN", async (method) => {
      mockNativePin = "";
      await showApproval(method);
      expect(screen.getByPlaceholderText("Enter PIN")).toBeTruthy();
      await approve();
      expect(screen.getByText("Please enter your PIN")).toBeTruthy();
      expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
      expect(approveRequestSpy).not.toHaveBeenCalled();
    },
  );

  it("a wrong typed PIN is refused with the existing error and signs nothing", async () => {
    mockNativePin = "";
    jest.mocked(decryptStoredSeedWithPin).mockRejectedValue(
      Object.assign(new Error("Incorrect PIN"), { code: "INCORRECT_PIN" }),
    );
    await showApproval("qrl_signMessage");
    fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "111111" } });
    await approve();
    expect(jest.mocked(decryptStoredSeedWithPin).mock.calls[0]?.[3]).toBe("111111");
    expect(screen.getByText("Incorrect PIN. 4 attempts remaining.")).toBeTruthy();
    expect(approveRequestSpy).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText("Enter PIN")).toBeTruthy();
  });

  it("the typed PIN unlocks the seed when the app handed none over", async () => {
    mockNativePin = "";
    jest.mocked(decryptStoredSeedWithPin).mockRejectedValue(new Error("stop"));
    await showApproval("qrl_signMessage");
    fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: TYPED } });
    await approve();
    expect(decryptStoredSeedWithPin).toHaveBeenCalledTimes(1);
    expect(jest.mocked(decryptStoredSeedWithPin).mock.calls[0]?.[3]).toBe(TYPED);
  });

  it("digits typed before the app's PIN arrives do not come back when the field returns", async () => {
    mockNativePin = "";
    const pending = request("qrl_signMessage");
    mockDappStore.pendingRequests = [pending];
    mockDappStore.currentApproval = pending;
    mockDappStore.approvalModalOpen = true;
    const view = render(<DAppApprovalModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "1234" } });
    // The app hands its PIN over; typing once more renders the dialog again.
    mockNativePin = NATIVE;
    fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "12345" } });
    expect(screen.queryByPlaceholderText("Enter PIN")).toBeNull();
    // The injected PIN is cleared again (a lock); a change of the request on
    // screen renders the dialog, and the field returns empty.
    mockNativePin = "";
    act(() => {
      const shown = mockDappStore.currentApproval;
      if (shown) shown.dappInfo.name = "Test dApp again";
    });
    expect(screen.getByPlaceholderText<HTMLInputElement>("Enter PIN").value).toBe("");
    view.unmount();
  });

  it("the app locking empties typed digits when no PIN was ever handed over, and a tap does not sign", async () => {
    mockNativePin = "";
    await showApproval("qrl_signMessage");
    const field = () => screen.getByPlaceholderText<HTMLInputElement>("Enter PIN");
    fireEvent.change(field(), { target: { value: "1234" } });
    // A focus or visibility change in a plain browser leaves them alone.
    act(() => { window.dispatchEvent(new Event("focus")); });
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(field().value).toBe("1234");
    act(() => { notifyApprovalLocked(); });
    expect(field().value).toBe("");
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS); });
    await approve();
    expect(screen.getByText("Please enter your PIN")).toBeTruthy();
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    expect(approveRequestSpy).not.toHaveBeenCalled();
  });

  it("the connection consent needs no PIN", async () => {
    mockNativePin = "";
    mockDappStore.desktopConnectUri = "qrlconnect://?q=fixture";
    render(<DAppConnectConsentModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    expect(screen.queryByPlaceholderText("Enter PIN")).toBeNull();
    expect(screen.getByRole("button", { name: "Connect" }).hasAttribute("disabled")).toBe(false);
  });

  it("desktop shows no PIN field", async () => {
    mockNativePin = "";
    mockDesktop = true;
    await showApproval("qrl_signMessage");
    expect(screen.queryByPlaceholderText("Enter PIN")).toBeNull();
  });
});

describe("arming window after a dialog is shown", () => {
  const NATIVE = "654321";

  beforeEach(() => {
    mockRealArming = true;
    mockDesktop = false;
    mockNativePin = NATIVE;
    jest.mocked(decryptStoredSeedWithPin).mockReset().mockResolvedValue({ mnemonic: "", hexSeed: "00".repeat(48) });
  });

  async function showQueue() {
    const first = request("qrl_requestAccounts", 1);
    const second = request("qrl_signMessage", 2);
    second.params = [address, `0x${Buffer.from("A long message the user never scrolled through. ".repeat(80)).toString("hex")}`];
    mockDappStore.pendingRequests = [first, second];
    mockDappStore.currentApproval = first;
    mockDappStore.approvalModalOpen = true;
    render(<DAppApprovalModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS + 100); });
    return { first, second };
  }
  const tapApprove = () => act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });

  describe("starts again when what Approve waited for arrives", () => {
    const decrypts = () => jest.mocked(decryptStoredSeedWithPin).mock.calls.length;
    const approveDisabled = () => screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled");
    const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    const show = (method: string, id: number) => {
      const pending = request(method, id);
      mockDappStore.pendingRequests = [pending];
      mockDappStore.currentApproval = pending;
      mockDappStore.approvalModalOpen = true;
      render(<DAppApprovalModal />);
    };
    const fee = { maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, expectedFeePerGas: 1n };

    it("typed data: a network check that resolves late into the mismatch warning", async () => {
      const read = deferred<string>();
      jest.spyOn(mockQrlStore.qrlInstance.requestManager, "send").mockReturnValueOnce(read.promise);
      show("qrl_signTypedData", 7);
      await advance(1500);
      // Taps while the check is pending do nothing.
      await tapApprove();
      await tapApprove();
      expect(decrypts()).toBe(0);
      await act(async () => { read.resolve("0x1"); await read.promise; });
      expect(screen.getByRole("alert").textContent).toContain("differs from the connected chain (1)");
      expect(approveDisabled()).toBe(true);
      await tapApprove();
      await advance(APPROVAL_ARMING_MS - 1);
      await tapApprove();
      expect(decrypts()).toBe(0);
      await advance(2);
      expect(approveDisabled()).toBe(false);
      await tapApprove();
      expect(decrypts()).toBe(1);
    });

    it("a transaction: the fee fails, Retry, the fee arrives", async () => {
      jest.spyOn(logger, "warn").mockImplementation(() => undefined);
      const second = deferred<FeeQuote>();
      jest.mocked(quoteFees).mockReset()
        .mockRejectedValueOnce(new Error("RPC unavailable"))
        .mockReturnValueOnce(second.promise);
      show("qrl_sendTransaction", 8);
      await advance(APPROVAL_ARMING_MS + 100);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(approveDisabled()).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await act(async () => { second.resolve(fee); await second.promise; });
      expect(approveDisabled()).toBe(true);
      await tapApprove();
      expect(decrypts()).toBe(0);
      await advance(APPROVAL_ARMING_MS - 1);
      await tapApprove();
      expect(decrypts()).toBe(0);
      await advance(2);
      expect(approveDisabled()).toBe(false);
      await tapApprove();
      expect(decrypts()).toBe(1);
    });

    it("a transaction whose first fee arrives 300 ms after the dialog is live one second after the fee, never earlier", async () => {
      const first = deferred<FeeQuote>();
      jest.mocked(quoteFees).mockReset().mockReturnValueOnce(first.promise);
      show("qrl_sendTransaction", 9);
      await advance(300);
      await act(async () => { first.resolve(fee); await first.promise; });
      // The dialog itself is long past one second from here on.
      await advance(APPROVAL_ARMING_MS - 1);
      expect(approveDisabled()).toBe(true);
      await tapApprove();
      expect(decrypts()).toBe(0);
      await advance(2);
      expect(approveDisabled()).toBe(false);
    });

    it("a message signature has no check: live one second after it shows", async () => {
      show("qrl_signMessage", 10);
      await advance(APPROVAL_ARMING_MS - 1);
      expect(approveDisabled()).toBe(true);
      await advance(1);
      expect(approveDisabled()).toBe(false);
    });

    it("typing the PIN does not close Approve; an account change in place does", async () => {
      mockNativePin = "";
      show("qrl_signMessage", 11);
      await advance(APPROVAL_ARMING_MS);
      expect(approveDisabled()).toBe(false);
      fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "1234" } });
      fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "12345" } });
      expect(approveDisabled()).toBe(false);
      act(() => { mockQrlStore.activeAccount.accountAddress = `Q${"c".repeat(128)}`; });
      expect(approveDisabled()).toBe(true);
      await advance(APPROVAL_ARMING_MS);
      expect(approveDisabled()).toBe(false);
      mockQrlStore.activeAccount.accountAddress = address;
    });
  });

  it.each([false, true])("a second tap right after the first never signs the promoted request (v3=%s)", async (v3) => {
    mockV3Profile = v3;
    const signingModule = await import("@/utils/signing");
    const signSpy = jest.spyOn(signingModule, "signMessage");
    const { second } = await showQueue();
    await tapApprove();
    expect(mockDappStore.currentApproval?.id).toBe(2);
    await tapApprove();
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    expect(signSpy).not.toHaveBeenCalled();
    expect(approveRequestSpy).not.toHaveBeenCalledWith(second.sessionId, 2, expect.anything());
    expect(mockDappStore.currentApproval?.id).toBe(2);
    expect(mockDappStore.pendingRequests.map((pending) => pending.id)).toContain(2);
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(true);
  });

  it("Approve works once the window has passed, and Enter in the PIN field waits too", async () => {
    mockNativePin = "";
    mockDappStore.pendingRequests = [request("qrl_signMessage", 3)];
    mockDappStore.currentApproval = mockDappStore.pendingRequests[0] ?? null;
    mockDappStore.approvalModalOpen = true;
    render(<DAppApprovalModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS - 200); });
    const input = screen.getByPlaceholderText("Enter PIN");
    fireEvent.change(input, { target: { value: "123456" } });
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(true);
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); await Promise.resolve(); });
    expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
    await act(async () => { await jest.advanceTimersByTimeAsync(300); });
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
    await tapApprove();
    expect(decryptStoredSeedWithPin).toHaveBeenCalledTimes(1);
  });

  it("a dialog that was shown while the page was hidden arms only after the page is visible again", async () => {
    mockNativePin = "";
    await showApproval("qrl_signMessage");
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS); });
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS); });
    expect(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false);
  });

  it("an open dialog is disarmed again on the re-arm event, however long it has been open, and a tap inside the window does nothing", async () => {
    mockNativePin = "";
    const signingModule = await import("@/utils/signing");
    const signSpy = jest.spyOn(signingModule, "signMessage");
    mockDappStore.pendingRequests = [request("qrl_signMessage", 5)];
    mockDappStore.currentApproval = mockDappStore.pendingRequests[0] ?? null;
    mockDappStore.approvalModalOpen = true;
    render(<DAppApprovalModal />);
    // Mounted long ago, for longer than the window.
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS * 10); });
    const button = () => screen.getByRole("button", { name: "Approve" });
    expect(button().hasAttribute("disabled")).toBe(false);
    for (let pass = 0; pass < 2; pass += 1) {
      act(() => { window.dispatchEvent(new Event(APPROVAL_REARM_EVENT)); });
      expect(button().hasAttribute("disabled")).toBe(true);
      fireEvent.change(screen.getByPlaceholderText("Enter PIN"), { target: { value: "123456" } });
      await act(async () => { fireEvent.click(button()); for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
      expect(decryptStoredSeedWithPin).not.toHaveBeenCalled();
      expect(signSpy).not.toHaveBeenCalled();
      await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS); });
      expect(button().hasAttribute("disabled")).toBe(false);
    }
  });

  it("Connect waits for the window, connects once for two quick taps, and restaging starts a fresh window", async () => {
    // The connection stays pending, so the second tap meets a busy button.
    const connect = jest.spyOn(mockDappStore, "confirmDesktopConnect").mockReturnValue(new Promise(() => undefined));
    mockDappStore.desktopConnectUri = "qrlconnect://?q=fixture";
    render(<DAppConnectConsentModal />);
    await act(async () => { await jest.advanceTimersByTimeAsync(400); });
    const button = () => screen.getByRole("button", { name: /^Connect/ });
    expect(button().hasAttribute("disabled")).toBe(true);
    expect(button().getAttribute("type")).toBe("button");
    fireEvent.click(button());
    fireEvent.submit(screen.getByRole("dialog"));
    expect(connect).not.toHaveBeenCalled();
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS); });
    expect(button().hasAttribute("disabled")).toBe(false);
    act(() => { mockDappStore.desktopConnectReview = {}; });
    expect(button().hasAttribute("disabled")).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(APPROVAL_ARMING_MS); });
    await act(async () => { fireEvent.click(button()); await Promise.resolve(); });
    await act(async () => { fireEvent.click(button()); await Promise.resolve(); });
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
