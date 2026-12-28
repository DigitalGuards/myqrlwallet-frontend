/**
 * Seals a file fingerprint with the active account: what it costs, opening the
 * seed with the PIN, and the transaction itself. The steps before signing are
 * the ones of a token transfer (`TokenStore.sendToken`).
 */
import { QRL_PROVIDER } from "@/config";
import { IS_V3_PROFILE } from "@/config/runtimeProfile";
import { desktopSigner, isDesktop } from "@/desktop/bridge";
import { assetPinError, type AssetMessage } from "@/i18n/assetMessage";
import {
  DeviceCredentialUnavailableError,
  decryptStoredSeedWithPin,
  deriveHexSeedAsync,
  getAddressFromMnemonicAsync,
} from "@/utils/crypto";
import {
  PinVerificationError,
  verifyPinWithLimit,
} from "@/utils/crypto/verifyPinWithLimit";
import { isRecord, toBigInt } from "@/utils/guards";
import { walletMutations } from "@/utils/nativeWalletMutation";
import { sealData } from "@/utils/proof/calls";
import type { SigningContext } from "@/utils/signing/signingContext";
import { StorageUtil } from "@/utils/storage";
import { blockchainKey } from "@/utils/storage/storage";
import { unsignedQuantity } from "@/utils/transactionHistory";
import { getQrlWeb3 } from "@/utils/web3";
import {
  assertSignedFeeWithinApproved,
  type ApprovedFee,
} from "@/utils/web3/feePolicy";
import { SEND_TX_POLLING_CONFIG } from "@/utils/web3/txPolling";
import type QrlStore from "./qrlStore";
import { quoteFees, type FeeLevel } from "./qrlStore";

const FEE_LEVEL: FeeLevel = "medium";
export const SEAL_WALLET_CHANGED =
  "Wallet changed while preparing the transaction";

export interface SealCall {
  contract: string;
  fingerprint: string;
}

export interface SealFee {
  /** The quote and the gas limit behind the figures. Signing holds to them. */
  approved: ApprovedFee;
  /** What the seal is expected to cost, in Planck. */
  expected: bigint;
  /** True when the account cannot cover the most it may cost. */
  short: boolean;
}

/** Quotes exactly the call that `sendSeal` signs. */
export async function quoteSeal(
  qrlStore: QrlStore,
  { contract, fingerprint }: SealCall,
): Promise<SealFee> {
  const provider = qrlStore.qrlInstance;
  if (!provider) throw new Error("Error: Wallet not connected");
  const from = qrlStore.activeAccount.accountAddress;
  const [estimate, quote, balance] = await Promise.all([
    provider.estimateGas({ from, to: contract, data: sealData(fingerprint) }),
    quoteFees(provider, FEE_LEVEL),
    provider.getBalance(from),
  ]);
  const gasLimit = unsignedQuantity(estimate);
  if (gasLimit === null) throw new Error("Error: Invalid gas estimate");
  // The desktop signer allows a fifth more gas than the node asks for.
  const mostGas = isDesktop ? (gasLimit * 6n) / 5n : gasLimit;
  return {
    approved: { quote, gasLimit },
    expected: gasLimit * quote.expectedFeePerGas,
    short: toBigInt(balance) < mostGas * quote.maxFeePerGas,
  };
}

/** Something to tell beside the PIN field. Nothing was signed. */
export class SealPinError extends Error {
  constructor(readonly shown: AssetMessage) {
    super("The seed was not opened");
    this.name = "SealPinError";
  }
}

/**
 * Opens the seed of the account that `context` was captured for. Throws a
 * SealPinError for what the PIN field shows, and the context's own error when
 * the wallet moved on meanwhile.
 */
export async function unlockForSeal(
  qrlStore: QrlStore,
  account: string,
  pin: string,
  context: SigningContext,
): Promise<string> {
  const generation = walletMutations.captureGeneration();
  const blockchain = await StorageUtil.getBlockChain();
  context.assertNetwork(blockchain);
  const encryptedSeed = await StorageUtil.getEncryptedSeed(blockchain, account);
  if (!encryptedSeed) throw new SealPinError({ key: "transfer:noSeed" });
  let mnemonic: string;
  try {
    ({ mnemonic } = await verifyPinWithLimit(() =>
      decryptStoredSeedWithPin(
        blockchain,
        account,
        encryptedSeed,
        pin,
        generation,
      ),
    ));
  } catch (error) {
    throw new SealPinError(
      error instanceof PinVerificationError
        ? assetPinError(error)
        : error instanceof DeviceCredentialUnavailableError
          ? { key: "transfer:credentialUnavailable" }
          : { key: "transfer:unlockFailed" },
    );
  }
  const provider = qrlStore.qrlInstance;
  if (!provider) throw new SealPinError({ key: "transfer:notConnected" });
  if ((await getAddressFromMnemonicAsync(mnemonic, provider)) !== account)
    throw new SealPinError({ key: "transfer:seedMismatch" });
  if (!walletMutations.isCurrent(generation))
    throw new Error(SEAL_WALLET_CHANGED);
  context.assertUnchanged();
  return mnemonic;
}

/**
 * Sends the seal. `qrlStore.transactionStatus` tells how it goes, as for every
 * send. An extension or phone account asks its own signer, which shows the fee,
 * and so does the desktop app: `signing` is for a seed that this page opened.
 */
export async function sendSeal(
  qrlStore: QrlStore,
  { contract, fingerprint }: SealCall,
  signing: { mnemonic: string; approvedFee: ApprovedFee } | null,
): Promise<boolean> {
  const data = sealData(fingerprint);
  const from = qrlStore.activeAccount.accountAddress;
  const source = qrlStore.activeAccountSource;
  if (!isDesktop && (source === "extension" || source === "mobile"))
    return qrlStore.sendTransactionViaProvider(contract, "0", FEE_LEVEL, {
      data,
      recipient: contract,
      amount: "0",
      asset: "Quanta",
    });

  const provider = qrlStore.qrlInstance;
  const attempt = qrlStore.beginSend({
    from,
    to: contract,
    amount: "0",
    asset: "Quanta",
    signer: isDesktop ? "desktop" : "seed",
  });
  const generation = walletMutations.captureGeneration();
  const assertSigningCurrent = (): void => {
    if (
      !walletMutations.isCurrent(generation) ||
      !qrlStore.isSendCurrent(attempt) ||
      from !== qrlStore.activeAccount.accountAddress ||
      source !== qrlStore.activeAccountSource ||
      provider !== qrlStore.qrlInstance
    )
      throw new Error(SEAL_WALLET_CHANGED);
  };
  try {
    if (isDesktop) {
      if (IS_V3_PROFILE) await qrlStore.assertNetworkReady();
      await qrlStore.assertLocalSeedAccount(from);
      assertSigningCurrent();
      qrlStore.awaitSendApproval(attempt);
      const sent: unknown = await desktopSigner.signAndSendTransaction({
        from,
        to: contract,
        value: "0",
        data,
        feeLevel: FEE_LEVEL,
      });
      if (!isRecord(sent))
        throw new Error("The desktop signer returned an invalid response.");
      qrlStore.recordSendBroadcast(attempt, sent["transactionHash"]);
      return true;
    }
    if (signing === null) throw new Error("The fee was not shown");
    if (IS_V3_PROFILE) await qrlStore.assertNetworkReady();
    assertSigningCurrent();
    const { url } = QRL_PROVIDER[blockchainKey(await StorageUtil.getBlockChain())];
    const { default: Web3 } = await getQrlWeb3();
    const { qrl } = new Web3(new Web3.providers.HttpProvider(url));
    await qrlStore.assertLocalSeedAccount(from);
    assertSigningCurrent();
    const seed = await deriveHexSeedAsync(signing.mnemonic);
    if (IS_V3_PROFILE) await qrlStore.assertNetworkReady(qrl);
    assertSigningCurrent();
    if (qrl.accounts.seedToAccount(seed).address !== from)
      throw new Error("The signing seed does not match the active account");
    qrl.wallet?.add(seed);
    Object.assign(qrl, SEND_TX_POLLING_CONFIG);

    // Counts what still waits for a block, so a second seal follows the first.
    const nonce = await qrl.getTransactionCount(from, "pending");
    const quote = await quoteFees(qrl, FEE_LEVEL);
    const gas = await qrl.estimateGas({ from, to: contract, data });
    assertSignedFeeWithinApproved(
      { quote, gasLimit: toBigInt(gas) },
      signing.approvedFee,
    );
    assertSigningCurrent();
    if (IS_V3_PROFILE) await qrlStore.assertNetworkReady(qrl);
    assertSigningCurrent();
    const sent = qrl.sendTransaction(
      {
        type: "0x2",
        from,
        to: contract,
        data,
        gas,
        nonce,
        maxFeePerGas: quote.maxFeePerGas,
        maxPriorityFeePerGas: quote.maxPriorityFeePerGas,
        ...(IS_V3_PROFILE ? { chainId: qrlStore.signingChainId() } : {}),
      },
      undefined,
      { checkRevertBeforeSending: true },
    );
    qrlStore.observeSend(attempt, sent, undefined, nonce);
    return true;
  } catch (error) {
    qrlStore.failSend(attempt, error);
    return false;
  }
}
