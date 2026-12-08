/**
 * QRL 2.0 selectors are the first four bytes of a Keccak-512 hash, so the
 * ERC-165 interface ids the NFT checks ask for are derived again here from the
 * standard interface signatures, through the installed library's own selector
 * encoding. The expected values are what Hyperion 0.4.0 compiles
 * type(I).interfaceId to.
 */
import { describe, expect, it } from "@jest/globals";
import Web3 from "@theqrl/web3";
import { ERC165_INTERFACE_IDS, erc165ABI } from "@/abi/ERC165ABI";

// Selector encoding needs no network: any provider call fails the test.
const web3 = new Web3({
  request: () => Promise.reject(new Error("Unexpected RPC")),
});
const selector = (signature: string): number =>
  Number.parseInt(web3.qrl.abi.encodeFunctionSignature(signature).slice(2), 16);
const interfaceId = (signatures: readonly string[]): string =>
  `0x${(
    signatures.reduce(
      (id, signature) => (id ^ selector(signature)) >>> 0,
      0,
    ) >>> 0
  )
    .toString(16)
    .padStart(8, "0")}`;

/** The function signatures each standard interface declares. */
const INTERFACES = {
  ERC721: [
    "balanceOf(address)",
    "ownerOf(uint256)",
    "safeTransferFrom(address,address,uint256,bytes)",
    "safeTransferFrom(address,address,uint256)",
    "transferFrom(address,address,uint256)",
    "approve(address,uint256)",
    "setApprovalForAll(address,bool)",
    "getApproved(uint256)",
    "isApprovedForAll(address,address)",
  ],
  ERC721_ENUMERABLE: [
    "totalSupply()",
    "tokenOfOwnerByIndex(address,uint256)",
    "tokenByIndex(uint256)",
  ],
  ERC721_METADATA: ["name()", "symbol()", "tokenURI(uint256)"],
  ERC1155: [
    "balanceOf(address,uint256)",
    "balanceOfBatch(address[],uint256[])",
    "setApprovalForAll(address,bool)",
    "isApprovedForAll(address,address)",
    "safeTransferFrom(address,address,uint256,uint256,bytes)",
    "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
  ],
  ERC1155_METADATA_URI: ["uri(uint256)"],
} as const satisfies Record<
  keyof typeof ERC165_INTERFACE_IDS,
  readonly string[]
>;

describe("ERC-165 interface ids on QRL 2.0", () => {
  it("uses Keccak-512 selectors, as Hyperion 0.4.0 does", () => {
    expect(
      web3.qrl.abi.encodeFunctionSignature("supportsInterface(bytes4)"),
    ).toBe("0x423fc3bb");
    expect(web3.qrl.abi.encodeFunctionSignature(erc165ABI[0])).toBe(
      "0x423fc3bb",
    );
  });

  it.each(Object.entries(INTERFACES))(
    "derives %s from its standard signatures",
    (name, signatures) => {
      expect(Object.entries(ERC165_INTERFACE_IDS)).toContainEqual([
        name,
        interfaceId(signatures),
      ]);
    },
  );

  it("pins the values Hyperion 0.4.0 compiles type(I).interfaceId to", () => {
    expect(ERC165_INTERFACE_IDS).toEqual({
      ERC721: "0x3a8c2d9a",
      ERC721_ENUMERABLE: "0xe90ed9c5",
      ERC721_METADATA: "0xe29ae382",
      ERC1155: "0xbb33802f",
      ERC1155_METADATA_URI: "0x02a3793f",
    });
  });
});
