/**
 * The files somebody sealed from this browser. The chain knows fingerprints
 * only, so their names live here, for the list on the Proof page.
 *
 * File names are private: logout erases them (`clearSealedFiles`). In the
 * desktop app a wallet stays on the computer, and its list goes when the wallet
 * is removed (`keepSealedFilesOf`).
 */
import { z } from "zod";
import { profileStorageKey } from "@/config/runtimeProfile";
import { isFingerprint } from "./calls";

const prefix = () => profileStorageKey("qrl:sealed-files:v1:");
const MOST = 200;
/** A request that has no seal after a day was refused, or got lost on the way. */
export const LOST_AFTER_MS = 24 * 60 * 60 * 1000;

const fileSchema = z.object({
  fingerprint: z.string().refine(isFingerprint),
  name: z.string(),
  size: z.number().int().nonnegative(),
  /** When the seal was asked for, in milliseconds. */
  asked: z.number().int().positive(),
  /** True once the network has the transaction. */
  sent: z.boolean(),
  /** What the contract says about it, or null as long as it has not said so. */
  seal: z
    .object({
      time: z.number().int().positive(),
      block: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type SealedFile = z.infer<typeof fileSchema>;

/** One list per chain, contract and account: a seal on a wiped test network is gone. */
export interface SealedScope {
  genesisHash: string;
  contract: string;
  account: string;
}

const keyOf = ({ genesisHash, contract, account }: SealedScope): string =>
  prefix() + [genesisHash, contract, account].join(":").toLowerCase();

/** The newest first. An unreadable entry is left out. */
export function readSealedFiles(scope: SealedScope): SealedFile[] {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(keyOf(scope)) ?? "[]",
    );
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((entry: unknown) => {
      const parsed = fileSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

function write(scope: SealedScope, files: readonly SealedFile[]): void {
  try {
    window.localStorage.setItem(
      keyOf(scope),
      JSON.stringify(files.slice(0, MOST)),
    );
  } catch {
    // The list is a convenience. The seal itself is on the chain.
  }
}

/** Puts a file on top of the list, once. */
export function rememberSealedFile(scope: SealedScope, file: SealedFile): void {
  const others = readSealedFiles(scope).filter(
    ({ fingerprint }) => fingerprint !== file.fingerprint,
  );
  write(scope, [file, ...others]);
}

/** Notes what became of a file in the list. Null takes it out. */
export function settleSealedFile(
  scope: SealedScope,
  fingerprint: string,
  change: Partial<Pick<SealedFile, "sent" | "seal">> | null,
): void {
  write(
    scope,
    readSealedFiles(scope).flatMap((file) =>
      file.fingerprint !== fingerprint
        ? [file]
        : change === null
          ? []
          : [{ ...file, ...change }],
    ),
  );
}

function lists(): string[] {
  const { localStorage: storage } = window;
  return Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  ).flatMap((key) => (key?.startsWith(prefix()) ? [key] : []));
}

function erase(which: (key: string) => boolean): void {
  for (const key of lists())
    if (which(key)) window.localStorage.removeItem(key);
}

/** True when this browser keeps the name of a sealed file, of any account. */
export function hasSealedFiles(): boolean {
  try {
    return lists().some((key) => window.localStorage.getItem(key) !== "[]");
  } catch {
    return false;
  }
}

/** Erases the lists of every account and network. */
export function clearSealedFiles(): void {
  erase(() => true);
}

/** Erases the lists of every account but these, on every network. */
export function keepSealedFilesOf(accounts: readonly string[]): void {
  const kept = new Set(accounts.map((account) => account.toLowerCase()));
  erase((key) => !kept.has(key.slice(key.lastIndexOf(":") + 1)));
}
