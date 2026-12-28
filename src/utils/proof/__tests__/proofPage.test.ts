import type { NetworkConfig } from "@/config/deploymentProfile";
import { CONTRACT, FP } from "@/test-utils/proof";
import { certificateUrl, proofContractOn } from "../proofPage";

const network: NetworkConfig = {
  id: "TEST_NET_V3",
  name: "Test",
  url: "https://rpc.example",
  explorer: "https://explorer.example",
  qrns: { expectedChainId: "", registry: "" },
  proofContract: CONTRACT,
};

it("has a page on a network with the contract, and nowhere else", () => {
  expect(proofContractOn(network)).toBe(CONTRACT);
  const { proofContract: _none, ...without } = network;
  expect(proofContractOn(without)).toBe("");
  expect(proofContractOn({ ...network, proofContract: "" })).toBe("");
  expect(proofContractOn(undefined)).toBe("");
});

it("links to the website for the contract that the website reads, and for no other", () => {
  expect(certificateUrl(CONTRACT, FP)).toBe(`https://myqrlproof.com/s/${FP}`);
  expect(certificateUrl(`Q${CONTRACT.slice(1).toLowerCase()}`, FP)).not.toBeNull();
  expect(certificateUrl(`Q${"1".repeat(128)}`, FP)).toBeNull();
});
