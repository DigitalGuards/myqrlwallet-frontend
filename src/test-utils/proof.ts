/** Fixed answers of the MyQRLProof contract, for the tests of src/utils/proof and of the Proof page. */
import { observable } from "mobx";
import type { AccountPendingState, TransactionStatus } from "@/stores/qrlStore";
import type { Answer } from "@/utils/proof/lookup";

export const CONTRACT =
  "QBb0AEd05D273Bb217b555d43F7D1884559ADf47db3919e5DFc0Eb39E1ee27Bf892bd104500Fd1DD829cc7464A1C7f3fACF24218343B8F3b7dBFB051bB73C856A";
export const FP = "11".repeat(32) + "22".repeat(32);
export const NOW = 1_798_326_000;

export const word = (value: number | string): string =>
  (typeof value === "number" ? value.toString(16) : value).padStart(128, "0");

/** What `sealsOf` answers for a list of [address, time, block]. */
export const page = (...seals: [string, number, number][]): string =>
  `0x${word(64)}${word(seals.length)}${seals
    .map(([by, time, block]) => by + word(time) + word(block))
    .join("")}`;

export const ME = `Q${"1".repeat(128)}`;
export const OTHER = `Q${"2".repeat(128)}`;
export const NONE: Answer = { kind: "none", block: 7, time: NOW };
export const UNKNOWN: Answer = { kind: "unknown", why: "offline" };
export const sealedBy = (by: string, mine: string | null = null): Answer => ({
  kind: "sealed",
  count: 1,
  seals: [{ by, time: NOW, block: 9 }],
  mine: mine === null ? null : { by: mine, time: NOW, block: 9 },
});

/** 0.00137 Quanta, as the network asks for a seal. */
export const FEE = {
  approved: {
    quote: { maxFeePerGas: 90n, maxPriorityFeePerGas: 10n },
    gasLimit: 96_000n,
  },
  expected: 1_370_000_000_000_000n,
  short: false,
};

const idle: TransactionStatus = {
  state: "idle",
  txHash: null,
  receipt: null,
  error: null,
};
export const network = {
  id: "TEST_NET_V3",
  name: "Test",
  url: "https://rpc.example",
  explorer: "https://explorer.example",
  expectedChainId: "0x7e7e",
  genesisHash: "0xabc",
  qrns: { expectedChainId: "", registry: "" },
  proofContract: CONTRACT,
};

const settled = (): AccountPendingState | null => null;

/** The parts of the store that the Proof page and its desk read. */
export function proofWallet() {
  const store = observable(
    {
      activeNetwork: network,
      activeAccount: { accountAddress: ME },
      activeAccountSource: "seed",
      accountPending: settled(),
      qrlAccounts: { accounts: [{ accountAddress: ME }] },
      qrlConnection: { blockchain: "TEST_NET_V3" },
      qrlInstance: {},
      transactionStatus: idle,
      fetchQrlConnection: () => Promise.resolve(),
      resetTransactionStatus() {
        store.transactionStatus = idle;
      },
    },
    { qrlInstance: observable.ref },
  );
  return store;
}
