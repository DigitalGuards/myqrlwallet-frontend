import { BookUser, Coins, Plug, Stamp } from "lucide-react";
import type { NetworkConfig } from "@/config/deploymentProfile";
import { backParent, type BackContext } from "@/router/pageBack";
import { ROUTES, type RoutePath } from "@/router/routes";
import { proofContractOn } from "@/utils/proof/proofPage";

/**
 * Pages used now and then. The Tools page lists them on a phone, the side
 * menu under its own heading.
 */
export const TOOLS = [
  {
    icon: BookUser,
    labelKey: "common:contacts",
    hintKey: "common:contactsHint",
    path: ROUTES.ADDRESS_BOOK,
  },
  {
    icon: Plug,
    labelKey: "common:dapps",
    hintKey: "common:dappsHint",
    path: ROUTES.DAPP_SESSIONS,
  },
  {
    icon: Stamp,
    labelKey: "common:proof",
    hintKey: "common:proofHint",
    path: ROUTES.PROOF,
  },
  {
    icon: Coins,
    labelKey: "common:createToken",
    hintKey: "common:createTokenHint",
    path: ROUTES.CREATE_TOKEN,
  },
] as const;

/** The tools a menu offers: Proof needs its contract on the network. */
export function toolsOn(
  network: NetworkConfig | undefined,
): readonly (typeof TOOLS)[number][] {
  const hasProof = proofContractOn(network) !== "";
  return TOOLS.filter(({ path }) => path !== ROUTES.PROOF || hasProof);
}

/** Reached from the footer of every page, so no menu entry owns them. */
const FOOTER_PAGES: ReadonlySet<RoutePath> = new Set<RoutePath>([
  ROUTES.TERMS,
  ROUTES.PRIVACY,
  ROUTES.LEGAL,
  ROUTES.DISCLAIMER,
  ROUTES.SECURITY,
]);

function routeOf(pathname: string): RoutePath | undefined {
  return Object.values(ROUTES).find((route) => {
    const [start = route] = route.split("/:");
    return pathname === start || pathname.startsWith(`${start}/`);
  });
}

/**
 * The entry a menu lights on this page: the page's own, or the nearest
 * parent the menu shows. A phone lights Home while sending, the side menu
 * lights Send.
 */
export function litEntry(
  pathname: string,
  shown: readonly RoutePath[],
  context: BackContext = {},
): RoutePath | null {
  let route = routeOf(pathname) ?? null;
  while (route !== null && !FOOTER_PAGES.has(route)) {
    if (shown.includes(route)) return route;
    route = backParent(route, context);
  }
  return null;
}
