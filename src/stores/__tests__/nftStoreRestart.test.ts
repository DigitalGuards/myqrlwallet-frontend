/** @jest-environment jsdom */
import { configure } from "mobx";
import NftStore from "../nftStore";
import QrlStore from "../qrlStore";
import TokenStore from "../tokenStore";
import type { NFTInterface } from "@/constants";
import { fetchErc1155Balance, fetchTokenUri } from "@/utils/web3/nft";

// A start of the wallet with a saved NFT list, seen from a gallery that is
// already on screen, and the refreshes that follow it.

jest.mock("@/config", () => ({
  AVAILABLE_NETWORKS: [],
  QRL_PROVIDER: { TEST_NET: { id: "TEST_NET", url: "https://rpc.invalid" } },
  getNFTDiscoveryApiUrl: () => "https://explorer.invalid/nfts",
}));
jest.mock("@/config/runtimeProfile", () => ({
  IS_V3_PROFILE: false,
  profileStorageKey: (key: string) => key,
  assertSupportedAccountSource: () => undefined,
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => false }));
jest.mock("@/utils/storage", () => ({
  StorageUtil: jest.requireActual<typeof import("@/utils/storage/storage")>(
    "@/utils/storage/storage",
  ).default,
}));
jest.mock("@/desktop/bridge", () => ({ isDesktop: false, desktopSigner: {} }));
jest.mock("@/utils/crypto", () => ({ deriveHexSeedAsync: jest.fn() }));
jest.mock("@/utils/nativeWalletMutation", () => ({ walletMutations: {} }));
jest.mock("@/utils/web3", () => ({ getQrlWeb3: jest.fn() }));
jest.mock("@/utils/web3/nft", () => ({
  ...jest.requireActual<typeof import("@/utils/web3/nft")>("@/utils/web3/nft"),
  fetchTokenUri: jest.fn(() => Promise.resolve(null)),
  fetchErc1155Balance: jest.fn(),
}));

const ACCOUNT = `Q${"12".repeat(64)}`;
const CONTRACT = `Q${"56".repeat(64)}`;

const nft = (tokenId: string, balance: string): NFTInterface => ({
  contractAddress: CONTRACT,
  standard: "ERC1155",
  tokenId,
  name: "Collectible",
  balance,
});
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The wallet right after a start, with one NFT saved by an earlier session. */
function makeStore() {
  configure({ enforceActions: "never" });
  jest.spyOn(QrlStore.prototype, "initializeBlockchain").mockResolvedValue(undefined);
  localStorage.setItem(
    `TEST_NET_${ACCOUNT.toLowerCase()}_NFT_LIST`,
    JSON.stringify({ value: [nft("1", "2")], timestamp: Date.now(), version: "v1" }),
  );
  const qrlStore = new QrlStore();
  qrlStore.qrlConnection.blockchain = "TEST_NET";
  qrlStore.activeAccount.accountAddress = ACCOUNT;
  return new NftStore(qrlStore, new TokenStore(qrlStore));
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  jest.mocked(fetchErc1155Balance).mockResolvedValue(7n);
});

it("refreshes the saved NFTs once they have loaded", async () => {
  const store = makeStore();
  await store.refreshNftBalances();
  expect(fetchErc1155Balance).not.toHaveBeenCalled();

  await store.initialize();
  await settled();
  expect(store.nftList).toEqual([
    expect.objectContaining({ tokenId: "1", balance: "7" }),
  ]);
});

it("asks the network again on every later refresh", async () => {
  const store = makeStore();
  await store.initialize();
  await settled();

  jest.mocked(fetchErc1155Balance).mockResolvedValue(9n);
  await store.refreshNftBalances();
  expect(store.nftList).toEqual([expect.objectContaining({ balance: "9" })]);

  // Sent away: it leaves the gallery with the refresh after the transfer.
  jest.mocked(fetchErc1155Balance).mockResolvedValue(0n);
  await store.refreshNftBalances();
  expect(store.nftList).toEqual([]);
});

it("fetches the details of an NFT added after the first round", async () => {
  const store = makeStore();
  await store.initialize();
  await settled();
  expect(fetchTokenUri).toHaveBeenCalledTimes(1);

  await store.addNft(nft("2", "1"));
  await store.refreshNftMetadata();
  expect(fetchTokenUri).toHaveBeenCalledTimes(2);
  expect(fetchTokenUri).toHaveBeenLastCalledWith(
    CONTRACT,
    "2",
    "https://rpc.invalid",
    "ERC1155",
  );
});
