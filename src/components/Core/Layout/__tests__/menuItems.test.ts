import { ROUTES, type RoutePath } from "@/router/routes";
import type { NetworkConfig } from "@/config/deploymentProfile";
import { litEntry, toolsOn } from "../menuItems";

jest.mock("@/desktop/bridge", () => ({ isDesktop: false }));
let mockInApp = false;
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => mockInApp }));

const PHONE: readonly RoutePath[] = [
  ROUTES.HOME,
  ROUTES.ACCOUNT_LIST,
  ROUTES.TOOLS,
  ROUTES.SETTINGS,
];
const SIDE_MENU: readonly RoutePath[] = [
  ROUTES.HOME,
  ROUTES.ACCOUNT_LIST,
  ROUTES.TRANSFER,
  ROUTES.ADDRESS_BOOK,
  ROUTES.DAPP_SESSIONS,
  ROUTES.PROOF,
  ROUTES.CREATE_TOKEN,
  ROUTES.SETTINGS,
];

it.each<[string, RoutePath | null, RoutePath | null]>([
  // The page, what the phone's bar lights, what the side menu lights.
  ["/", ROUTES.HOME, ROUTES.HOME],
  ["/transfer", ROUTES.HOME, ROUTES.TRANSFER],
  ["/qr-view", ROUTES.HOME, ROUTES.HOME],
  ["/tx-history", ROUTES.HOME, ROUTES.HOME],
  ["/nft/Qab/7", ROUTES.HOME, ROUTES.HOME],
  ["/account-list", ROUTES.ACCOUNT_LIST, ROUTES.ACCOUNT_LIST],
  ["/add-account", ROUTES.ACCOUNT_LIST, ROUTES.ACCOUNT_LIST],
  ["/tools", ROUTES.TOOLS, null],
  ["/address-book", ROUTES.TOOLS, ROUTES.ADDRESS_BOOK],
  ["/dapp-sessions", ROUTES.TOOLS, ROUTES.DAPP_SESSIONS],
  ["/proof", ROUTES.TOOLS, ROUTES.PROOF],
  ["/create-token", ROUTES.TOOLS, ROUTES.CREATE_TOKEN],
  ["/token-status", ROUTES.HOME, ROUTES.HOME],
  ["/settings", ROUTES.SETTINGS, ROUTES.SETTINGS],
  // Reached from every footer.
  ["/terms", null, null],
  ["/legal", null, null],
  ["/disclaimer", null, null],
  ["/nowhere", null, null],
])("lights the entry %s belongs to", (pathname, phone, sideMenu) => {
  expect(litEntry(pathname, PHONE)).toBe(phone);
  expect(litEntry(pathname, SIDE_MENU)).toBe(sideMenu);
});

it("lights Accounts for a further account and Home for the first one", () => {
  for (const pathname of ["/create-account", "/import-account"])
    for (const shown of [PHONE, SIDE_MENU]) {
      expect(litEntry(pathname, shown, { hasWallet: true })).toBe(
        ROUTES.ACCOUNT_LIST,
      );
      expect(litEntry(pathname, shown, { hasWallet: false })).toBe(ROUTES.HOME);
    }
});

it("offers Proof only where the network has the contract, and not in the phone app", () => {
  const network: NetworkConfig = {
    id: "TEST_NET_V3",
    name: "Testnet",
    url: "https://rpc.example",
    explorer: "",
    qrns: { expectedChainId: "", registry: "" },
    proofContract: `Q${"b".repeat(128)}`,
  };
  const offered = (on: NetworkConfig | undefined) =>
    toolsOn(on).map(({ path }) => path);
  const others = [
    ROUTES.ADDRESS_BOOK,
    ROUTES.DAPP_SESSIONS,
    ROUTES.CREATE_TOKEN,
  ];
  expect(offered(network)).toEqual([
    ROUTES.ADDRESS_BOOK,
    ROUTES.DAPP_SESSIONS,
    ROUTES.PROOF,
    ROUTES.CREATE_TOKEN,
  ]);
  expect(offered({ ...network, proofContract: "" })).toEqual(others);
  expect(offered(undefined)).toEqual(others);
  mockInApp = true;
  expect(offered(network)).toEqual(others);
  mockInApp = false;
});
