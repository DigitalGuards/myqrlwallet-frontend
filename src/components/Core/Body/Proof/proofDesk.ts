/**
 * What lies on the desk of the Proof page: the file somebody chose, what the
 * chain says about it, and the seal that is on its way. The page only draws it.
 *
 * The contract decides what is sealed. A transaction that went through is no
 * proof here, and an answer that did not come is never "not sealed".
 */
import { comparer, makeAutoObservable, observable, reaction } from "mobx";
import { isDesktop } from "@/desktop/bridge";
import type { AssetMessage } from "@/i18n/assetMessage";
import {
  quoteSeal,
  SEAL_WALLET_CHANGED,
  SealPinError,
  sendSeal,
  unlockForSeal,
  type SealFee,
} from "@/stores/proofSeal";
import type QrlStore from "@/stores/qrlStore";
import { getErrorMessage } from "@/utils/errors";
import { saveChosenFile } from "@/utils/nativeApp";
import type { Seal } from "@/utils/proof/calls";
import {
  lookUp,
  proofNetwork,
  sealBy,
  type Answer,
  type ProofNetwork,
} from "@/utils/proof/lookup";
import { proofContractOn } from "@/utils/proof/proofPage";
import { readFile } from "@/utils/proof/readFile";
import {
  LOST_AFTER_MS,
  readSealedFiles,
  rememberSealedFile,
  settleSealedFile,
  type SealedFile,
  type SealedScope,
} from "@/utils/proof/sealedFiles";
import { captureSigningContext } from "@/utils/signing/signingContext";

export interface DeskFile {
  name: string;
  size: number;
  /** Null for a file from the list: the wallet knows its name, and no longer has it. */
  blob: File | null;
}

export type Desk =
  | { step: "empty"; problem: "several" | "empty" | "unreadable" | null }
  | { step: "reading"; file: DeskFile; part: number }
  | {
      step: "known";
      file: DeskFile;
      fingerprint: string;
      /** Null while the network is being asked. */
      answer: Answer | null;
    };

/** What the page shows. The second line belongs to a seal of this account. */
export type Stage =
  | ("empty" | "reading" | "asking" | "unknown" | "none" | "sealed")
  | ("preparing" | "approve" | "way" | "late" | "unread" | "stopped");

interface Running {
  scope: SealedScope;
  network: ProofNetwork;
  fingerprint: string;
}

/** How often the chain is asked about a seal that is on its way. */
const POLL_MS = 20_000;
/** As long as the wallet waits for a receipt. Afterwards the file can be sealed anew. */
const LATE_AFTER_MS = 5 * 60_000;
/** After the receipt the seal is there, but the next node may lag a little. */
const READ_TRIES = 6;
const READ_PAUSE_MS = 2500;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const newestFirst = (a: SealedFile, b: SealedFile) => sealedAt(b) - sealedAt(a);
const sealedAt = ({ seal, asked }: SealedFile) =>
  seal === null ? asked : seal.time * 1000;

export class ProofDesk {
  desk: Desk = { step: "empty", problem: null };
  /** The sealing form is open: always for a file without a seal, on request for others. */
  offers = false;
  /** What a seal costs, where the page shows it (`showsFee`). */
  fee: SealFee | null = null;
  feeError: string | null = null;
  pinError: AssetMessage | null = null;
  /** "signer": `qrlStore.transactionStatus` tells how far the seal is. */
  sealing: "checking" | "signer" | "unread" | null = null;
  /** True while the page looks for a seal that has to be there. */
  looking = false;
  /** True once a seal of this visit is on the chain. */
  fresh = false;
  /** The phone app writes the sealed bytes into Downloads. Null: not asked for. */
  copy: "saving" | "saved" | "failed" | null = null;
  /** The seals of this account that this browser knows a name for. */
  files: readonly SealedFile[] = [];
  /** The time as of the last `reload`, so that a wait on the page can end. */
  private clock = Date.now();

  /** Counts what was put on the desk, so an answer for an earlier file is dropped. */
  private turn = 0;
  private asks = 0;
  private quotes = 0;
  private settling = false;
  private reading: AbortController | null = null;
  private running: Running | null = null;

  constructor(private readonly store: QrlStore) {
    makeAutoObservable<
      ProofDesk,
      | "store"
      | "turn"
      | "asks"
      | "quotes"
      | "settling"
      | "reading"
      | "running"
    >(
      this,
      {
        desk: observable.ref,
        fee: observable.ref,
        pinError: observable.ref,
        files: observable.ref,
        store: false,
        turn: false,
        asks: false,
        quotes: false,
        settling: false,
        reading: false,
        running: false,
      },
    );
  }

  get network(): ProofNetwork | null {
    const active = this.store.activeNetwork;
    return proofNetwork(active, proofContractOn(active));
  }

  get account(): string {
    return this.store.activeAccount.accountAddress;
  }

  /** Who signs for the account. The desktop app has a signer of its own. */
  get signer() {
    return isDesktop ? "desktop" : this.store.activeAccountSource;
  }

  /** An extension or a phone shows the fee by itself. */
  get showsFee(): boolean {
    return this.signer === "seed" || this.signer === "desktop";
  }

  get scope(): SealedScope | null {
    const { network, account } = this;
    if (!network || account === "") return null;
    return {
      genesisHash: network.genesisHash,
      contract: network.contract,
      account,
    };
  }

  get stage(): Stage {
    const { desk, sealing } = this;
    if (desk.step !== "known") return desk.step;
    if (sealing === "unread") return "unread";
    if (sealing === "signer")
      switch (this.store.transactionStatus.state) {
        case "awaiting-approval":
          return "approve";
        case "pending":
        case "confirmed":
          return "way";
        case "timeout":
          return "late";
        case "rejected":
        case "failed":
          return "stopped";
        default:
          return "preparing";
      }
    const kind = desk.answer?.kind ?? "asking";
    if (kind !== "none" || this.sentAt === null) return kind;
    return this.waits ? "way" : "late";
  }

  /**
   * True while a seal that this account sent for the file may still come. The
   * contract would refuse another one, and take the fee.
   */
  get waits(): boolean {
    const { sentAt } = this;
    return sentAt !== null && this.clock - sentAt < LATE_AFTER_MS;
  }

  /** When this account sent a seal for the file that the chain does not show yet. */
  private get sentAt(): number | null {
    const { desk } = this;
    if (desk.step !== "known") return null;
    const sent = this.files.find(
      ({ fingerprint, seal }) =>
        seal === null && fingerprint === desk.fingerprint,
    );
    return sent?.asked ?? null;
  }

  /** True while leaving would break off a seal that is being prepared or approved. */
  get busy(): boolean {
    return (
      this.sealing === "checking" ||
      this.stage === "preparing" ||
      this.stage === "approve"
    );
  }

  /** Follows the wallet as long as the page is open. Returns what ends that. */
  start(): () => void {
    const ends = [
      reaction(
        () => [this.network, this.account, this.signer, !this.store.qrlInstance],
        () => {
          this.walletChanged();
        },
        { equals: comparer.structural },
      ),
      reaction(
        () => this.sealing === "signer" && this.store.transactionStatus.state,
        () => {
          this.follow();
        },
      ),
    ];
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (this.files.some(({ seal }) => seal === null)) void this.settle();
      if (this.fee?.short) void this.quote(true);
    }, POLL_MS);
    // Somebody comes back, perhaps from approving a seal in another window or
    // from the faucet.
    const onReturn = () => {
      if (document.hidden) return;
      void this.settle();
      if (this.fee?.short) void this.quote(true);
    };
    const onStorage = () => {
      this.reload();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    window.addEventListener("storage", onStorage);
    this.reload();
    void this.settle();
    return () => {
      for (const end of ends) end();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("storage", onStorage);
      this.close();
    };
  }

  /** Takes what was dropped or chosen. */
  async take(chosen: readonly File[]): Promise<void> {
    const [blob, ...others] = chosen;
    if (!blob || this.busy) return;
    if (others.length > 0 || blob.size === 0) {
      this.put({
        step: "empty",
        problem: others.length > 0 ? "several" : "empty",
      });
      return;
    }
    const file: DeskFile = { name: blob.name, size: blob.size, blob };
    const turn = this.put({ step: "reading", file, part: 0 });
    const control = new AbortController();
    this.reading = control;
    try {
      const fingerprint = await readFile(
        blob,
        (part) => {
          this.progress(turn, file, part);
        },
        control.signal,
      );
      if (this.turn !== turn) return;
      this.put({ step: "known", file, fingerprint, answer: null });
    } catch {
      if (this.turn === turn) this.put({ step: "empty", problem: "unreadable" });
      return;
    }
    await this.check();
  }

  /** Shows a seal from the list again. */
  open({ name, size, fingerprint }: SealedFile): void {
    this.put({
      step: "known",
      file: { name, size, blob: null },
      fingerprint,
      answer: null,
    });
    void this.check();
  }

  /** Clears the desk. A seal that is on its way goes on, and the list shows it. */
  close(): void {
    this.put({ step: "empty", problem: null });
    this.reload();
  }

  /** The phone app saves the file, if it still has the fingerprint of this page. */
  async save(): Promise<void> {
    const { desk, turn, copy } = this;
    if (desk.step !== "known" || copy === "saving") return;
    this.copy = "saving";
    const saved = await saveChosenFile(desk.fingerprint);
    if (this.turn === turn) this.copy = saved ? "saved" : "failed";
  }

  /** Asks the chain about the file. `quietly` keeps the last answer up meanwhile. */
  async check(quietly = false): Promise<void> {
    const { desk, network, account } = this;
    if (desk.step !== "known") return;
    this.asks += 1;
    const { asks } = this;
    if (!quietly) this.learn(null);
    const answer: Answer = network
      ? await lookUp(network, desk.fingerprint, account || null)
      : { kind: "unknown", why: "No network" };
    if (this.asks !== asks) return;
    if (!quietly || answer.kind !== "unknown") this.learn(answer);
    if (this.offers) void this.quote();
  }

  /** Opens the form for a file that others have sealed. */
  offer(): void {
    this.offers = true;
    void this.quote();
  }

  /** Asks what the seal costs. `quietly` keeps the last price up meanwhile. */
  async quote(quietly = false): Promise<void> {
    const { desk, network } = this;
    this.quotes += 1;
    const { quotes } = this;
    if (!quietly) this.priced(null, null);
    if (desk.step !== "known" || !network || !this.account) return;
    if (!this.showsFee) return;
    const call = {
      contract: network.contract,
      fingerprint: desk.fingerprint,
    };
    await quoteSeal(this.store, call).then(
      (fee) => {
        if (this.quotes === quotes) this.priced(fee, null);
      },
      (error: unknown) => {
        if (this.quotes === quotes) this.priced(null, getErrorMessage(error));
      },
    );
  }

  /** Seals the file with the active account. `pin` opens a seed of this wallet. */
  async seal(pin: string): Promise<void> {
    const { desk, network, scope, signer, fee, turn } = this;
    if (desk.step !== "known" || !network || !scope) return;
    if (this.sealing || this.waits) return;
    if (this.showsFee && fee === null) return;
    const { fingerprint, file } = desk;
    this.sealing = "checking";
    this.pinError = null;
    try {
      const context = captureSigningContext(this.store, {
        message: SEAL_WALLET_CHANGED,
        account: scope.account,
      });
      const mnemonic =
        signer === "seed"
          ? await unlockForSeal(this.store, scope.account, pin, context)
          : null;
      if (this.turn !== turn) return;
      // The contract refuses a second seal, so nobody should pay for one.
      const before = await lookUp(network, fingerprint, scope.account);
      if (this.turn !== turn) return;
      if (before.kind === "unknown" || (before.kind === "sealed" && before.mine)) {
        this.sealing = null;
        this.learn(before);
        return;
      }
      context.assertUnchanged();
      rememberSealedFile(scope, {
        fingerprint,
        name: file.name,
        size: file.size,
        asked: Date.now(),
        sent: false,
        seal: null,
      });
      this.running = { scope, network, fingerprint };
      // The result of an earlier send may still be there, and it says nothing
      // about this seal.
      this.store.resetTransactionStatus();
      this.sealing = "signer";
      await sendSeal(
        this.store,
        { contract: network.contract, fingerprint },
        mnemonic === null || fee === null
          ? null
          : { mnemonic, approvedFee: fee.approved },
      );
    } catch (error) {
      if (this.turn === turn) this.refuse(error);
    }
  }

  /** Back to the file, after a refusal or to stop waiting for an approval. */
  back(): void {
    this.store.resetTransactionStatus();
    this.sealing = null;
    this.running = null;
    void this.check(true);
  }

  /** Gives up on a seal that did not come through, so the file can be sealed anew. */
  again(): void {
    const { desk, scope } = this;
    if (desk.step !== "known") return;
    if (scope) settleSealedFile(scope, desk.fingerprint, null);
    this.reload();
    this.back();
  }

  /** Reads the seal of this visit from the contract, which has the last word. */
  async confirm(): Promise<void> {
    const { running } = this;
    if (!running || this.looking) return;
    this.looking = true;
    const { network, fingerprint, scope } = running;
    try {
      for (let tries = 0; tries < READ_TRIES; tries += 1) {
        if (tries > 0) await pause(READ_PAUSE_MS);
        if (this.running !== running) return;
        const answer = await lookUp(network, fingerprint, scope.account);
        if (this.running !== running) return;
        if (answer.kind === "sealed" && answer.mine) {
          this.done(answer, answer.mine);
          return;
        }
      }
      if (this.store.transactionStatus.state === "confirmed")
        this.sealing = "unread";
    } finally {
      this.looking = false;
    }
  }

  /** Asks the chain about every file whose seal it has not shown yet. */
  async settle(): Promise<void> {
    const { scope, network } = this;
    if (!scope || !network || this.settling) return;
    this.settling = true;
    try {
      for (const { fingerprint, asked, seal } of readSealedFiles(scope)) {
        if (seal !== null) continue;
        const found = await sealBy(network, fingerprint, scope.account);
        if (!found) {
          if (Date.now() - asked > LOST_AFTER_MS)
            settleSealedFile(scope, fingerprint, null);
          continue;
        }
        settleSealedFile(scope, fingerprint, { sent: true, seal: found });
        const { desk, running } = this;
        if (running?.fingerprint === fingerprint) void this.confirm();
        else if (desk.step === "known" && desk.fingerprint === fingerprint)
          void this.check(true);
      }
    } catch {
      // No answer from the network. The next round asks again.
    } finally {
      this.settling = false;
      this.reload();
    }
  }

  private reload(): void {
    const { scope } = this;
    this.clock = Date.now();
    this.files = scope
      ? readSealedFiles(scope)
          .filter(({ sent, seal }) => sent || seal !== null)
          .sort(newestFirst)
      : [];
  }

  /** Everything on the page is about one file, so a new one starts from nothing. */
  private put(desk: Desk): number {
    this.reading?.abort();
    this.reading = null;
    if (this.sealing !== null) this.store.resetTransactionStatus();
    this.turn += 1;
    this.asks += 1;
    this.quotes += 1;
    this.desk = desk;
    this.offers = false;
    this.fee = null;
    this.feeError = null;
    this.pinError = null;
    this.sealing = null;
    this.running = null;
    this.fresh = false;
    this.copy = null;
    return this.turn;
  }

  private progress(turn: number, file: DeskFile, part: number): void {
    if (this.turn === turn) this.desk = { step: "reading", file, part };
  }

  private priced(fee: SealFee | null, error: string | null): void {
    this.fee = fee;
    this.feeError = error;
  }

  private learn(answer: Answer | null): void {
    const { desk, scope } = this;
    if (desk.step !== "known") return;
    this.desk = { ...desk, answer };
    if (answer?.kind === "none") this.offers = true;
    if (answer?.kind !== "sealed" || !answer.mine) return;
    this.offers = false;
    // Sealed on another device or on the website: here is a name for the list.
    if (scope && desk.file.blob !== null) this.keep(scope, answer.mine);
  }

  private keep(scope: SealedScope, { time, block }: Seal): void {
    const { desk } = this;
    if (desk.step !== "known") return;
    const { fingerprint, file } = desk;
    const seal = { time, block };
    if (readSealedFiles(scope).some((kept) => kept.fingerprint === fingerprint))
      settleSealedFile(scope, fingerprint, { sent: true, seal });
    else
      rememberSealedFile(scope, {
        fingerprint,
        name: file.name,
        size: file.size,
        asked: time * 1000,
        sent: true,
        seal,
      });
    this.reload();
  }

  private done(answer: Answer, { time, block }: Seal): void {
    const { running } = this;
    if (running)
      settleSealedFile(running.scope, running.fingerprint, {
        sent: true,
        seal: { time, block },
      });
    this.store.resetTransactionStatus();
    this.sealing = null;
    this.running = null;
    this.fresh = true;
    this.asks += 1;
    this.learn(answer);
    this.reload();
  }

  /** Nothing was signed. The reason shows beside the PIN. */
  private refuse(error: unknown): void {
    this.sealing = null;
    if (error instanceof SealPinError) {
      this.pinError = error.shown;
      return;
    }
    this.pinError = {
      key:
        getErrorMessage(error) === SEAL_WALLET_CHANGED
          ? "transfer:walletChanged"
          : "transfer:unlockFailed",
    };
    void this.check(true);
  }

  /** The seal moved on at the signer or on the network. */
  private follow(): void {
    const { running } = this;
    if (!running) return;
    const { state, receipt } = this.store.transactionStatus;
    const { scope, fingerprint } = running;
    if (state === "confirmed") void this.confirm();
    else if (state === "pending")
      settleSealedFile(scope, fingerprint, { sent: true });
    // The network took the transaction and the contract refused it.
    else if (state === "failed" && receipt !== null)
      settleSealedFile(scope, fingerprint, null);
    this.reload();
  }

  private walletChanged(): void {
    this.pinError = null;
    this.reload();
    void this.settle();
    if (this.sealing === null) void this.check();
  }
}
