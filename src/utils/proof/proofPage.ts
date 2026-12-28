import type { NetworkConfig } from "@/config/deploymentProfile";
import { isEmbeddedRuntime } from "@/utils/embeddedRuntime";
import { isInNativeApp } from "@/utils/nativeApp";

/**
 * The MyQRLProof contract the Proof page uses on a network, or "" where the
 * wallet has no Proof page. The menu, the route and the page all ask here.
 *
 * The phone app has no page yet: its file picker and its approval have to be
 * tried there first.
 */
export function proofContractOn(network: NetworkConfig | undefined): string {
  if (isInNativeApp() || isEmbeddedRuntime()) return "";
  return network?.proofContract ?? "";
}

/** The public website, and the only contract whose seals it shows. */
const SITE = {
  url: "https://myqrlproof.com",
  contract:
    "QBb0AEd05D273Bb217b555d43F7D1884559ADf47db3919e5DFc0Eb39E1ee27Bf892bd104500Fd1DD829cc7464A1C7f3fACF24218343B8F3b7dBFB051bB73C856A",
} as const;

/**
 * Where the website shows a seal with its certificate, to print or to pass on.
 * Null for another contract: the site would say that nobody sealed the file.
 */
export function certificateUrl(
  contract: string,
  fingerprint: string,
): string | null {
  return contract.toLowerCase() === SITE.contract.toLowerCase()
    ? `${SITE.url}/s/${fingerprint}`
    : null;
}
