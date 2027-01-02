/**
 * MobX store for DApp Connect state.
 * Bridges the DAppConnectService singleton with React UI.
 */

import { makeAutoObservable, runInAction } from "mobx";
import {
  dappConnectService,
  DAppConnectService,
} from "@/services/dappConnect/DAppConnectService";
import { DAPP_REJOIN_GRACE_MS } from "@/services/dappConnect/dappPresence";
import type {
  ListedSession,
  PendingDAppRequest,
} from "@/services/dappConnect/types";
import {
  USER_REJECTED_CODE,
  USER_REJECTED_MESSAGE,
} from "@/services/dappConnect/types";
import type { AccountStateSource } from "@/services/dappConnect/DAppConnectService";
import { isDesktop, desktopSigner } from "@/desktop/bridge";
import { logger } from "@/utils/log";
import { sendDAppPairings } from "@/utils/nativeApp";

export type TxProgressState =
  | "idle"
  | "signing"
  | "broadcasting"
  | "confirming"
  | "confirmed"
  | "unknown"
  | "failed";

/**
 * How a staged connect URI reached the wallet: the desktop OS protocol
 * handler ('deeplink'), the paste field ('paste', desktop + web), or a web
 * fragment link ('link', a dApp's "Open web wallet" handoff).
 */
export type DesktopConnectSource = "deeplink" | "paste" | "link";

class DAppConnectStore {
  /** Every stored pairing, whether its dApp is here or away. */
  activeSessions: ListedSession[] = [];
  /** When `activeSessions` was read: what "here" and "away" are measured against. */
  private sessionsReadAt = 0;
  private lapseTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the phone app's own list was told last. Null until the app listens. */
  private toldNative: string | null = null;
  pendingRequests: PendingDAppRequest[] = [];
  /** The currently displayed approval request (shown in modal) */
  currentApproval: PendingDAppRequest | null = null;
  /** Whether the approval modal is open */
  approvalModalOpen = false;
  /** Connection status messages for banners */
  connectionWarnings: Map<string, string> = new Map();
  /** Transaction progress state for approval modal */
  txProgress: TxProgressState = "idle";
  /**
   * The session whose answer just reached the dApp, with the app asked to hand
   * the user back.
   *
   * Android returns the browser tab by itself; on iOS nothing does, so the
   * approval result says so. Set only when the answer was actually sent, so a
   * user is never told to go back to a dApp that is still waiting.
   */
  returnHandedBackSessionId: string | null = null;
  txHash: string | null = null;
  txError: string | null = null;
  /**
   * Desktop + web: a qrlconnect:// URI awaiting the user's consent (from the
   * OS protocol handler, the paste field, or a web fragment link). The
   * consent modal observes this; NO relay contact happens until the user
   * confirms. Latest request wins.
   */
  desktopConnectUri: string | null = null;
  desktopConnectSource: DesktopConnectSource = "deeplink";
  /** Fresh object for every staged consent, including a repeated URI. */
  desktopConnectReview = {};

  constructor(accountState?: AccountStateSource) {
    makeAutoObservable<DAppConnectStore, "lapseTimer" | "toldNative">(this, {
      lapseTimer: false,
      toldNative: false,
    });
    // Handed in because the root store is still being constructed here, so its
    // singleton cannot be read. Without it the first reconnect does not wait.
    if (accountState) dappConnectService.setAccountStateSource(accountState);

    // Wire up service callbacks
    dappConnectService.setHandlers({
      onSessionsChanged: () => {
        this.refreshSessions();
      },
      onPendingRequest: (request) => {
        runInAction(() => {
          this.pendingRequests.push(request);
          // Auto-show approval modal for the first pending request
          if (!this.currentApproval) {
            this.currentApproval = request;
            this.approvalModalOpen = true;
          }
        });
        // Desktop analogue of the mobile DAPP_SHOW_WEBVIEW contract: a
        // restricted request arriving while the window is hidden/unfocused
        // flashes the taskbar (main is rate-limited; never steals focus).
        if (
          isDesktop &&
          (document.visibilityState === "hidden" || !document.hasFocus())
        ) {
          void desktopSigner.dappRequestAttention().catch(() => undefined);
        }
      },
      onSessionConnected: (sessionId) => {
        runInAction(() => {
          this.connectionWarnings.delete(sessionId);
        });
      },
      onReturnHandedBack: (sessionId) => {
        runInAction(() => {
          this.returnHandedBackSessionId = sessionId;
        });
      },
      onSessionDisconnected: (sessionId) => {
        runInAction(() => {
          this.connectionWarnings.delete(sessionId);
          // Remove any pending requests for this session
          this.pendingRequests = this.pendingRequests.filter(
            (r) => r.sessionId !== sessionId,
          );
          if (this.currentApproval?.sessionId === sessionId) {
            // A tx may be mid-flight for the dropped approval; without this,
            // its progress ('confirming'/'failed') leaks onto the next
            // promoted approval, which starts life in the terminal view.
            this.resetTxProgress();
            this.currentApproval = this.pendingRequests[0] ?? null;
            this.approvalModalOpen = this.currentApproval !== null;
          }
        });
      },
      // Lets the service's stale-session grace keep a channel alive while
      // its approval modal is still waiting on the user.
      hasPendingApprovalsForChannel: (channelId) =>
        this.pendingRequests.some((r) => r.sessionId === channelId),
    });

    // Load existing sessions and always run reconnect maintenance. Even when
    // no v4 session is resumable, the service must acquire its origin-wide
    // lock and physically prune legacy v2 raw-key records.
    this.refreshSessions();
    void dappConnectService.reconnectAll();
  }

  /**
   * Read the stored pairings, and read them again when the next dApp that left
   * stops counting as here: no event marks that moment.
   */
  private refreshSessions(): void {
    this.activeSessions = dappConnectService.getActiveSessions();
    this.sessionsReadAt = Date.now();
    this.tellNative();
    if (this.lapseTimer !== null) clearTimeout(this.lapseTimer);
    this.lapseTimer = null;
    const lapses = this.presentSessions
      .filter((session) => !session.dappPresent)
      .map((s) => s.dappSeenAt + DAPP_REJOIN_GRACE_MS - this.sessionsReadAt);
    if (lapses.length === 0) return;
    this.lapseTimer = setTimeout(
      () => {
        this.refreshSessions();
      },
      // A clock that was set back must not turn into an endless timeout.
      Math.min(...lapses, DAPP_REJOIN_GRACE_MS),
    );
  }

  /**
   * The phone app is unlocked. It takes messages from here on, and its own list
   * of dApps follows this one. It may have missed what it was told before.
   */
  onNativeUnlocked(): void {
    this.toldNative = "";
    this.refreshSessions();
  }

  /**
   * The app hears at once that a dApp left and counts its 90 seconds itself: by
   * then this page may stand still or be closed.
   */
  private tellNative(): void {
    if (this.toldNative === null) return;
    const pairings = this.activeSessions.map((session) => ({
      channelId: session.id,
      awaySince: session.dappPresent ? null : session.dappSeenAt,
    }));
    const told = JSON.stringify(pairings);
    if (told === this.toldNative) return;
    this.toldNative = told;
    sendDAppPairings(pairings);
  }

  /** In the channel, or gone for less than a page reload or a look at the wallet takes. */
  private isHere(session: ListedSession): boolean {
    return (
      session.dappPresent ||
      this.sessionsReadAt - session.dappSeenAt < DAPP_REJOIN_GRACE_MS
    );
  }

  /** Handle a qrlconnect:// URI */
  async handleConnectionURI(
    uri: string,
  ): Promise<{ success: boolean; error?: string }> {
    return dappConnectService.handleConnectionURI(uri);
  }

  /**
   * Stage a qrlconnect:// URI behind the consent modal. Called by the desktop
   * protocol-handler bridge, the paste field (desktop + web), and the web
   * fragment ingress; the consent modal is the single gate before any relay
   * contact.
   */
  requestDesktopConnect(
    uri: string,
    source: DesktopConnectSource = "deeplink",
  ): void {
    if (!DAppConnectService.isConnectionURI(uri)) {
      // Surface the drop: an invalid URI arriving via the OS protocol handler
      // is otherwise indistinguishable from a mis-registered handler.
      logger.warn("[DAppConnect] ignoring non-qrlconnect desktop connect URI");
      return;
    }
    this.desktopConnectUri = uri;
    this.desktopConnectSource = source;
    this.desktopConnectReview = {};
  }

  /** Desktop: dismiss the staged connect request (consent declined/finished). */
  clearDesktopConnect(): void {
    this.desktopConnectUri = null;
  }

  /**
   * User consented in the modal. Runs the normal connect path; the
   * 'deeplink' origin only ever gates the native return-to-dApp redirect,
   * which is a no-op outside the mobile app. Paste and web-link sources map
   * to the honest 'qr' origin: the dApp may be in another tab or on another
   * device.
   */
  async confirmDesktopConnect(): Promise<{ success: boolean; error?: string }> {
    const uri = this.desktopConnectUri;
    const review = this.desktopConnectReview;
    if (!uri) return { success: false, error: "No pending connection" };
    const origin = this.desktopConnectSource === "deeplink" ? "deeplink" : "qr";
    const result = await dappConnectService.handleConnectionURI(uri, origin);
    runInAction(() => {
      // Only clear if a newer URI wasn't staged during the awaited handshake;
      // otherwise the latest-wins staging would silently drop that pending URI
      // and its consent modal would never appear.
      if (result.success && this.desktopConnectReview === review && this.desktopConnectUri === uri)
        this.desktopConnectUri = null;
    });
    return result;
  }

  /** Approve the current request with a result */
  approveCurrentRequest(result: unknown): void {
    if (!this.currentApproval) return;
    this.approveRequestById(
      this.currentApproval.sessionId,
      this.currentApproval.id,
      result,
    );
  }

  /** The user declined the current request (4001). */
  declineCurrentRequest(): void {
    this.rejectCurrentRequest(USER_REJECTED_MESSAGE, USER_REJECTED_CODE);
  }

  /** Answer the current request with an error. 4001 is for a user decline. */
  rejectCurrentRequest(message: string, code: number): void {
    if (!this.currentApproval) return;
    this.rejectRequestById(
      this.currentApproval.sessionId,
      this.currentApproval.id,
      message,
      code,
    );
  }

  /**
   * Answer a SPECIFIC request. Async approval flows resolve after awaits (PIN
   * unlock, desktop trusted confirm, broadcast) during which currentApproval
   * can change (a session disconnect promotes the next pending request), so
   * answering "the current request" at resolution time can route a result to
   * a different dApp request than the one the user approved. Callers that
   * await MUST capture {sessionId, id} before the first await and answer
   * through these.
   */
  approveRequestById(
    sessionId: string,
    id: string | number,
    result: unknown,
  ): void {
    dappConnectService.approveRequest(sessionId, id, result);
    this.removeApproval(sessionId, id);
  }

  /** Reject a SPECIFIC request; see {@link approveRequestById}. */
  rejectRequestById(
    sessionId: string,
    id: string | number,
    message: string,
    code: number,
  ): void {
    dappConnectService.rejectRequest(sessionId, id, message, code);
    this.removeApproval(sessionId, id);
  }

  /**
   * Why a signing or transaction request from this session must be refused on
   * the active network, or null. See DAppConnectService.sessionNetworkError.
   */
  sessionNetworkError(sessionId: string): string | null {
    return dappConnectService.sessionNetworkError(sessionId);
  }

  /** Send approval result to dApp without closing the modal (for progress UI) */
  sendApprovalResultById(
    sessionId: string,
    id: string | number,
    result: unknown,
  ): void {
    dappConnectService.approveRequest(sessionId, id, result);
  }

  /** Send rejection to dApp without closing the modal (for progress UI) */
  sendRejectionResultById(
    sessionId: string,
    id: string | number,
    message: string,
    /** JSON-RPC error code. Use 4001 only for a user decline. */
    code: number,
  ): void {
    dappConnectService.rejectRequest(sessionId, id, message, code);
  }

  /** Dismiss the current approval after tx progress is done (called from "Done"/"Close" button) */
  dismissCurrentApproval(): void {
    if (!this.currentApproval) return;
    this.removeApproval(
      this.currentApproval.sessionId,
      this.currentApproval.id,
    );
  }

  /** Drop one request from the queue; promote the next when it was current. */
  private removeApproval(sessionId: string, id: string | number): void {
    this.pendingRequests = this.pendingRequests.filter(
      (r) => !(r.id === id && r.sessionId === sessionId),
    );

    const wasCurrent =
      this.currentApproval?.id === id &&
      this.currentApproval.sessionId === sessionId;
    if (!wasCurrent) return;

    this.resetTxProgress();
    if (this.pendingRequests.length > 0) {
      this.currentApproval = this.pendingRequests[0] ?? null;
    } else {
      this.currentApproval = null;
      this.approvalModalOpen = false;
    }
  }

  /** Update transaction progress state */
  setTxProgress(state: TxProgressState, txHash?: string, error?: string): void {
    this.txProgress = state;
    if (txHash !== undefined) this.txHash = txHash;
    if (error !== undefined) this.txError = error;
  }

  /** Update progress only while the initiating approval is still displayed. */
  setTxProgressForApproval(
    sessionId: string,
    id: string | number,
    state: TxProgressState,
    txHash?: string,
    error?: string,
  ): boolean {
    if (!this.isCurrentApproval(sessionId, id)) return false;
    this.setTxProgress(state, txHash, error);
    return true;
  }

  /** Reset transaction progress to idle */
  resetTxProgress(): void {
    this.txProgress = "idle";
    this.txHash = null;
    this.txError = null;
    // Belongs to the approval that just ended, along with its progress.
    this.returnHandedBackSessionId = null;
  }

  /** Whether the approval identified before an await is still current. */
  isCurrentApproval(sessionId: string, id: string | number): boolean {
    return (
      this.currentApproval?.sessionId === sessionId &&
      this.currentApproval.id === id
    );
  }

  /** Disconnect a specific dApp session */
  disconnectSession(channelId: string): void {
    void dappConnectService.disconnectSession(channelId);
  }

  /** Every pairing: the stored ones without a connection too, and the ones not stored yet. */
  disconnectAll(): void {
    for (const { id } of this.activeSessions) this.disconnectSession(id);
    void dappConnectService.disconnectAll();
  }

  /** Reconnect all stored sessions */
  async reconnectAll(): Promise<void> {
    await dappConnectService.reconnectAll();
  }

  /** The pairings whose dApp is here. */
  get presentSessions(): ListedSession[] {
    return this.activeSessions.filter((session) => this.isHere(session));
  }

  /** The pairings kept for a dApp that is away, the one seen last first. */
  get rememberedSessions(): ListedSession[] {
    return this.activeSessions
      .filter((session) => !this.isHere(session))
      .sort((a, b) => b.dappSeenAt - a.dappSeenAt);
  }

  /** Number of dApps connected now. */
  get sessionCount(): number {
    return this.presentSessions.length;
  }

  /** Whether there are any pending approvals */
  get hasPendingApprovals(): boolean {
    return this.pendingRequests.length > 0;
  }
}

export default DAppConnectStore;
