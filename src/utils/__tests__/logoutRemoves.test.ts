/** @jest-environment jsdom */
jest.mock("@/config", () => ({ QRL_PROVIDER: {}, AVAILABLE_NETWORKS: [] }));
jest.mock("@/config/profileNetworks", () => ({
  profileNetworks: () => ["TEST_NET_RC1", "TEST_NET_V3"],
}));

import { logger } from "@/utils/log";
import { logoutRemoves } from "@/utils/logoutRemoves";
import StorageUtil from "@/utils/storage/storage";

const ONE = `Q${"1".repeat(128)}`;
const TWO = `Q${"2".repeat(128)}`;
const RC1 = "TEST_NET_RC1";
const V3 = "TEST_NET_V3";

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  jest.restoreAllMocks();
});

it("finds nothing in an empty browser", async () => {
  expect(await logoutRemoves()).toBe("nothing");
});

it("finds one wallet, also when its seed and its account are both stored", async () => {
  await StorageUtil.setAccountList(RC1, [{ address: ONE, source: "seed" }]);
  expect(await logoutRemoves()).toBe("wallet");
  await StorageUtil.storeEncryptedSeed(RC1, ONE, "ciphertext");
  expect(await logoutRemoves()).toBe("wallet");
});

it("counts the networks together, because a logout clears them all", async () => {
  await StorageUtil.setAccountList(RC1, [{ address: ONE, source: "seed" }]);
  await StorageUtil.setAccountList(V3, [{ address: ONE, source: "seed" }]);
  expect(await logoutRemoves()).toBe("wallet");
  await StorageUtil.setAccountList(V3, [{ address: TWO, source: "seed" }]);
  expect(await logoutRemoves()).toBe("accounts");
});

it.each(["extension", "mobile"] as const)(
  "calls an account from the %s connected",
  async (source) => {
    await StorageUtil.setAccountList(RC1, [{ address: ONE, source }]);
    expect(await logoutRemoves()).toBe("connected");
  },
);

it("warns about the stored keys beside a connected account", async () => {
  await StorageUtil.setAccountList(RC1, [
    { address: ONE, source: "extension" },
    { address: TWO, source: "seed" },
  ]);
  expect(await logoutRemoves()).toBe("wallet");
});

it("sees a stored seed whose account is missing from the list", async () => {
  await StorageUtil.setAccountList(RC1, [{ address: ONE, source: "mobile" }]);
  await StorageUtil.storeEncryptedSeed(RC1, TWO, "ciphertext");
  expect(await logoutRemoves()).toBe("wallet");
});

describe("records a logout deletes although the wallet no longer reads them", () => {
  const store = (key: string, value: unknown) => {
    localStorage.setItem(
      `${V3}_${key}`,
      JSON.stringify({ value, timestamp: Date.now(), version: "v1" }),
    );
  };
  const Q40 = `Q${"12".repeat(20)}`;

  it.each([
    ["the account list from before QIP-55", "ACCOUNT_LIST", [{ address: Q40, source: "seed" }]],
    ["an account in an old format", "QIP55_ACCOUNT_LIST", [{ address: Q40, source: "seed" }]],
    [
      "the keys of an earlier wallet",
      "ENCRYPTED_SEEDS",
      [{ address: ONE, encryptedSeed: "ciphertext", walletEpoch: "a".repeat(32) }],
    ],
  ])("warns about %s", async (_name, key, value) => {
    store(key, value);
    expect(await StorageUtil.getAccountList(V3)).toEqual([]);
    expect(await StorageUtil.getAllEncryptedSeeds(V3)).toEqual([]);
    expect(await logoutRemoves()).toBe("wallet");
    // Also next to an account that only links to another wallet.
    await StorageUtil.setAccountList(RC1, [{ address: TWO, source: "extension" }]);
    expect(await logoutRemoves()).toBe("wallet");
  });

  it("warns about a record that cannot be parsed", async () => {
    localStorage.setItem(`${V3}_ENCRYPTED_SEEDS`, "{");
    expect(await logoutRemoves()).toBe("wallet");
  });

  it("finds nothing in empty lists", async () => {
    store("QIP55_ACCOUNT_LIST", []);
    store("ENCRYPTED_SEEDS", []);
    store("ACCOUNT_LIST", []);
    expect(await logoutRemoves()).toBe("nothing");
  });
});

it("gives the full warning when the storage cannot be read", async () => {
  const report = jest.spyOn(logger, "error").mockImplementation(() => undefined);
  const failure = new Error("Storage unavailable");
  jest.spyOn(StorageUtil, "getAccountList").mockRejectedValueOnce(failure);
  expect(await logoutRemoves()).toBe("wallet");
  expect(report).toHaveBeenCalledWith(
    "Could not read what a logout removes:",
    failure,
  );
});
