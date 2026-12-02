import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { logger } from "@/utils/log";
import { PinVerificationError, verifyPinWithLimit } from "@/utils/crypto/verifyPinWithLimit";
import { transactionHistoryStore } from "@/stores/transactionHistoryStore";
import { observeHistoryBroadcast } from "@/utils/historyBroadcast";
import { unsignedQuantity } from "@/utils/transactionHistory";
import { formatUnits } from "@/utils/web3/units";
/**
 * DApp Approval Modal - Full approval/rejection UI rendered in WebView.
 * Single source of truth for all dApp request approvals.
 */

import { useState, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import { toJS } from "mobx";
import { observer } from "mobx-react-lite";
import { useStore } from "@/stores/store";
import { quoteFees, type FeeLevel } from "@/stores/qrlStore";
import type { Web3QRLInterface } from "@theqrl/web3";
import {
  assertSignedFeeWithinApproved,
  type ApprovedFee,
} from "@/utils/web3/feePolicy";
import { Dialog, DialogContent, DialogTitle } from "@/components/UI/Dialog";
import { Button } from "@/components/UI/Button";
import DAppTransactionReview from "./DAppTransactionReview";
import DAppMessageReview from "./DAppMessageReview";
import DAppTypedDataReview from "./DAppTypedDataReview";
import { vaultApprovalBlocked } from "@/utils/signing/quantaVault";
import { reviewGeneration, reviewValueKey } from "./reviewIdentity";
import { formatDAppRequestError } from "./requestError";
import { utils } from "@theqrl/web3";
import {
  DeviceCredentialUnavailableError,
  decryptStoredSeedWithPin,
} from "@/utils/crypto";
import {
  clearNativeInjectedPin,
  getNativeInjectedPin,
  isInNativeApp,
  isIOSNativeApp,
} from "@/utils/nativeApp";
import { useHasNativeInjectedPin } from "@/hooks/useHasNativeInjectedPin";
import { APPROVAL_LOCK_EVENT, useArmingWindow } from "@/hooks/useArmingWindow";
import { shouldPromptReturnToBrowser } from "./returnToBrowserHint";
import {
  approvedFeeForRequest,
  isFeeApprovalPending,
  type FeePreviewState,
} from "./approvalFeeGate";
import StorageUtil from "@/utils/storage/storage";
import { getExplorerTxUrl } from "@/config";
import { IS_V3_PROFILE } from '@/config/runtimeProfile';
import { formatQuantaValue } from "@/utils/formatting";
import { QrlAddress } from "@/components/UI/QrlAddress";
import {
  waitForTransactionReceipt,
} from "@/utils/web3/txPolling";
import {
  bytesToHex,
  computeMessageDigest,
  computeTypedDataDigest,
  hexToBytes,
  SCHEME_VERSION_MSG,
  signMessage,
  signTypedData,
  typedDataSchemeVersion,
  SignMessageParamsSchema,
  SignTypedDataParamsSchema,
} from "@/utils/signing";
import { Loader, Check, X, ExternalLink, Shield, Globe } from "lucide-react";
import type { TxProgressState } from "@/stores/dappConnectStore";
import type { PendingDAppRequest } from "@/services/dappConnect/types";
import {
  INTERNAL_ERROR_CODE,
  INVALID_PARAMS_CODE,
  UNAUTHORIZED_CODE,
  USER_REJECTED_CODE,
  USER_REJECTED_MESSAGE,
} from "@/services/dappConnect/types";
import type { ZodError } from "zod";
import {
  isDesktop,
  desktopSigner,
  buildDappOrigin,
  desktopSigningError,
} from "@/desktop/bridge";
import { isExactQrlAccount } from "@/services/dappConnect/accountBinding";
import {
  assertRequestedTransactionChain,
  TransactionChainMismatchError,
  canonicalChainId,
  readWalletChainId,
} from "@/services/dappConnect/rpcProvider";
import { getDAppReceiptStatus, waitForDAppBroadcastSettlement } from "./dappBroadcastSettlement";
import {
  walletMutations,
  type WalletMutationToken,
} from "@/utils/nativeWalletMutation";
import {
  TransactionWouldRevertError,
  asOptionalString,
  assertTransactionWouldNotRevert,
} from "./dappRevertPrecheck";
import { isRecord } from "@/utils/guards";
import { createDAppRequestAnswer } from "./dappRequestAnswer";
import {
  buildReviewedDAppTransaction,
  desktopTransactionArgs,
  requestedGasLimit,
} from "./dappTransaction";

function formatZodIssues(error: ZodError): string {
  // path segments can be symbols (e.g. a MobX admin key surfaced by zod's
  // record key check); String() coerces them safely whereas Array.join would
  // throw "Cannot convert a Symbol value to a string" and crash the render.
  return (
    error.issues
      .map(
        (i) =>
          `${i.path.length ? i.path.map(String).join(".") : "(root)"}: ${i.message}`,
      )
      .join("; ") || "malformed params"
  );
}

const METHOD_LABELS: Record<string, ParseKeys<["dapps", "common", "settings", "transfer"]>> = {
  qrl_requestAccounts: "dapps:connectAccount",
  qrl_sendTransaction: "dapps:sendTransaction",
  qrl_signTransaction: "dapps:signTransaction",
  qrl_signMessage: "dapps:signMessage",
  qrl_signTypedData: "dapps:signTypedData",
  wallet_addQrlChain: "dapps:addNetwork",
  wallet_switchQrlChain: "dapps:switchNetwork",
};

/** Requests that sign or send for the session's chain. */
const SESSION_CHAIN_METHODS: ReadonlySet<string> = new Set([
  "qrl_sendTransaction",
  "qrl_signTransaction",
  "qrl_signMessage",
  "qrl_signTypedData",
]);

const GAS_ESTIMATE_BUFFER_MULTIPLIER = 1.2;
// dApp requests carry no fee selector; sign at the send screen's default level.
const DAPP_FEE_LEVEL: FeeLevel = "medium";

/**
 * The PIN this signing tap unlocks with: the Device Login PIN when the app
 * handed one over, else the typed PIN.
 */
function pinForSigning(typedPin: string): { usedNativePin: boolean; pinToUse: string } {
  const injected = getNativeInjectedPin();
  return { usedNativePin: Boolean(injected), pinToUse: injected || typedPin };
}

function reviewContentKey(request: PendingDAppRequest | null, account: string, chain: unknown): string {
  return reviewValueKey(
    [request?.sessionId, request?.id, request?.method, toJS(request?.params),
      toJS(request?.dappInfo), account, chain],
  );
}

/** The first request parameter as a record, or an empty record when it is absent or malformed. */
function firstParamRecord(params: unknown[] | undefined): Record<string, unknown> {
  const first = params?.[0];
  return isRecord(first) ? first : {};
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * The gas limit a dApp transaction will be signed with.
 *
 * Shared by the fee preview and the approve path so the figure shown and the
 * figure signed come from the same rule.
 */
async function resolveDAppGasLimit(
  web3: Web3QRLInterface,
  txParams: Record<string, unknown>,
): Promise<number> {
  const explicitGas = requestedGasLimit(txParams);
  if (explicitGas !== undefined) return Number(explicitGas);
  const data = optionalString(txParams["data"]) || "0x";
  if (data && data !== "0x") {
    const estimated = await web3.estimateGas({
      from: optionalString(txParams["from"]),
      to: optionalString(txParams["to"]),
      value: optionalString(txParams["value"]) ?? "0x0",
      data,
    });
    return Math.ceil(Number(estimated) * GAS_ESTIMATE_BUFFER_MULTIPLIER);
  }
  return 21000;
}

/** "Up to N Quanta", the approved fee ceiling. */
function formatMaxNetworkFee(gasLimit: number, maxFeePerGas: bigint): string {
  return formatQuantaValue(BigInt(gasLimit) * maxFeePerGas);
}


function toUserFacingError(error: string): string {
  const msg = error.toLowerCase();
  if (msg.includes("insufficient funds")) {
    return "Insufficient funds for this transaction.";
  }
  if (msg.includes("nonce too low")) {
    return "Transaction nonce is too low. Please retry.";
  }
  if (msg.includes("already known")) {
    return "This transaction was already submitted.";
  }
  if (msg.includes("user denied") || msg.includes("rejected")) {
    return "Request was rejected.";
  }
  return "Transaction failed. Please verify details and try again.";
}

/**
 * Shared PIN-unlock: pulls the encrypted seed for `activeAddress` and
 * decrypts it. Callers handle their own UX side effects (progress states,
 * error display); this helper just produces a hexSeed or a reason string.
 */
async function unlockHexSeed(
  pinToUse: string,
  activeAddress: string,
  signingGeneration: WalletMutationToken,
): Promise<{ hexSeed: string } | { error: string; retryPin?: boolean }> {
  if (!pinToUse) return { error: "Please enter your PIN" };
  // A malformed PIN never reaches the decryption, so it costs no attempt.
  if (!/^\d{4,6}$/.test(pinToUse)) return { error: "PIN must be 4 to 6 digits" };
  if (!walletMutations.isCurrent(signingGeneration)) {
    return { error: "Wallet changed while preparing the request" };
  }
  const blockchainVal = await StorageUtil.getBlockChain();
  const encryptedSeed = await StorageUtil.getEncryptedSeed(
    blockchainVal,
    activeAddress,
  );
  if (!encryptedSeed) return { error: "No encrypted seed found" };
  try {
    const decrypted = await verifyPinWithLimit(() =>
      decryptStoredSeedWithPin(
        blockchainVal,
        activeAddress,
        encryptedSeed,
        pinToUse,
        signingGeneration,
      ),
    );
    return { hexSeed: decrypted.hexSeed };
  } catch (error) {
    if (!walletMutations.isCurrent(signingGeneration)) {
      return { error: "Wallet changed while preparing the request" };
    }
    if (error instanceof PinVerificationError) {
      return { error: error.message, retryPin: true };
    }
    return {
      error:
        error instanceof DeviceCredentialUnavailableError
          ? "Wallet device security credential unavailable; re-import the seed"
          : "Failed to unlock the seed. Please try again.",
    };
  }
}

function assertSigningGenerationCurrent(token: WalletMutationToken): void {
  if (!walletMutations.isCurrent(token)) {
    throw new Error("Wallet changed while preparing the request");
  }
}

const DAppApprovalModalContent = observer(({ generation }: { generation: number }) => {
  const { t } = useTranslation(["dapps", "common", "settings", "transfer"]);
  const { dappConnectStore, qrlStore, tokenStore } = useStore();
  const { currentApproval, approvalModalOpen, txProgress, txHash, txError } =
    dappConnectStore;
  /**
   * The maximum network fee for the transaction under review, quoted before
   * the user decides, with the state of that quote.
   *
   * A dApp approval used to show no fee at all, so the user approved a cost
   * they could not see. A preview that is merely absent is not good enough
   * either: while it loaded or after it failed, Approve stayed enabled and the
   * signing guard accepted a missing approved quote, so a later RPC answer
   * could be signed at a fee that was never on screen. The request key ties a
   * ready preview to the request it was quoted for.
   */
  const [feePreview, setFeePreview] = useState<FeePreviewState | null>(null);
  /** Bumped by the retry button to re-run a failed preview. */
  const [feePreviewAttempt, setFeePreviewAttempt] = useState(0);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [signingFailure, setSigningFailure] = useState<ReturnType<
    typeof desktopSigningError
  > | null>(null);
  const [loading, setLoading] = useState(false);
  // Device Login can finish while this dialog is open; the PIN field must
  // follow the injected PIN as it arrives or is cleared.
  const hasNativePin = useHasNativeInjectedPin();
  // Digits typed before Device Login supplied the PIN must not reappear,
  // still filled in, once the app locks and the field returns.
  useEffect(() => {
    setPin("");
  }, [hasNativePin]);
  // The app locking empties the field even when no PIN was ever handed over.
  useEffect(() => {
    const clear = () => { setPin(""); };
    window.addEventListener(APPROVAL_LOCK_EVENT, clear);
    return () => { window.removeEventListener(APPROVAL_LOCK_EVENT, clear); };
  }, []);
  /**
   * Guards a second approve in the same tick. `loading` is React state and
   * does not update until the next render, so Enter pressed twice quickly
   * would start two signs and two broadcasts.
   */
  const approveInFlightRef = useRef(false);


  // When the current approval changes (a queued request gets promoted after
  // the previous one is answered), briefly ignore dismissals: a double-click
  // on the X must not reject a request the user never saw rendered.
  const approvalShownAtRef = useRef(0);
  // Approve ignores taps for a moment after the dialog is shown (see the hook).
  const { armed, isArmed, rearm } = useArmingWindow();
  /**
   * The fee this approval may sign, read at the moment of the tap.
   *
   * A ref, so the approve callback never holds a stale copy from the render
   * where the quote had not arrived yet, and so the quote arriving does not
   * have to rebuild the callback.
   */
  const approvedFeeRef = useRef<ApprovedFee | undefined>(undefined);
  useEffect(() => {
    approvalShownAtRef.current = Date.now();
  }, [generation]);

  const blockchain = qrlStore.qrlConnection.blockchain;
  // Focus the PIN field without scrolling the details to it. The browser's own
  // focus scroll would open the review already scrolled past its first lines.
  // Inside the phone app nothing takes the focus by itself (see
  // onOpenAutoFocus below): a focused number field makes Android open the
  // keyboard on its own when the app is reopened, over the buttons. The user
  // taps the field.
  const focusPinField = useCallback((element: HTMLInputElement | null) => {
    if (isInNativeApp()) return;
    element?.focus({ preventScroll: true });
  }, []);
  const dialogContentRef = useRef<HTMLDivElement>(null);
  const reviewedContent = reviewContentKey(currentApproval, qrlStore.activeAccount.accountAddress, blockchain);

  /**
   * Preview for the two signing methods. Read nested observable params on
   * every render so an in-place edit updates the review and its visibility
   * requirement. Pre-validation gives malformed requests a clear explanation
   * before the user approves.
   *
   */
  const signingPreview = (() => {
    if (!currentApproval) return null;
    const { method } = currentApproval;
    // De-proxy the observable params (see handleApprove): zod's record key
    // check would otherwise trip over MobX's Symbol(mobx administration) key
    // and formatZodIssues would throw while rendering.
    const params = toJS(currentApproval.params);
    if (method === "qrl_signMessage") {
      const parsed = SignMessageParamsSchema.safeParse(params);
      if (!parsed.success) {
        return {
          kind: "invalid" as const,
          reason: formatZodIssues(parsed.error),
        };
      }
      try {
        const [, messageHex] = parsed.data;
        const digestHex = bytesToHex(
          computeMessageDigest(hexToBytes(messageHex)),
        );
        return { kind: "message" as const, messageHex, digestHex };
      } catch (e) {
        return {
          kind: "invalid" as const,
          reason: e instanceof Error ? e.message : String(e),
        };
      }
    }
    if (method === "qrl_signTypedData") {
      const parsed = SignTypedDataParamsSchema.safeParse(params);
      if (!parsed.success) {
        return {
          kind: "invalid" as const,
          reason: formatZodIssues(parsed.error),
        };
      }
      try {
        const payload = parsed.data[1];
        const digestHex = bytesToHex(computeTypedDataDigest(payload));
        return { kind: "typed" as const, payload, digestHex };
      } catch (e) {
        return {
          kind: "invalid" as const,
          reason: e instanceof Error ? e.message : String(e),
        };
      }
    }
    return null;
  })();

  const vaultBlocked = signingPreview?.kind === "typed" && vaultApprovalBlocked(signingPreview.payload);

  const domainChainId = signingPreview?.kind === "typed"
    ? signingPreview.payload.domain["chainId"]
    : undefined;
  const requiresChainCheck = domainChainId !== undefined;
  const web3 = qrlStore.qrlInstance;
  const [chainPreviewAttempt, setChainPreviewAttempt] = useState(0);
  const chainPreviewKey = reviewValueKey([generation, blockchain, domainChainId, chainPreviewAttempt]);
  const [chainPreview, setChainPreview] = useState<({
    requestKey: string;
    web3: Web3QRLInterface | undefined;
  } & ({ status: "ready"; chainId: string } | { status: "failed" })) | null>(null);
  useEffect(() => {
    setChainPreview(null);
    if (!requiresChainCheck) return;
    let cancelled = false;
    void readWalletChainId(web3).then(
      (chainId) => {
        if (!cancelled) setChainPreview({ status: "ready", requestKey: chainPreviewKey, web3, chainId });
      },
      (error: unknown) => {
        if (cancelled) return;
        logger.warn("[DAppConnect] Could not read the wallet chain id for typed-data review:", error);
        setChainPreview({ status: "failed", requestKey: chainPreviewKey, web3 });
      },
    );
    return () => { cancelled = true; };
  }, [chainPreviewKey, requiresChainCheck, web3]);
  // A new review generation, domain chain, network or provider starts pending
  // immediately, including the render before the effect starts its read.
  const currentChainPreview = chainPreview?.requestKey === chainPreviewKey && chainPreview.web3 === web3
    ? chainPreview : null;
  const chainApprovalPending = requiresChainCheck && currentChainPreview?.status !== "ready";
  const chainCheckFailed = requiresChainCheck && currentChainPreview?.status === "failed";
  const connectedChainId = currentChainPreview?.status === "ready" ? currentChainPreview.chainId : undefined;

  const handleApprove = useCallback(async () => {
    if (!isArmed() || !currentApproval || currentApproval !== dappConnectStore.currentApproval) return;
    // A store update and a keyboard event can share a tick before React commits
    // the new review. Bind this action to the content of its rendered review.
    if (reviewedContent !== reviewContentKey(dappConnectStore.currentApproval,
      qrlStore.activeAccount.accountAddress, qrlStore.qrlConnection.blockchain)) return;
    // Guard every entry path, including PIN Enter and a stale enabled button.
    if (vaultBlocked || chainApprovalPending || (requiresChainCheck && web3 !== qrlStore.qrlInstance)) return;
    // Synchronous, because `loading` is React state and does not update until
    // the next render: a second Enter in the same tick would otherwise start a
    // second sign and broadcast, and pay twice.
    if (approveInFlightRef.current) return;
    approveInFlightRef.current = true;

    setError(null);
    setLoading(true);

    // Answer THIS request, never "whatever is current when an await resolves":
    // a session disconnect promotes the next queued request while PIN unlock,
    // the desktop trusted confirm, or a broadcast is in flight, and answering
    // the live currentApproval would route this result to that other request.
    const { sessionId: approvalSessionId, id: approvalId } = currentApproval;
    const isStillCurrent = () =>
      dappConnectStore.isCurrentApproval(approvalSessionId, approvalId);
    // What this tap approved: the request object and its reviewed content,
    // which also carries the account and network. The PIN unlock takes a
    // second or two, so each signing path compares these with the live store
    // once more after the unlock. Transactions also pass the provider they
    // build and sign with, which must still be the one live at the tap. Typed
    // data whose domain names a chain passes the tap-time provider, which
    // checked that chain. Message signing stays offline and passes none. A
    // change fails through the existing stale-wallet error.
    const approvedProvider = qrlStore.qrlInstance;
    const assertApprovalUnchanged = (signingProvider?: typeof approvedProvider): void => {
      const providerChanged = signingProvider !== undefined
        && (signingProvider !== approvedProvider || qrlStore.qrlInstance !== approvedProvider);
      if (currentApproval !== dappConnectStore.currentApproval
        || providerChanged
        || reviewedContent !== reviewContentKey(dappConnectStore.currentApproval,
          qrlStore.activeAccount.accountAddress, qrlStore.qrlConnection.blockchain)) {
        throw new Error("Wallet changed while preparing the request");
      }
    };
    const failDesktopSigning = (cause: unknown, operation: string): void => {
      const failure = desktopSigningError(cause);
      if (failure.code === USER_REJECTED_CODE || !isStillCurrent()) {
        dappConnectStore.rejectRequestById(
          approvalSessionId,
          approvalId,
          failure.message,
          failure.code,
        );
        return;
      }
      // Keep the failure visible until Close, Escape or X answers this request.
      setSigningFailure(failure);
      setError(`${operation} signing failed: ${failure.message}`);
    };
    // A request the wallet cannot act on: keep the reason on screen until
    // Close, and answer the dApp with a code that says why (Close would
    // otherwise report a decline).
    const failRequestView = (message: string, code: number): void => {
      setSigningFailure({ code, message });
      setError(message);
      setLoading(false);
    };
    const setCurrentTxProgress = (
      state: TxProgressState,
      hash?: string,
      progressError?: string,
    ) =>
      dappConnectStore.setTxProgressForApproval(
        approvalSessionId,
        approvalId,
        state,
        hash,
        progressError,
      );

    // qrl_sendTransaction owes the dApp one thing: the transaction hash, as
    // soon as the node accepts the broadcast. Waiting for the receipt made the
    // answer depend on the wallet still being open a minute later, which on a
    // phone it is not: the user approves, switches back to the dApp, the
    // wallet backgrounds and locks, the relay drops, and a transaction that
    // mined perfectly well is never reported. A user who sees no result sends
    // again and pays twice.
    //
    // Confirmation stays in the wallet as progress, which is a local concern.
    const dAppRequest = createDAppRequestAnswer({
      approve: (result) =>
        { dappConnectStore.sendApprovalResultById(approvalSessionId, approvalId, result); },
      reject: (message, code) =>
        { dappConnectStore.sendRejectionResultById(approvalSessionId, approvalId, message, code); },
    });
    let broadcastDetails: Omit<Parameters<typeof transactionHistoryStore.record>[0], "hash"> | undefined;
    const answerDApp = (hash: string): void => {
      if (broadcastDetails) transactionHistoryStore.record({ ...broadcastDetails, hash });
      dAppRequest.answer(hash);
    };
    // Never after an answer: the dApp holds a hash for a transaction that is
    // on its way, and a later revert is something it observes on chain.
    const rejectDApp = (message: string, code: number): void => { dAppRequest.reject(message, code); };

    const reportUnknownTransaction = (hash: string, message: string) => {
      setCurrentTxProgress("unknown", hash, message);
      if (hash) {
        // A send request can return its broadcast hash while inclusion is unknown.
        answerDApp(hash);
        // Keep looking. An unknown outcome very often turns into a perfectly
        // ordinary receipt a slot later, and resolving it here is what stops
        // the user sending the same transaction twice.
        void watchUnknownTransaction(hash);
      } else {
        rejectDApp(message, INTERNAL_ERROR_CODE);
      }
      if (isStillCurrent()) {
        setPin("");
        setLoading(false);
      }
    };

    /**
     * Poll for the receipt of a transaction whose broadcast outcome was never
     * established, and move the wallet off "unknown" if it lands. The dApp
     * already has the hash, so this only updates what the user sees.
     */
    const watchUnknownTransaction = async (hash: string): Promise<void> => {
      const provider = qrlStore.qrlInstance;
      if (!provider) return;
      try {
        const outcome = await waitForTransactionReceipt(
          (candidate) => provider.getTransactionReceipt(candidate),
          hash,
          // Stop as soon as this approval is no longer the one on screen: a
          // close, a session disconnect, a logout or a wallet wipe all end any
          // reason to keep polling, and this otherwise ran for seven minutes.
          { cancelled: () => !isStillCurrent() },
        );
        if (outcome.status !== "receipt") return;
        if (broadcastDetails) {
          transactionHistoryStore.settle(broadcastDetails.blockchain, broadcastDetails.from, hash, outcome.receipt);
        }
        const succeeded = getDAppReceiptStatus(outcome.receipt, hash);
        if (succeeded === undefined) return;
        if (!isStillCurrent()) return;
        setCurrentTxProgress(
          succeeded ? "confirmed" : "failed",
          hash,
          succeeded ? undefined : "Transaction has been reverted by the QRVM",
        );
      } catch (error) {
        logger.log(
          "[DAppConnect] watching an unknown transaction did not complete:",
          error instanceof Error ? error.message : String(error),
        );
      }
    };

    try {
      const { method } = currentApproval;
      if (IS_V3_PROFILE) await qrlStore.assertNetworkReady();
      // The network may have changed while this request waited. Its session
      // signs only on the chain it was set up on; the failure stays on screen
      // until Close answers the dApp with it.
      const networkError = IS_V3_PROFILE && SESSION_CHAIN_METHODS.has(method)
        ? dappConnectStore.sessionNetworkError(approvalSessionId)
        : null;
      if (networkError !== null) {
        setSigningFailure({ code: 4100, message: networkError });
        setError(networkError);
        setPin("");
        return;
      }
      // currentApproval is a deep MobX observable, so its nested params objects
      // carry a Symbol(mobx administration) key. zod's z.record key check walks
      // own symbols and rejects that key (and the signing encoders must hash a
      // plain object anyway), so de-proxy to plain JS before validating/signing.
      // toJS is digest-neutral: the encoder reads fields by name in type order.
      const params = toJS(currentApproval.params);

      // Desktop: dApp provenance for the trusted confirm modal (sanitised to
      // the desktop schema; the modal labels it unverified/dApp-supplied).
      const dappOrigin = isDesktop
        ? buildDappOrigin(
            currentApproval.dappInfo.name,
            currentApproval.dappInfo.url,
            currentApproval.sessionId,
          )
        : undefined;

      if (method === "qrl_requestAccounts") {
        const activeAddress = qrlStore.activeAccount.accountAddress;
        dappConnectStore.approveRequestById(
          approvalSessionId,
          approvalId,
          activeAddress ? [activeAddress] : [],
        );
        setPin("");
        return;
      }

      if (method === "wallet_addQrlChain") {
        // This wallet has no durable chain registry. A success response would
        // claim a network was added even though future requests still use the
        // configured provider.
        dappConnectStore.rejectRequestById(
          approvalSessionId,
          approvalId,
          "Adding networks is not supported by this wallet",
          4200,
        );
        setPin("");
        return;
      }

      if (method === "wallet_switchQrlChain") {
        // Desktop is single-network: main builds/signs/broadcasts against its
        // configured RPC + chain id, so honouring a renderer-side switch would
        // silently sign for a different chain than the dApp expects. Reject
        // with 4902 (EIP-3326 unrecognized/unavailable chain) and leave the
        // renderer state unchanged. Code 4901 would falsely signal a transient
        // provider disconnect and invite reconnect loops.
        if (isDesktop) {
          dappConnectStore.rejectRequestById(
            approvalSessionId,
            approvalId,
            "The desktop wallet is pinned to its configured chain",
            4902,
          );
          setPin("");
          return;
        }

        try {
          const request = firstParamRecord(params);
          const requestedChainId = canonicalChainId(request["chainId"]);
          const walletChainId = await readWalletChainId(qrlStore.qrlInstance);
          if (requestedChainId !== walletChainId) {
            dappConnectStore.rejectRequestById(
              approvalSessionId,
              approvalId,
              `The wallet is connected to ${walletChainId} and cannot switch to ${requestedChainId}`,
              4902,
            );
            setPin("");
            return;
          }
        } catch (error) {
          logger.warn("[DAppConnect] Could not verify the requested network:", error);
          dappConnectStore.rejectRequestById(
            approvalSessionId,
            approvalId,
            "The wallet could not verify the requested network",
            4902,
          );
          setPin("");
          return;
        }
        dappConnectStore.approveRequestById(
          approvalSessionId,
          approvalId,
          null,
        );
        setPin("");
        return;
      }

      if (
        method === "qrl_sendTransaction" ||
        method === "qrl_signTransaction"
      ) {
        const activeAddress = qrlStore.activeAccount.accountAddress;
        if (!activeAddress) {
          failRequestView("No active account", UNAUTHORIZED_CODE);
          return;
        }

        // Bind the required transaction `from` to the live active account at
        // approve-click. The active account can flip while this approval sits
        // open, so an exact comparison prevents signing for a different wallet.
        const requestedFrom =
          optionalString(firstParamRecord(params)["from"]) ?? "";
        if (!isExactQrlAccount(requestedFrom, activeAddress)) {
          failRequestView("Signer mismatch: request is for a different account", UNAUTHORIZED_CODE);
          return;
        }

        await assertRequestedTransactionChain(
          firstParamRecord(params),
          qrlStore.qrlInstance,
        );
        if (!isStillCurrent() || qrlStore.activeAccount.accountAddress !== activeAddress) {
          throw new Error("Wallet changed while verifying the transaction chain");
        }

        const historyParams = firstParamRecord(params);
        const historyValue = unsignedQuantity(historyParams["value"] ?? "0");
        const historyTo = historyParams["to"] ?? "";
        if (historyValue !== null && typeof historyTo === "string") {
          broadcastDetails = {
            blockchain, from: activeAddress, to: historyTo, amount: formatUnits(historyValue),
          };
        }

        // Desktop: build + confirm + sign in the isolated signer (its own
        // trusted modal), then broadcast for send / return raw for sign. No
        // PIN, no seed in the renderer.
        if (isDesktop) {
          const txParamsD = firstParamRecord(params);
          // One construction for both desktop methods, including the
          // explicitly requested gas limit that the web and mobile path below
          // already honours. Some contract flows need headroom the wallet's own
          // estimate cannot see (QuantaSwap HTLCv3 settlement asks for
          // estimateGas + 250000, and a settlement that runs out of gas defers
          // the payout into a credit). Main builds with max(that, its own
          // buffered estimate), so a too-low request still cannot produce a
          // failing transaction. `from` is the live active account bound above,
          // deliberately ignoring the dApp's own `from`.
          const desktopArgs = desktopTransactionArgs(txParamsD, activeAddress);
          // The receipt wait below can outlive this approval being current (a
          // session disconnect promotes the queue mid-poll); always answer the
          // CAPTURED request, but only paint progress while it is still shown.
          try {
            setCurrentTxProgress("signing");
            if (method === "qrl_signTransaction") {
              const rawTx = await desktopSigner.signTransactionOnly(
                desktopArgs,
                dappOrigin,
              );
              dappConnectStore.approveRequestById(
                approvalSessionId,
                approvalId,
                rawTx,
              );
              return;
            }
            setCurrentTxProgress("broadcasting");
            const { transactionHash } =
              await desktopSigner.signAndSendTransaction(
                desktopArgs,
                dappOrigin,
              );
            // The node accepted the broadcast, so the dApp gets its hash now,
            // the same as the web path. The receipt poll below only drives the
            // wallet's own progress display. The desktop bridge exposes no
            // receipt API, so it polls the renderer's own provider.
            setCurrentTxProgress("confirming", transactionHash);
            answerDApp(transactionHash);

            const web3ForReceipt = qrlStore.qrlInstance;
            if (!web3ForReceipt) {
              reportUnknownTransaction(transactionHash, "Transaction was broadcast, but confirmation is unavailable. Check the explorer before sending again.");
              return;
            }

            const outcome = await waitForTransactionReceipt(
              (hash) => web3ForReceipt.getTransactionReceipt(hash),
              transactionHash,
            );

            if (outcome.status === "receipt") {
              transactionHistoryStore.settle(blockchain, activeAddress, transactionHash, outcome.receipt);
            }
            const succeeded = outcome.status === "receipt"
              ? getDAppReceiptStatus(outcome.receipt, transactionHash) : undefined;
            if (succeeded === undefined) {
              reportUnknownTransaction(transactionHash, "Transaction was broadcast, but confirmation is unavailable. Check the explorer before sending again.");
              return;
            }
            if (succeeded) {
              setCurrentTxProgress("confirmed", transactionHash);
              return;
            }

            throw new Error("Transaction has been reverted by the QRVM");
          } catch (e) {
            const errMsg = e instanceof Error ? e.message : String(e);
            logger.log("[DAppConnect] desktop tx error:", errMsg);
            const userError = toUserFacingError(errMsg);
            setCurrentTxProgress("failed", undefined, userError);
            // A no-op once the hash was answered: a revert after a successful
            // broadcast is not a rejected request. Pressing Reject in the
            // desktop's own confirm window is the user's decline (4001);
            // every other failure here is the wallet's or the node's.
            const failure = desktopSigningError(e);
            rejectDApp(
              failure.code === USER_REJECTED_CODE
                ? USER_REJECTED_MESSAGE
                : `Transaction failed: ${userError}`,
              failure.code,
            );
          }
          return;
        }

        // A Device Login PIN that no longer decrypts (changed since it was
        // injected) is dropped on "Incorrect PIN" so the PIN field returns.
        const { usedNativePin, pinToUse } = pinForSigning(pin);
        // Guard empty PIN *before* entering the 'signing' progress state.
        // Once txProgress leaves 'idle' the modal switches to its terminal
        // view (PIN input unmounts, only a Close button remains), so an empty
        // PIN reaching the unlock below would strand the user with no retry
        // and leave the dApp request unanswered.
        if (!pinToUse) {
          setError("Please enter your PIN");
          setLoading(false);
          return;
        }
        // A malformed PIN never reaches the unlock, so it costs no attempt.
        if (!/^\d{4,6}$/.test(pinToUse)) {
          setError("PIN must be 4 to 6 digits");
          setLoading(false);
          return;
        }

        // Stage: signing
        setCurrentTxProgress("signing");

        const signingGeneration = walletMutations.captureGeneration();
        const unlocked = await unlockHexSeed(
          pinToUse,
          activeAddress,
          signingGeneration,
        );
        if ("error" in unlocked) {
          setError(unlocked.error);
          if (unlocked.retryPin) {
            // Recoverable: reset to the editable state so the user can retry.
            if (usedNativePin) clearNativeInjectedPin();
            setPin("");
            if (isStillCurrent()) dappConnectStore.resetTxProgress();
          } else {
            // Non-recoverable (e.g. no stored seed). Answer the dApp so its
            // request does not hang, then show the terminal failed state.
            setCurrentTxProgress("failed", undefined, unlocked.error);
            dappConnectStore.sendRejectionResultById(
              approvalSessionId,
              approvalId,
              unlocked.error,
              INTERNAL_ERROR_CODE,
            );
          }
          setLoading(false);
          return;
        }
        const hexSeed = unlocked.hexSeed;

        const txParams = firstParamRecord(params);
        const web3 = qrlStore.qrlInstance;
        if (!web3) {
          setError("Web3 not initialized");
          setCurrentTxProgress("failed", undefined, "Web3 not initialized");
          dappConnectStore.sendRejectionResultById(
            approvalSessionId,
            approvalId,
            "Web3 not initialized",
            INTERNAL_ERROR_CODE,
          );
          setLoading(false);
          return;
        }
        // A change during the unlock stops here, before any nonce, fee or gas
        // call. The check before signing covers the build that follows.
        assertApprovalUnchanged(web3);

        const nonce = await web3.getTransactionCount(activeAddress, "pending");
        // Same fee policy as the send screen: the node's suggested tip plus
        // base-fee headroom, so a rising base fee cannot strand the tx.
        const fees = await quoteFees(web3, DAPP_FEE_LEVEL);
        const txData = optionalString(txParams["data"]) || "0x";
        const txValue = optionalString(txParams["value"]) ?? "0x0";

        let gas: string | number;
        const explicitGas = requestedGasLimit(txParams);
        if (explicitGas !== undefined) {
          gas = explicitGas;
        } else if (txData && txData !== "0x") {
          const estimated = await web3.estimateGas(
            {
              from: activeAddress,
              to: optionalString(txParams["to"]),
              value: txValue,
              data: txData,
            },
            // Same block tag as the revert pre-check. At `latest` a dApp that
            // sends no gas still had its transaction refused for depending on
            // one that is only in the mempool.
            "pending",
          );
          gas = Math.ceil(Number(estimated) * GAS_ESTIMATE_BUFFER_MULTIPLIER);
        } else {
          gas = 21000;
        }

        // Sign no more than the figure the approval screen showed, as a total.
        // quoteFees already refuses a quote outside the wallet's safety
        // limits; this refuses a price that grew between the preview and the
        // tap, a gas limit that grew after a re-estimate, and an approval with
        // no displayed fee behind it at all. The displayed maximum is
        // gas x maxFeePerGas, so guarding only the price let a tenfold gas
        // increase through at an unchanged price.
        assertSignedFeeWithinApproved(
          { quote: fees, gasLimit: BigInt(gas) },
          approvedFeeRef.current,
        );

        const txObject = buildReviewedDAppTransaction(txParams, {
          gas,
          nonce: Number(nonce),
          maxFeePerGasHex: utils.toHex(fees.maxFeePerGas),
          maxPriorityFeePerGasHex: utils.toHex(fees.maxPriorityFeePerGas),
        });

        // Ask the node whether this would revert before spending gas on it.
        // Answering at broadcast means a doomed transaction would otherwise be
        // reported as accepted and then burn the fee. Advisory: anything other
        // than a clear revert lets the send proceed.
        await assertTransactionWouldNotRevert(web3, {
          from: asOptionalString(txObject["from"]),
          to: asOptionalString(txObject["to"]),
          value: asOptionalString(txObject["value"]),
          data: asOptionalString(txObject["data"]),
          gas: asOptionalString(txObject["gas"]),
        });

        // Stage: broadcasting
        setCurrentTxProgress("broadcasting");

        assertSigningGenerationCurrent(signingGeneration);
        if (IS_V3_PROFILE) await qrlStore.assertNetworkReady(web3);
        await assertRequestedTransactionChain(txParams, web3);
        assertSigningGenerationCurrent(signingGeneration);
        assertApprovalUnchanged(web3);
        const signedTx = await web3.accounts.signTransaction({ ...txObject,
          ...(IS_V3_PROFILE ? { chainId: qrlStore.signingChainId() } : {}),
        }, hexSeed);
        assertSigningGenerationCurrent(signingGeneration);

        if (!signedTx.rawTransaction) {
          setCurrentTxProgress(
            "failed",
            undefined,
            "Failed to sign transaction",
          );
          dappConnectStore.sendRejectionResultById(
            approvalSessionId,
            approvalId,
            "Failed to sign transaction",
            INTERNAL_ERROR_CODE,
          );
          setLoading(false);
          return;
        }

        if (method === "qrl_signTransaction") {
          assertSigningGenerationCurrent(signingGeneration);
          dappConnectStore.approveRequestById(
            approvalSessionId,
            approvalId,
            signedTx.rawTransaction,
          );
          setPin("");
          setLoading(false);
          return;
        }

        // Use PromiEvent to get real broadcasting → confirming transition
        assertSigningGenerationCurrent(signingGeneration);
        if (IS_V3_PROFILE) await qrlStore.assertNetworkReady(web3);
        assertSigningGenerationCurrent(signingGeneration);
        // Signing and the network check above take time too: a request
        // dropped or changed meanwhile is never broadcast.
        assertApprovalUnchanged(web3);
        // web3 runs its own revert check before sending, at `latest`, and
        // blocks the broadcast on any JSON-RPC error including "method does
        // not exist". That made the advisory pending-block check above
        // decorative and the gate that actually decided sit at the wrong
        // block. One gate now: the one above.
        const promiEvent = web3.sendSignedTransaction(
          signedTx.rawTransaction,
          undefined,
          { checkRevertBeforeSending: false },
        );

        if (broadcastDetails) {
          broadcastDetails = { ...broadcastDetails, nonce };
          observeHistoryBroadcast(promiEvent, broadcastDetails);
        }
        await waitForDAppBroadcastSettlement(
          promiEvent,
          {
          onUnknown: reportUnknownTransaction,
          onTransactionHash: (hash) => {
            // The node accepted the broadcast, so the dApp gets its hash now.
            // Everything below this point is the wallet's own progress UI.
            setCurrentTxProgress("confirming", hash);
            answerDApp(hash);
          },
          onSuccess: (hash) => {
            // Normally a no-op, because the hash already answered. It is the
            // backstop for a missed or non-string transactionHash event,
            // which would otherwise leave the request unanswered for good.
            answerDApp(hash);
            setCurrentTxProgress("confirmed", hash);
            if (isStillCurrent()) {
              setPin("");
              setLoading(false);
            }
          },
          onFailure: (txErrMsg) => {
            // Log the raw node/broadcast reason (bridges to Metro as a
            // [WebView] line; logger.error does not bridge) since
            // toUserFacingError intentionally hides it from the UI.
            logger.log("[DAppConnect] tx broadcast error:", txErrMsg);
            const userError = toUserFacingError(txErrMsg);
            setCurrentTxProgress("failed", undefined, userError);
            // Only a broadcast that never produced a hash is a rejection. A
            // revert after the node accepted the transaction is not: the dApp
            // already holds the hash and observes the outcome on chain.
            rejectDApp(`Transaction failed: ${userError}`, INTERNAL_ERROR_CODE);
            if (isStillCurrent()) {
              setPin("");
              setLoading(false);
            }
          },
          },
          {
            // Derived from the signed bytes, so it is known before the
            // broadcast. When the node never answers, the dApp gets this hash,
            // so it tracks the submitted transaction and does not send it again.
            localHash:
              typeof signedTx.transactionHash === "string"
                ? signedTx.transactionHash
                : undefined,
          },
        );
        return;
      }

      if (method === "qrl_signMessage") {
        const parsed = SignMessageParamsSchema.safeParse(params);
        if (!parsed.success) {
          failRequestView(
            `Invalid qrl_signMessage params: ${formatZodIssues(parsed.error)}`,
            INVALID_PARAMS_CODE,
          );
          return;
        }
        const [signerParam, messageHex] = parsed.data;
        const activeAddress = qrlStore.activeAccount.accountAddress;
        if (!activeAddress) {
          failRequestView("No active account", UNAUTHORIZED_CODE);
          return;
        }
        if (!isExactQrlAccount(signerParam, activeAddress)) {
          failRequestView("Signer mismatch: request is for a different account", UNAUTHORIZED_CODE);
          return;
        }
        // Desktop: sign in the isolated signer (its own trusted modal); no PIN,
        // no seed in the renderer. The active address rides along so the
        // signer can reject if its session diverged from renderer state, and
        // the response is reshaped to the same rich object the web path
        // returns (the dApp must not see the bridge-internal `kind`).
        if (isDesktop) {
          try {
            const result = await desktopSigner.signMessage(
              messageHex,
              activeAddress,
              dappOrigin,
            );
            if (!isExactQrlAccount(result.signer, activeAddress)) {
              throw new Error(
                "the desktop signer does not match the requested signer",
              );
            }
            dappConnectStore.approveRequestById(approvalSessionId, approvalId, {
              signature: result.signature,
              publicKey: result.publicKey,
              signer: result.signer,
              ...(result.descriptor ? { descriptor: result.descriptor } : {}),
              digest: result.digest,
              schemeVersion: result.schemeVersion ?? SCHEME_VERSION_MSG,
            });
          } catch (e) {
            failDesktopSigning(e, "Message");
          }
          setLoading(false);
          return;
        }
        const { usedNativePin, pinToUse } = pinForSigning(pin);
        const signingGeneration = walletMutations.captureGeneration();
        const unlocked = await unlockHexSeed(
          pinToUse,
          activeAddress,
          signingGeneration,
        );
        if ("error" in unlocked) {
          if (unlocked.retryPin) {
            if (usedNativePin) clearNativeInjectedPin();
            setPin("");
          }
          setError(unlocked.error);
          // Empty or malformed PINs stay retryable. Anything else (no seed,
          // failed unlock, wallet changed) cannot be fixed by typing again, so
          // the dApp gets its answer.
          if (!unlocked.retryPin && /^\d{4,6}$/.test(pinToUse)) {
            dappConnectStore.rejectRequestById(
              approvalSessionId,
              approvalId,
              unlocked.error,
              INTERNAL_ERROR_CODE,
            );
          }
          setLoading(false);
          return;
        }
        try {
          assertSigningGenerationCurrent(signingGeneration);
          if (IS_V3_PROFILE) await qrlStore.assertNetworkReady();
          assertSigningGenerationCurrent(signingGeneration);
          assertApprovalUnchanged();
          const result = signMessage(messageHex, unlocked.hexSeed);
          if (!isExactQrlAccount(result.signer, activeAddress)) {
            throw new Error(
              "the stored seed does not match the requested signer",
            );
          }
          assertSigningGenerationCurrent(signingGeneration);
          dappConnectStore.approveRequestById(
            approvalSessionId,
            approvalId,
            result,
          );
        } catch (e) {
          // Reject the dApp here on a signing failure, so the error message is
          // specific and the request is always answered.
          const errMsg = e instanceof Error ? e.message : String(e);
          setError(`Message signing failed: ${errMsg}`);
          dappConnectStore.rejectRequestById(
            approvalSessionId,
            approvalId,
            `Message signing failed: ${errMsg}`,
            INTERNAL_ERROR_CODE,
          );
          setLoading(false);
          return;
        }
        setPin("");
        return;
      }

      if (method === "qrl_signTypedData") {
        const parsed = SignTypedDataParamsSchema.safeParse(params);
        if (!parsed.success) {
          failRequestView(
            `Invalid qrl_signTypedData params: ${formatZodIssues(parsed.error)}`,
            INVALID_PARAMS_CODE,
          );
          return;
        }
        const [signerParam, payload] = parsed.data;
        if (vaultApprovalBlocked(payload)) {
          setError(t("dapps:vaultRefundError"));
          setLoading(false);
          return;
        }
        const activeAddress = qrlStore.activeAccount.accountAddress;
        if (!activeAddress) {
          failRequestView("No active account", UNAUTHORIZED_CODE);
          return;
        }
        if (!isExactQrlAccount(signerParam, activeAddress)) {
          failRequestView("Signer mismatch: request is for a different account", UNAUTHORIZED_CODE);
          return;
        }
        // Desktop: the isolated signer hashes and signs the typed data and
        // shows it on its trusted confirm window; the renderer never holds
        // the seed. Same signer binding and response reshaping as the
        // message arm.
        if (isDesktop) {
          try {
            const result = await desktopSigner.signTypedData(
              payload,
              activeAddress,
              dappOrigin,
            );
            if (!isExactQrlAccount(result.signer, activeAddress)) {
              throw new Error(
                "the desktop signer does not match the requested signer",
              );
            }
            // The payload's types decide the scheme; a signer answer that
            // names another one was not made for this payload.
            const schemeVersion = typedDataSchemeVersion(payload);
            if (
              result.schemeVersion !== undefined &&
              result.schemeVersion !== schemeVersion
            ) {
              throw new Error(
                `the desktop signer used ${result.schemeVersion}, the payload requires ${schemeVersion}`,
              );
            }
            dappConnectStore.approveRequestById(approvalSessionId, approvalId, {
              signature: result.signature,
              publicKey: result.publicKey,
              signer: result.signer,
              ...(result.descriptor ? { descriptor: result.descriptor } : {}),
              digest: result.digest,
              schemeVersion,
              domain: payload.domain,
            });
          } catch (e) {
            failDesktopSigning(e, "Typed-data");
          }
          setLoading(false);
          return;
        }
        const { usedNativePin, pinToUse } = pinForSigning(pin);
        const signingGeneration = walletMutations.captureGeneration();
        const unlocked = await unlockHexSeed(
          pinToUse,
          activeAddress,
          signingGeneration,
        );
        if ("error" in unlocked) {
          if (unlocked.retryPin) {
            if (usedNativePin) clearNativeInjectedPin();
            setPin("");
          }
          setError(unlocked.error);
          // Empty or malformed PINs stay retryable. Anything else (no seed,
          // failed unlock, wallet changed) cannot be fixed by typing again, so
          // the dApp gets its answer.
          if (!unlocked.retryPin && /^\d{4,6}$/.test(pinToUse)) {
            dappConnectStore.rejectRequestById(
              approvalSessionId,
              approvalId,
              unlocked.error,
              INTERNAL_ERROR_CODE,
            );
          }
          setLoading(false);
          return;
        }
        try {
          assertSigningGenerationCurrent(signingGeneration);
          if (IS_V3_PROFILE) await qrlStore.assertNetworkReady();
          assertSigningGenerationCurrent(signingGeneration);
          // A domain chainId was checked against the provider live at the
          // tap, so that provider must still be the live one.
          assertApprovalUnchanged(requiresChainCheck ? approvedProvider : undefined);
          const result = signTypedData(payload, unlocked.hexSeed);
          if (!isExactQrlAccount(result.signer, activeAddress)) {
            throw new Error(
              "the stored seed does not match the requested signer",
            );
          }
          assertSigningGenerationCurrent(signingGeneration);
          dappConnectStore.approveRequestById(
            approvalSessionId,
            approvalId,
            result,
          );
        } catch (e) {
          // Reject the dApp on an encode or sign failure, so its request is
          // answered before its own timeout.
          const errMsg = e instanceof Error ? e.message : String(e);
          setError(`Typed data signing failed: ${errMsg}`);
          dappConnectStore.rejectRequestById(
            approvalSessionId,
            approvalId,
            `Typed data signing failed: ${errMsg}`,
            INTERNAL_ERROR_CODE,
          );
          setLoading(false);
          return;
        }
        setPin("");
        return;
      }

      // Default: approve with null
      dappConnectStore.approveRequestById(approvalSessionId, approvalId, null);
      setPin("");
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      // Log the raw cause (bridges to Metro) before toUserFacingError flattens
      // it for display.
      logger.log("[DAppConnect] approval error:", errMsg);
      // A revert the wallet caught before signing is a specific, useful
      // answer. Flattening it to "Transaction failed" and code 4001 told the
      // user nothing and told the dApp the user had rejected the request.
      const revert = err instanceof TransactionWouldRevertError ? err : null;
      const userError = revert ? revert.message : toUserFacingError(errMsg);
      // JSON-RPC 3 is "execution reverted"; a chain that does not match the
      // wallet's is an unauthorized chain (4100), as in the extension.
      // 4001 means the user rejected, which the dApp acts on differently.
      const answerCode = revert
        ? 3
        : err instanceof TransactionChainMismatchError
          ? UNAUTHORIZED_CODE
          : INTERNAL_ERROR_CODE;
      if (isStillCurrent()) setError(userError);
      const isTxMethod =
        currentApproval.method === "qrl_sendTransaction" ||
        currentApproval.method === "qrl_signTransaction";
      if (
        isStillCurrent() &&
        isTxMethod &&
        dappConnectStore.txProgress !== "idle"
      ) {
        // Keep modal open to show failed state
        setCurrentTxProgress("failed", undefined, userError);
        dappConnectStore.sendRejectionResultById(
          approvalSessionId,
          approvalId,
          userError,
          answerCode,
        );
      } else {
        dappConnectStore.rejectRequestById(
          approvalSessionId,
          approvalId,
          userError,
          answerCode,
        );
      }
    } finally {
      approveInFlightRef.current = false;
      if (isStillCurrent()) setLoading(false);
    }
  }, [currentApproval, pin, dappConnectStore, qrlStore, blockchain, reviewedContent, chainApprovalPending, requiresChainCheck, web3, vaultBlocked, isArmed, t]);

  const handleReject = useCallback(() => {
    if (signingFailure) {
      dappConnectStore.rejectCurrentRequest(
        signingFailure.message,
        signingFailure.code,
      );
    } else {
      dappConnectStore.declineCurrentRequest();
    }
    setPin("");
    setError(null);
  }, [dappConnectStore, signingFailure]);

  const handleDone = useCallback(() => {
    dappConnectStore.dismissCurrentApproval();
    setPin("");
    setError(null);
  }, [dappConnectStore]);


  if (!currentApproval) return null;

  const { method, params, dappInfo } = currentApproval;
  // RequestHandler validates the switch ID at ingress. Only that bounded hex
  // value belongs in the review; all other network parameters are ignored.
  const switchChainId = method === "wallet_switchQrlChain"
    ? firstParamRecord(params)["chainId"]
    : undefined;
  const requestedChainId = typeof switchChainId === "string"
    && switchChainId.length <= 66 && /^0x[0-9a-fA-F]+$/.test(switchChainId)
    ? switchChainId
    : undefined;
  const methodKey = METHOD_LABELS[method];
  const label = methodKey ? t(methodKey) : method;
  const needsPin =
    method !== "qrl_requestAccounts" &&
    method !== "wallet_addQrlChain" &&
    method !== "wallet_switchQrlChain";
  const isTransaction =
    method === "qrl_sendTransaction" || method === "qrl_signTransaction";

  const isTxInProgress = txProgress !== "idle";
  const promptReturnToBrowser = shouldPromptReturnToBrowser({
    isIOSNative: isIOSNativeApp(),
    txProgress,
    handedBackToDApp:
      dappConnectStore.returnHandedBackSessionId === currentApproval.sessionId,
  });
  const isTxTerminal = txProgress === "confirmed" || txProgress === "failed" || txProgress === "unknown";

  // Transaction details for display during progress
  const txParams = isTransaction
    ? firstParamRecord(params)
    : undefined;
  const txDisplayValue = formatQuantaValue(txParams?.["value"]);

  // Quote the fee for the transaction under review, so the approval screen can
  // show what it may cost before the user decides. The same quote is handed to
  // the approve path, which refuses to sign a more expensive one.
  const reviewedTxParams = txParams ?? null;
  // The params object identity changes on every render, so the effect keys on
  // its content instead.
  const feePreviewKey = reviewValueKey([generation, toJS(reviewedTxParams)]);
  const readReviewedTxParams = useEffectEvent(() => reviewedTxParams);
  useEffect(() => {
    const quoteParams = readReviewedTxParams();
    if (quoteParams === null) {
      setFeePreview(null);
      return;
    }
    const cancellation = new AbortController();
    setFeePreview({ status: "loading", requestKey: feePreviewKey });
    void (async () => {
      try {
        const web3 = qrlStore.qrlInstance;
        if (!web3) throw new Error("Wallet not connected");
        const quote = await quoteFees(web3, DAPP_FEE_LEVEL);
        const gasLimit = await resolveDAppGasLimit(web3, quoteParams);
        if (cancellation.signal.aborted) return;
        setFeePreview({
          status: "ready",
          requestKey: feePreviewKey,
          quote,
          gasLimit: BigInt(gasLimit),
          display: formatMaxNetworkFee(gasLimit, quote.maxFeePerGas),
        });
      } catch {
        // A quote the wallet refuses, or a node that will not answer. Approve
        // stays disabled: signing here would mean signing a fee that was never
        // shown. The user can retry the quote.
        if (!cancellation.signal.aborted) {
          setFeePreview({ status: "failed", requestKey: feePreviewKey });
        }
      }
    })();
    return () => {
      cancellation.abort();
    };
  }, [feePreviewKey, qrlStore.qrlInstance, feePreviewAttempt]);

  /**
   * The fee this approval is allowed to sign, or undefined.
   *
   * Only a successful quote for THIS request counts. The signing guard fails
   * closed on undefined, so a stale or failed preview cannot be signed against.
   */
  const approvedFee = useMemo<ApprovedFee | undefined>(
    () => approvedFeeForRequest(feePreview, feePreviewKey),
    [feePreview, feePreviewKey],
  );
  const feeApprovalPending = isFeeApprovalPending({
    isDesktop,
    isTransaction,
    approvedFee,
  });

  // Approve was waiting for a fee or a network check: when it stops waiting,
  // new information has just appeared, so the arming window starts again. It
  // starts again as well when the reviewed content changes in place. Nothing
  // else restarts it (not typing, not a re-render, not a signature in flight).
  // Layout effects, so the window is closed in the same commit that shows the
  // new information: no frame is painted, and no tap is handled, with an
  // enabled button in between.
  const approveBlocking = feeApprovalPending || chainApprovalPending;
  const wasBlockingRef = useRef(approveBlocking);
  useLayoutEffect(() => {
    if (wasBlockingRef.current && !approveBlocking) rearm();
    wasBlockingRef.current = approveBlocking;
  }, [approveBlocking, rearm]);
  const shownContentRef = useRef(reviewedContent);
  useLayoutEffect(() => {
    if (shownContentRef.current !== reviewedContent) rearm();
    shownContentRef.current = reviewedContent;
  }, [reviewedContent, rearm]);
  useEffect(() => {
    approvedFeeRef.current = approvedFee;
  }, [approvedFee]);

  // The error line and the PIN field live in the fixed bottom area; the
  // wrapper renders only when it holds one of them.
  const showPinField = needsPin && !hasNativePin && !isDesktop;
  const showPrompt =
    !signingFailure && !isTxTerminal && !isTxInProgress && (error !== null || showPinField);

  // The one reason Approve is disabled right now, shown under the buttons;
  // null while it is enabled or only waiting out the arming window. A vault
  // block never clears, so it comes first. A failed check comes next because
  // it needs the user's Retry; then the checks that finish by themselves.
  const approveHint: "vault" | "chainFailed" | "feeFailed" | "chainPending" | "feePending" | null =
    vaultBlocked ? "vault"
      : chainCheckFailed ? "chainFailed"
        : feeApprovalPending && feePreview?.status === "failed" ? "feeFailed"
          : chainApprovalPending ? "chainPending"
            : feeApprovalPending ? "feePending"
              : null;

  return (
    <Dialog
      open={approvalModalOpen}
      onOpenChange={(open) => {
        if (open) return;
        // Ignore any close while a signing/broadcast is in flight: the request
        // must resolve first. Answering the dApp with a rejection here would
        // race the desktop's trusted confirm, which can still approve and
        // produce a signature for an already-rejected request.
        if (loading || approveInFlightRef.current) return;
        if (isTxTerminal) {
          handleDone();
          return;
        }
        if (isTxInProgress) return;
        if (Date.now() - approvalShownAtRef.current < 350) return;
        // An explicit close (the X button) IS an answer: reject, so the dApp is
        // never left hanging on a dismissed card.
        handleReject();
      }}
    >
      {/* Outside clicks leave the decision pending. Escape and X reject it. */}
      <DialogContent
        className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-md flex-col gap-0 overflow-y-auto p-0"
        aria-describedby={undefined}
        onInteractOutside={(e) => { e.preventDefault(); }}
        ref={dialogContentRef}
        // The dialog's focus scope would focus its first tabbable element,
        // which in a transaction review is the PIN field. In the phone app the
        // dialog itself takes the focus, so the focus trap and Escape still
        // work and the keyboard has nothing to open for.
        onOpenAutoFocus={(event) => {
          if (!isInNativeApp()) return;
          event.preventDefault();
          dialogContentRef.current?.focus({ preventScroll: true });
        }}
      >
        {/* dApp Identity Header */}
        <div className="shrink-0 bg-gradient-to-r from-primary/10 to-transparent p-4 pr-10">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary/10">
              <Globe className="h-5 w-5 text-secondary" />
            </div>
            <div className="min-w-[4rem] flex-1">
              <DialogTitle className="text-base font-semibold leading-normal text-foreground [overflow-wrap:anywhere]">
                {dappInfo.name}
              </DialogTitle>
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {dappInfo.url}
              </p>
            </div>
            <div className="flex max-w-full items-center gap-1 rounded-full bg-secondary/10 px-2 py-1">
              <Shield className="h-3 w-3 text-secondary" />
              <span className="text-xs text-secondary font-medium">
                {label}
              </span>
            </div>
          </div>
        </div>

        {/* Approval details and transaction progress */}
        <div
          role="region"
          aria-label={t("dapps:requestDetails")}
          className={`review-text min-h-[60px] flex-1 space-y-4 overflow-y-auto overscroll-contain ${
            method === 'qrl_requestAccounts' && qrlStore.activeAccount.accountAddress ? 'px-6 py-0'
              : requestedChainId !== undefined ? 'px-6 py-2' : 'p-6'
          } max-[240px]:p-3`}
        >
          {/* Transaction progress states */}
          {signingFailure ? (
            <p role="alert" className="break-words text-sm text-destructive">
              {formatDAppRequestError(error ?? "", method)}
            </p>
          ) : isTxInProgress ? (
            <div className="space-y-4">
              {/* Progress status row */}
              <div className="flex items-center gap-3 py-2">
                {txProgress === "signing" && (
                  <>
                    <Loader className="h-5 w-5 animate-spin text-primary" />
                    <span className="text-sm font-medium">{t("dapps:signing")}</span>
                  </>
                )}
                {txProgress === "broadcasting" && (
                  <>
                    <Loader className="h-5 w-5 animate-spin text-primary" />
                    <span className="text-sm font-medium">{t("dapps:broadcasting")}</span>
                  </>
                )}
                {txProgress === "confirming" && (
                  <>
                    <Loader className="h-5 w-5 animate-spin text-primary" />
                    <span className="text-sm font-medium">{t("dapps:confirming")}</span>
                  </>
                )}
                {txProgress === "confirmed" && (
                  <>
                    <Check className="h-5 w-5 text-success" />
                    <span className="text-sm font-medium text-success">{t("dapps:confirmed")}</span>
                  </>
                )}
                {txProgress === "failed" && (
                  <>
                    <X className="h-5 w-5 text-destructive" />
                    <span className="text-sm font-medium text-destructive">{t("dapps:failed")}</span>
                  </>
                )}
                {txProgress === "unknown" && (
                  <span className="text-sm font-medium text-muted-foreground">{t("dapps:unknown")}</span>
                )}
              </div>

              {/* Same-device iOS: nothing brings the browser forward there. */}
              {promptReturnToBrowser && (
                <p className="text-sm text-muted-foreground">{t("dapps:returnBrowser")}</p>
              )}

              {/* Tx hash link */}
              {txHash && getExplorerTxUrl(txHash, blockchain) && (
                <a
                  href={getExplorerTxUrl(txHash, blockchain)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 text-sm text-secondary hover:text-secondary/80"
                >{t("transfer:viewExplorer")}{" "}<ExternalLink className="h-4 w-4" />
                </a>
              )}

              {/* Transaction details during progress */}
              {txParams && (
                <div className="rounded border bg-muted p-4 text-sm space-y-2">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{t("dapps:to")}</span>
                    <QrlAddress
                      address={optionalString(txParams["to"]) || ""}
                      mode="full"
                      className="max-w-[75%] justify-end text-right"
                      addressClassName="text-xs"
                    />
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{t("dapps:value")}</span>
                    <span className="font-numeric font-semibold">{txDisplayValue}</span>
                  </div>
                </div>
              )}

              {/* Error message for failed state */}
              {txProgress === "failed" && txError !== null && (
                <p className="text-sm text-destructive break-all">{formatDAppRequestError(txError, method)}</p>
              )}
              {txProgress === "unknown" && txError !== null && (
                <p className="text-sm text-muted-foreground break-all">{txError.trim() ? txError : "Transaction status is unavailable."}</p>
              )}
            </div>
          ) : (
            /* Normal approval content (before tx progress starts) */
            <div className="space-y-4">
              {method === "qrl_requestAccounts" && (
                <div>
                  <p className="text-sm text-muted-foreground">{t("dapps:accountAccess")}</p>
                  {qrlStore.activeAccount.accountAddress && (
                    <div className="flex">
                      <QrlAddress address={qrlStore.activeAccount.accountAddress} mode="full" addressClassName="text-xs leading-4 gap-y-0" />
                    </div>
                  )}
                </div>
              )}

              {requestedChainId !== undefined && (
                <dl className="grid min-h-8 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-2 text-sm">
                  <dt className="text-muted-foreground">{t("dapps:requestedChainId")}</dt>
                  <dd className="break-all font-mono text-xs" dir="ltr">
                    {requestedChainId}
                  </dd>
                </dl>
              )}

              {isTransaction && params?.[0] != null && (
                <DAppTransactionReview
                  params={firstParamRecord(params)}
                  // The v3 networks are the pinned ones a web build can switch
                  // between; the legacy profile lists a single testnet.
                  networkName={IS_V3_PROFILE ? qrlStore.activeNetwork?.name : undefined}
                  maxNetworkFee={
                    feePreview?.status === "ready"
                      ? feePreview.display
                      : undefined
                  }
                />
              )}

              {isTransaction && feePreview?.status === "loading" && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader className="h-4 w-4 animate-spin" />{t("dapps:checkingFee")}</p>
              )}

              {isTransaction && feePreview?.status === "failed" && (
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm text-destructive">{t("dapps:feeUnavailable")}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => { setFeePreviewAttempt((count) => count + 1); }}
                  >{t("dapps:retry")}</Button>
                </div>
              )}

              {signingPreview?.kind === "message" && (
                <DAppMessageReview
                  messageHex={signingPreview.messageHex}
                  digestHex={signingPreview.digestHex}
                />
              )}

              {chainApprovalPending && (
                chainCheckFailed ? (
                  <div className="flex items-center justify-between gap-3">
                    <p id="approval-chain-hint" role="alert" className="text-sm text-destructive">{t("dapps:chainUnavailable")}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => { setChainPreviewAttempt((count) => count + 1); }}
                    >{t("dapps:retry")}</Button>
                  </div>
                ) : (
                  <p id="approval-chain-hint" role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center">
                      <Loader className="h-4 w-4 animate-spin" />
                    </span>{t("dapps:checkingChain")}</p>
                )
              )}

              {signingPreview?.kind === "typed" && (
                <DAppTypedDataReview
                  payload={signingPreview.payload}
                  digestHex={signingPreview.digestHex}
                  connectedChainId={connectedChainId}
                  origin={dappInfo.url}
                  knownTokens={tokenStore.tokenList}
                />
              )}

              {signingPreview?.kind === "invalid" && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm">
                  <p className="mb-1 font-medium text-destructive">{t("dapps:cannotDecode")}</p>
                  <p className="text-xs text-muted-foreground break-all">
                    {formatDAppRequestError(signingPreview.reason, method)}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer buttons */}
        <div className="shrink-0 border-t border-border px-4 py-4">
          {showPrompt && (
            <div className="mb-2 space-y-2">
            {error !== null && <p className="text-sm text-destructive">{formatDAppRequestError(error, method)}</p>}

            {/* PIN entry is web/native only. On desktop the signer session is
                already unlocked and signing does not re-prompt. */}
            {showPinField && (
              <div>
                <label className="mb-1 block text-sm font-medium">{t("dapps:pinToSign")}</label>
                <input
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="one-time-code"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value);
                    setError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (pin && !loading && !feeApprovalPending && !chainApprovalPending && !vaultBlocked) void handleApprove();
                    }
                  }}
                  placeholder={t("dapps:enterPin")}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  ref={focusPinField}
                />
              </div>
            )}
            </div>
          )}
          {approveHint && !signingFailure && !isTxInProgress && (
            <p id="approval-reason" role="status" className="mb-2 text-xs text-muted-foreground">{t(
                approveHint === "vault" ? "dapps:vaultRefundError"
                  : approveHint === "chainFailed" ? "dapps:chainUnavailable"
                  : approveHint === "feeFailed" ? "dapps:feeUnavailable"
                    : approveHint === "chainPending" ? "dapps:waitingChain"
                      : "dapps:waitingFee",
              )}</p>
          )}
          {signingFailure ? (
            <Button onClick={handleReject} className="w-full">{t("common:close")}</Button>
          ) : isTxTerminal ? (
            <Button onClick={handleDone} className="w-full">
              {t(txProgress === "confirmed" ? "transfer:done" : "common:close")}
            </Button>
          ) : isTxInProgress ? (
            <p className="text-center text-xs text-muted-foreground">{t("dapps:processingTransaction")}</p>
          ) : (
            <div className="grid grid-cols-2 gap-4">
              <Button
                variant="outline"
                onClick={handleReject}
                disabled={loading}
              >{t("dapps:reject")}</Button>
              <Button
                type="button"
                onClick={() => {
                  void handleApprove();
                }}
                disabled={loading || !armed || feeApprovalPending || chainApprovalPending || vaultBlocked}
                aria-describedby={[
                  // Each blocking reason is named once: the details already carry
                  // the text of a network check and of a vault block.
                  (approveHint === "feePending" || approveHint === "feeFailed") && "approval-reason",
                  chainApprovalPending && "approval-chain-hint",
                  vaultBlocked && "vault-refund-error",
                ].filter(Boolean).join(" ") || undefined}
                // A transaction cannot be approved before its fee is on
                // screen: approving while the quote is loading or failed is
                // approving a cost the user was never shown.
                title={
                  feeApprovalPending
                    ? t("dapps:waitingFee")
                    : chainApprovalPending ? t("dapps:waitingChain") : undefined
                }
              >
                {t(loading ? "dapps:processing" : "dapps:approve")}
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
});

const DAppApprovalModal = observer(() => {
  const { dappConnectStore } = useStore();
  const approval = dappConnectStore.currentApproval;
  if (!approval || !dappConnectStore.approvalModalOpen) return null;
  const generation = reviewGeneration(approval);
  return <DAppApprovalModalContent key={generation} generation={generation} />;
});

export default DAppApprovalModal;
