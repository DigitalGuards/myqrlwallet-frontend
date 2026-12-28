import { BookUser, Coins, Plug } from "lucide-react";
import { backParent, type BackContext } from "@/router/pageBack";
import { ROUTES, type RoutePath } from "@/router/routes";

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
    icon: Coins,
    labelKey: "common:createToken",
    hintKey: "common:createTokenHint",
    path: ROUTES.CREATE_TOKEN,
  },
] as const;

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
