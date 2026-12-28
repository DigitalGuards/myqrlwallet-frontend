/**
 * What the app-shipped document leaves out: the Proof page.
 *
 * The phone app has no Proof page yet (see `proofContractOn`). Switched off, the
 * page would still travel in the app with its texts in five languages, where
 * nobody can open it. So the embedded build puts a way to Home in its place, which
 * drops everything that only the page imports, and takes its texts out of the
 * language catalogs.
 *
 * Build-time only, like embeddedBuild.ts: `config/vite.config.embedded.ts`
 * imports this module and no application module does. The hosted and the desktop
 * build never see it.
 */
import { isRecord } from "../utils/guards";

const PAGE = "/src/components/Core/Body/Proof/Proof.tsx";
/** Its address goes to Home, like every address the wallet does not know. */
const WAY_HOME = `import { createElement } from "react";
import { Navigate } from "react-router";
export default function Proof() {
  return createElement(Navigate, { to: "/", replace: true });
}
`;
const CATALOG = /\/src\/locales\/[\w-]+\/(common|proof)\.json$/;

/** The texts of the page that stand in the catalog of the menus. */
const COMMON_KEYS = ["proof", "proofHint", "logoutRemovesSealedFiles"] as const;

/** The module as the document gets it, or null for one that stays as it is. */
export function withoutProofPage(id: string, code: string): string | null {
  if (id.endsWith(PAGE)) return WAY_HOME;
  const catalog = CATALOG.exec(id)?.[1];
  if (!catalog) return null;
  if (catalog === "proof") return "{}";
  const texts: unknown = JSON.parse(code);
  if (!isRecord(texts)) throw new Error(`${id} is not a language catalog`);
  for (const key of COMMON_KEYS) {
    // A renamed text would otherwise stay in the document unnoticed.
    if (!(key in texts)) throw new Error(`${id} has no text ${key}`);
  }
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(texts).filter(([key]) => !COMMON_KEYS.some((omitted) => omitted === key)),
    ),
  );
}

/** A sentence this long stands in no other catalog by chance. */
const SENTENCE = 40;

/**
 * What a finished document still carries of the page: its name, or a sentence of
 * one of its catalogs. Empty for a document without it.
 */
export function proofPageLeftovers(html: string, catalogs: readonly string[]): string[] {
  const texts = catalogs.flatMap((catalog) => {
    const entries: unknown = JSON.parse(catalog);
    return isRecord(entries) ? Object.values(entries) : [];
  });
  const sentences = texts.filter(
    (text): text is string => typeof text === "string" && text.length >= SENTENCE,
  );
  return ["MyQRLProof", "myqrlproof.com", ...sentences].filter((mark) => html.includes(mark));
}
