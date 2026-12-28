import { utils } from "@theqrl/web3";
import { ExternalLink, Loader } from "lucide-react";
import { observer } from "mobx-react-lite";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { AccountPending } from "@/components/Core/Body/AccountPending/AccountPending";
import { Button } from "@/components/UI/Button";
import { Card, CardContent } from "@/components/UI/Card";
import { PinInput } from "@/components/UI/PinInput/PinInput";
import { isPinnedMainnet } from "@/config/deploymentProfile";
import { assetMessage } from "@/i18n/assetMessage";
import { transferMessage } from "@/i18n/transferMessage";
import { ROUTES } from "@/router/routes";
import { useStore } from "@/stores/store";
import { getOptimalGasFee } from "@/utils/formatting";
import type { ProofDesk } from "./proofDesk";

const MIN_PIN = 4;

/** What the seal costs, as the send form shows it. */
const Fee = observer(function Fee({ desk }: { desk: ProofDesk }) {
  const { t } = useTranslation(["transfer", "common", "settings"]);
  const { fee, feeError } = desk;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border border-border bg-muted/30 px-4 py-3.5 text-sm text-muted-foreground">
      <span className="font-medium">{t("transfer:networkFee")}</span>
      {fee ? (
        <span className="font-numeric text-foreground">
          {`\u2248 ${getOptimalGasFee(utils.fromPlanck(fee.expected, "quanta"))}`}
        </span>
      ) : feeError === null ? (
        <span className="flex items-center gap-2">
          <Loader className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t("transfer:estimating")}
        </span>
      ) : (
        <span className="text-destructive [overflow-wrap:anywhere]">
          {transferMessage(feeError, t)}
        </span>
      )}
    </div>
  );
});

function NoAccount() {
  const { t } = useTranslation(["proof", "home"]);
  return (
    <>
      <p>{t("proof:noAccount")}</p>
      <div className="flex flex-wrap gap-3 *:grow sm:*:grow-0">
        <Button asChild size="lg">
          <Link to={ROUTES.CREATE_ACCOUNT}>{t("home:createAccount")}</Link>
        </Button>
        <Button asChild size="lg" variant="outline">
          <Link to={ROUTES.IMPORT_ACCOUNT}>{t("home:importAccount")}</Link>
        </Button>
      </div>
    </>
  );
}

function TooLittle({ faucet }: { faucet: string | null }) {
  const { t } = useTranslation("proof");
  return (
    <>
      <p role="alert">{t("short")}</p>
      {faucet && (
        <Button asChild size="lg" variant="outline" className="max-sm:px-4">
          <a href={faucet} target="_blank" rel="noopener noreferrer">
            {t("faucet")}
            <ExternalLink className="ml-2 h-4 w-4" aria-hidden="true" />
          </a>
        </Button>
      )}
    </>
  );
}

/** The last step before a seal: the fee, the PIN of a seed account, and the button. */
export const SealForm = observer(function SealForm({
  desk,
}: {
  desk: ProofDesk;
}) {
  const { qrlStore } = useStore();
  const { t } = useTranslation("proof");
  const { t: message } = useTranslation([
    "creation",
    "nfts",
    "tokens",
    "home",
    "transfer",
    "settings",
    "onboarding",
    "common",
  ]);
  const [pin, setPin] = useState("");
  const { fee, feeError, pinError, showsFee, stage } = desk;
  const asksPin = desk.signer === "seed";
  const checking = desk.sealing === "checking";
  const ready =
    (!showsFee || fee !== null) && (!asksPin || pin.length >= MIN_PIN);
  const network = qrlStore.activeNetwork;
  const faucet =
    network?.explorer && !isPinnedMainnet(network)
      ? `${network.explorer}/faucet`
      : null;

  // The network can answer for the file before the wallet has read its accounts.
  if (qrlStore.accountPending)
    return (
      <div className="mt-6">
        <AccountPending state={qrlStore.accountPending} />
      </div>
    );

  const submit = () => {
    if (!ready || checking) return;
    // The PIN leaves the page with the attempt, whatever comes of it.
    setPin("");
    void desk.seal(pin);
  };

  return (
    <Card className="mt-6">
      <CardContent className="pt-6">
        {desk.account === "" ? (
          <div className="space-y-4">
            <NoAccount />
          </div>
        ) : (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {showsFee ? (
              <Fee desk={desk} />
            ) : (
              <p className="text-muted-foreground">{t("signerFee")}</p>
            )}
            {showsFee && fee?.short ? (
              <TooLittle faucet={faucet} />
            ) : showsFee && feeError !== null ? (
              <Button
                type="button"
                size="lg"
                variant="outline"
                onClick={() => {
                  void desk.quote();
                }}
              >
                {t("tryAgain")}
              </Button>
            ) : (
              <>
                {asksPin && (
                  <fieldset className="min-w-0">
                    <legend className="mb-2 text-sm font-medium">
                      {message("transfer:pin")}
                    </legend>
                    <PinInput
                      value={pin}
                      onChange={setPin}
                      disabled={checking}
                      description={message("transfer:pinHint")}
                    />
                  </fieldset>
                )}
                {pinError && (
                  <p
                    role="alert"
                    className="text-sm font-medium text-destructive"
                  >
                    {assetMessage(pinError, message)}
                  </p>
                )}
                <Button
                  type="submit"
                  size="lg"
                  className="w-full sm:w-auto"
                  disabled={!ready || checking}
                >
                  {checking && (
                    <Loader
                      className="mr-2 h-4 w-4 animate-spin"
                      aria-hidden="true"
                    />
                  )}
                  {stage === "sealed" ? t("sealToo") : t("seal")}
                </Button>
              </>
            )}
          </form>
        )}
      </CardContent>
    </Card>
  );
});
