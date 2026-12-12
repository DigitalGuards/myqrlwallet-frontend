import { applyLanguage, i18n } from "../index";
import { englishNetworkName, networkName } from "../networkName";
import { transferMessage } from "../transferMessage";

// The configured identity of the v3 test network. Profiles, stored sessions and
// service messages keep it; people read the catalogue name.
const V3 = "QRL Testnet v3 (Private)";

afterEach(() => applyLanguage("en"));

it.each([
  ["en", "Testnet v3"],
  ["de", "Testnetz v3"],
  ["es", "Red de prueba v3"],
  ["ru", "Тестовая сеть v3"],
  ["zh-CN", "测试网 v3"],
] as const)("%s shows the v3 test network as %s", async (language, shown) => {
  await applyLanguage(language);
  expect(networkName(V3, i18n.getFixedT(language, "common"))).toBe(shown);

  const t = i18n.getFixedT(language, [
    "transfer",
    "common",
    "settings",
  ] as const);
  for (const message of [
    `Resolving alice.qrl on ${V3}.`,
    `QRNS is not configured for ${V3}.`,
    `QRNS is unavailable because its registry is not deployed on ${V3}.`,
  ]) {
    const text = transferMessage(message, t);
    expect(text).toContain(shown);
    expect(text).not.toContain(V3);
  }
});

it("names the v3 test network in English text by its display name", () => {
  expect(englishNetworkName(V3)).toBe("Testnet v3");
  expect(englishNetworkName("QRL 2.0 Mainnet")).toBe("QRL 2.0 Mainnet");
  expect(
    transferMessage(
      `Resolving alice.qrl on ${V3}.`,
      i18n.getFixedT("en", ["transfer", "common", "settings"] as const),
    ),
  ).toBe("Resolving alice.qrl on Testnet v3.");
});

// The identity a build pinned to the QRL v2.0 RC1 Testnet carries.
const RC1 = "QRL v2.0 RC1 Testnet";

it.each([
  ["en", "RC1 Testnet"],
  ["de", "RC1-Testnetz"],
  ["es", "Red de prueba RC1"],
  ["ru", "Тестовая сеть RC1"],
  ["zh-CN", "RC1 测试网"],
] as const)("%s shows the RC1 test network as %s", async (language, shown) => {
  await applyLanguage(language);
  expect(networkName(RC1, i18n.getFixedT(language, "common"))).toBe(shown);
  const t = i18n.getFixedT(language, [
    "transfer",
    "common",
    "settings",
  ] as const);
  const text = transferMessage(`Resolving alice.qrl on ${RC1}.`, t);
  expect(text).toContain(shown);
  expect(text).not.toContain(RC1);
});

it("names the RC1 test network in English text by its display name", () => {
  expect(englishNetworkName(RC1)).toBe("RC1 Testnet");
});

it("keeps names it does not know", () => {
  expect(englishNetworkName("chain 0x99")).toBe("chain 0x99");
  expect(networkName("Example network", i18n.getFixedT("en", "common"))).toBe(
    "Example network",
  );
  expect(
    transferMessage(
      "Resolving alice.qrl on Example network.",
      i18n.getFixedT("en", ["transfer", "common", "settings"] as const),
    ),
  ).toBe("Resolving alice.qrl on Example network.");
});
