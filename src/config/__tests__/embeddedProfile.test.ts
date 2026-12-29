import { describe, expect, it } from "@jest/globals";
import {
  EMBEDDED_CHAIN_ID,
  EMBEDDED_CHAIN_ID_DECIMAL,
  EMBEDDED_GENESIS_HASH,
  EMBEDDED_NETWORK_ID,
  EMBEDDED_PROFILE_ENV,
  assertEmbeddedProfile,
} from "@/config/embeddedProfile";
import { findForbiddenEnvKeys } from "@/config/envGuard";
import { v3Deployment } from "@/config/deploymentProfile";

const shippable = {
  isV3Profile: true,
  networkId: EMBEDDED_NETWORK_ID,
  chainId: EMBEDDED_CHAIN_ID,
  genesisHash: EMBEDDED_GENESIS_HASH,
  rpcUrl: EMBEDDED_PROFILE_ENV["VITE_V3_RPC_URL"] ?? "",
  serverUrl: EMBEDDED_PROFILE_ENV["VITE_V3_SERVER_URL"] ?? "",
  explorerUrl: EMBEDDED_PROFILE_ENV["VITE_V3_EXPLORER_URL"] ?? "",
};

const unset = {
  isV3Profile: false,
  networkId: "",
  chainId: "",
  genesisHash: "",
  rpcUrl: "",
  serverUrl: "",
  explorerUrl: "",
};

describe("committed embedded profile", () => {
  it("selects the v3 profile", () => {
    expect(EMBEDDED_PROFILE_ENV["VITE_WALLET_PROFILE"]).toBe("v3-private");
  });

  it("carries no secret-shaped key and no seed", () => {
    const serialised = Object.keys(EMBEDDED_PROFILE_ENV).join(" ");
    expect(findForbiddenEnvKeys(serialised)).toEqual([]);
    expect(EMBEDDED_PROFILE_ENV["VITE_SEED"]).toBeUndefined();
  });

  it("holds only non-empty VITE_ values", () => {
    for (const [key, value] of Object.entries(EMBEDDED_PROFILE_ENV)) {
      expect(key).toMatch(/^VITE_[A-Z0-9_]+$/);
      expect(typeof value).toBe("string");
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it("points every endpoint at production over https", () => {
    for (const [key, value] of Object.entries(EMBEDDED_PROFILE_ENV)) {
      if (!key.includes("URL")) continue;
      expect(value.startsWith("https://")).toBe(true);
      expect(value).not.toContain("localhost");
      expect(value).not.toContain("127.0.0.1");
    }
  });

  it("agrees with itself on the chain id", () => {
    expect(BigInt(EMBEDDED_CHAIN_ID)).toBe(BigInt(EMBEDDED_CHAIN_ID_DECIMAL));
    expect(EMBEDDED_CHAIN_ID_DECIMAL).toBe(32382);
  });

  it("is accepted by the real deployment parser as testnet v3", () => {
    // The committed values have to survive the same validation the running
    // wallet applies: credential-free https URLs, a canonical chain id, a
    // 64-byte genesis hash and nonzero 64-byte contract addresses.
    const deployment = v3Deployment(EMBEDDED_PROFILE_ENV);

    expect(deployment.network.id).toBe(EMBEDDED_NETWORK_ID);
    expect(deployment.network.expectedChainId).toBe(EMBEDDED_CHAIN_ID);
    expect(deployment.network.genesisHash).toBe(EMBEDDED_GENESIS_HASH);
    expect(deployment.network.url).toBe(
      "https://qrlwallet.com/api/qrl-rpc/rc1",
    );
    expect(deployment.serverUrl).toBe("https://qrlwallet.com/api");
    expect(deployment.network.proofContract).toBe(
      "QBb0AEd05D273Bb217b555d43F7D1884559ADf47db3919e5DFc0Eb39E1ee27Bf892bd104500Fd1DD829cc7464A1C7f3fACF24218343B8F3b7dBFB051bB73C856A",
    );
    expect(deployment.network.explorer).toBe("https://shorscan.com");
    expect(deployment.network.genesisHash).toMatch(/^0x[0-9a-f]{128}$/);
    expect(deployment.tokenFactory).toBe(
      "Qcfc5f3242cE7d413F308D4181fd45D441d535298d78fd2d26833c2650408f636B46590dc10D23221480eFac958705Ba6C266eEB16B5aeafA64202715Adc84424",
    );
    expect(deployment.network.qrns.registry).toBe(
      "Q71D5194EaaBF33e753b9F5ae7375C9c77F063Ed0CB2908De65D0ba00354da0bf40403Eb0247A536760625Ca6AB9bBB58B875A72c8DCdB67FEDA2266580D05405",
    );
  });
});

describe("embedded profile assertion", () => {
  it("accepts the profile this build is meant to ship", () => {
    expect(() => {
      assertEmbeddedProfile(shippable);
    }).not.toThrow();
  });

  it("rejects the v2 fallback the device test hit", () => {
    expect(() => {
      assertEmbeddedProfile(unset);
    }).toThrow(/default v2 profile/);
  });

  it("rejects a wrong network, chain id or genesis hash", () => {
    expect(() => {
      assertEmbeddedProfile({ ...shippable, networkId: "TEST_NET" });
    }).toThrow(/expected TEST_NET_V3/);
    expect(() => {
      assertEmbeddedProfile({ ...shippable, chainId: "0x539" });
    }).toThrow(/expected 0x7e7e \(32382\)/);
    expect(() => {
      assertEmbeddedProfile({
        ...shippable,
        genesisHash: `0x${"0".repeat(128)}`,
      });
    }).toThrow(/genesis hash/);
  });

  it("rejects an endpoint that was repointed elsewhere", () => {
    // Chain identity survives an injected VITE_V3_RPC_URL: only pinning the
    // endpoints catches a document aimed at someone else's node.
    expect(() => {
      assertEmbeddedProfile({
        ...shippable,
        rpcUrl: "https://evil.example/rpc",
      });
    }).toThrow(/VITE_V3_RPC_URL resolved to https:\/\/evil\.example\/rpc/);
    expect(() => {
      assertEmbeddedProfile({
        ...shippable,
        serverUrl: "https://evil.example",
      });
    }).toThrow(/VITE_V3_SERVER_URL/);
    expect(() => {
      assertEmbeddedProfile({ ...shippable, explorerUrl: "" });
    }).toThrow(/VITE_V3_EXPLORER_URL resolved to nothing/);
  });

  it("compares the genesis hash without regard to case", () => {
    expect(() => {
      assertEmbeddedProfile({
        ...shippable,
        genesisHash: EMBEDDED_GENESIS_HASH.toUpperCase().replace("0X", "0x"),
      });
    }).not.toThrow();
  });
});
