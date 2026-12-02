import { useState } from "react";
import { useTranslation } from "react-i18next";
import { observer } from "mobx-react-lite";
import { Button } from "@/components/UI/Button";
import { Switch } from "@/components/UI/switch";
import { PinInput } from "@/components/UI/PinInput/PinInput";
import { useStore } from "@/stores/store";
import { StorageUtil } from "@/utils/storage";
import { stringValue } from "@/utils/guards";
import { logger } from "@/utils/log";
import { verifyStoredSeedPinAsync } from "@/utils/crypto";
import { walletMutations } from "@/utils/nativeWalletMutation";
import {
  PinVerificationError,
  verifyPinWithLimit,
} from "@/utils/crypto/verifyPinWithLimit";
import { saveAskPinAtApproval } from "@/utils/approvalPinSetting";
import { useAskPinAtApproval } from "@/hooks/useAskPinAtApproval";
import { pinErrorMessage, type SettingsError } from "@/i18n/pinErrorMessage";
import { useReportSettingsBusy } from "./settingsBusyContext";

/**
 * "Ask for my PIN at every approval". Turning it on needs nothing. Turning it
 * off asks for the wallet PIN once; a wrong PIN or Cancel leaves it on.
 * Only this screen writes the setting.
 */
export const AskPinAtApprovalSetting = observer(() => {
  const { t } = useTranslation(["settings", "common"]);
  const { qrlStore } = useStore();
  const enabled = useAskPinAtApproval();
  const [confirming, setConfirming] = useState(false);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SettingsError | null>(null);
  useReportSettingsBusy("ask-pin-at-approval", busy);

  const close = () => {
    setConfirming(false);
    setPin("");
    setError(null);
  };

  const turnOff = async () => {
    if (!/^\d{4,6}$/.test(pin)) {
      setError({ key: "settings:pinFormat" });
      return;
    }
    const address = qrlStore.activeAccount.accountAddress;
    setBusy(true);
    setError(null);
    try {
      const blockchain = await StorageUtil.getBlockChain();
      const seeds = await StorageUtil.getAllEncryptedSeeds(blockchain);
      const entry = seeds.find(
        (seed) => stringValue(seed.address).toLowerCase() === address.toLowerCase(),
      );
      if (!entry) {
        setError({ key: "settings:unlockError" });
        return;
      }
      try {
        // Proves the PIN against the stored seed and returns no seed material.
        const generation = walletMutations.captureGeneration();
        await verifyPinWithLimit(() =>
          verifyStoredSeedPinAsync(
            stringValue(entry.address),
            entry.encryptedSeed,
            pin,
            generation,
          ),
        );
      } catch (cause) {
        setError(
          cause instanceof PinVerificationError
            ? pinErrorMessage(cause)
            : { key: "settings:unlockError" },
        );
        return;
      }
      if (!saveAskPinAtApproval(false)) {
        setError({ key: "settings:saveError" });
        return;
      }
      close();
    } catch (cause) {
      logger.error("Could not turn off the PIN at every approval:", cause);
      setError({ key: "settings:unlockError" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <label htmlFor="ask-pin-at-approval" className="text-sm font-medium">
            {t("settings:askPinAtApproval")}
          </label>
          <p id="ask-pin-at-approval-hint" className="mt-0.5 text-xs text-muted-foreground">
            {t("settings:askPinAtApprovalHint")}
          </p>
        </div>
        <Switch
          id="ask-pin-at-approval"
          aria-describedby="ask-pin-at-approval-hint"
          checked={enabled}
          disabled={busy}
          onCheckedChange={(checked) => {
            if (checked) {
              if (!saveAskPinAtApproval(true)) setError({ key: "settings:saveError" });
              else setError(null);
            } else {
              setConfirming(true);
            }
          }}
        />
      </div>
      {error && !confirming && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {t(error.key, { count: error.count })}
        </p>
      )}
      {enabled && confirming && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void turnOff();
          }}
        >
          <p className="text-xs text-muted-foreground">{t("settings:askPinTurnOffHint")}</p>
          {error && (
            <p role="alert" className="rounded-md bg-destructive/15 p-3 text-sm text-destructive">
              {t(error.key, { count: error.count })}
            </p>
          )}
          <PinInput
            value={pin}
            onChange={setPin}
            placeholder={t("settings:enterPin")}
            disabled={busy}
          />
          <div className="flex gap-3">
            <Button type="submit" disabled={busy}>
              {t("settings:askPinTurnOff")}
            </Button>
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              {t("common:cancel")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
});
