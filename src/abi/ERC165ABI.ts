// Minimal ERC-165 : only the introspection method we actually call.
// Used to discriminate ERC-721, ERC-1155 and ERC721Enumerable before falling
// through to ERC-20 behaviour.
//
// On QRL 2.0 a function selector is the first four bytes of the Keccak-512
// hash of its signature, so every interface id below is the XOR of the
// Keccak-512 selectors of the standard interface (Hyperion 0.4.0 compiles
// type(IERC721).interfaceId to the same value). The Ethereum ids (ERC-721
// 0x80ac58cd, ERC-1155 0xd9b67a26 and so on) never match a QRL 2.0 contract.
// src/utils/web3/__tests__/erc165InterfaceIds.test.ts derives each id again.
export const erc165ABI = [
  {
    inputs: [{ internalType: "bytes4", name: "interfaceId", type: "bytes4" }],
    name: "supportsInterface",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

export const ERC165_INTERFACE_IDS = {
  ERC721: "0x3a8c2d9a",
  ERC721_ENUMERABLE: "0xe90ed9c5",
  ERC721_METADATA: "0xe29ae382",
  ERC1155: "0xbb33802f",
  ERC1155_METADATA_URI: "0x02a3793f",
} as const;
