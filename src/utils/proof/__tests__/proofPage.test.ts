import type { NetworkConfig } from "@/config/deploymentProfile";
import { CONTRACT, FP } from "@/test-utils/proof";
import { certificateUrl, proofContractOn } from "../proofPage";

let mockInApp = false;
let mockEmbedded = false;
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => mockInApp }));
jest.mock("@/utils/embeddedRuntime", () => ({
  isEmbeddedRuntime: () => mockEmbedded,
}));

const network: NetworkConfig = {
  id: "TEST_NET_V3",
  name: "Test",
  url: "https://rpc.example",
  explorer: "https://explorer.example",
  qrns: { expectedChainId: "", registry: "" },
  proofContract: CONTRACT,
};

beforeEach(() => {
  mockInApp = false;
  mockEmbedded = false;
});

describe("where the page exists", () => {
  it("is a wallet on a network with the contract", () => {
    expect(proofContractOn(network)).toBe(CONTRACT);
    const { proofContract: _none, ...without } = network;
    expect(proofContractOn(without)).toBe("");
    expect(proofContractOn({ ...network, proofContract: "" })).toBe("");
    expect(proofContractOn(undefined)).toBe("");
  });

  it.each(["phone app", "embedded page"])(
    "is nowhere in the %s, whatever its settings say",
    (shell) => {
      mockInApp = shell === "phone app";
      mockEmbedded = shell === "embedded page";
      expect(proofContractOn(network)).toBe("");
    },
  );
});

it("links to the website for the contract that the website reads, and for no other", () => {
  expect(certificateUrl(CONTRACT, FP)).toBe(`https://myqrlproof.com/s/${FP}`);
  expect(certificateUrl(`Q${CONTRACT.slice(1).toLowerCase()}`, FP)).not.toBeNull();
  expect(certificateUrl(`Q${"1".repeat(128)}`, FP)).toBeNull();
});
