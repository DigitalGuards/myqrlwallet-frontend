import { useTranslation } from "react-i18next";
import { transferMessage } from "@/i18n/transferMessage";
import { renderValue } from "@/utils/guards";
import { PageShell } from "@/components/Core/Layout/PageShell";
import { Button } from "@/components/UI/Button";
import { Card, CardContent, CardFooter } from "@/components/UI/Card";
import { QrlAddress } from "@/components/UI/QrlAddress";
import type { TransactionStatus } from "@/stores/qrlStore";
import { Loader, XCircle } from "lucide-react";

/**
 * What happens to a payment until the network has it. With a hash it is out,
 * whatever comes of it, and the history on Home takes over: that state shows
 * only for the moment until Home stands.
 */
export function SendStatus({
  status,
  onBack,
}: {
  status: TransactionStatus;
  onBack: () => void;
}) {
  const { t } = useTranslation(["transfer", "common", "settings"]);
  const { details } = status;
  const stage = status.txHash === null ? status.state : "sent";
  const waiting = stage === "awaiting-approval";
  const stopped = stage === "rejected" || stage === "failed";
  const approval =
    details?.signer === "mobile"
      ? t("transfer:approveMobile")
      : details?.signer === "desktop"
        ? t("transfer:approveDesktop")
        : t("transfer:approveExtension");
  const title =
    stage === "sent"
      ? t("transfer:signedSent")
      : waiting
        ? t("transfer:waitingApproval")
        : stage === "rejected"
          ? t("transfer:rejected")
          : stage === "failed"
            ? t("transfer:failed")
            : t("transfer:preparingTitle");
  const message =
    stage === "sent"
      ? t("transfer:broadcast")
      : waiting
        ? approval
        : stopped
          ? transferMessage(status.error, t)
          : t("transfer:preparing");

  return (
    <PageShell
      title={
        <span className="flex items-center gap-2" aria-live="polite">
          {stopped ? (
            <XCircle
              className="h-5 w-5 shrink-0 text-destructive"
              aria-hidden="true"
            />
          ) : (
            <Loader
              className="h-5 w-5 shrink-0 animate-spin text-primary"
              aria-hidden="true"
            />
          )}
          {title}
        </span>
      }
      seoTitle={t("common:send")}
    >
      <Card className="w-full">
        <CardContent className="space-y-6 pt-6">
          <p
            className={
              stage === "failed" ? "text-destructive" : "text-muted-foreground"
            }
            role="status"
          >
            {message}
          </p>
          {details && (
            <dl className="space-y-6">
              <div className="space-y-2">
                <dt>{t("transfer:amount")}</dt>
                <dd className="font-numeric break-all font-bold text-secondary">
                  {details.amount} {renderValue(details.asset)}
                </dd>
              </div>
              <div className="space-y-2">
                <dt>{t("transfer:recipient")}</dt>
                <dd>
                  <QrlAddress
                    address={details.to}
                    mode="full"
                    copyable
                    copyLabel={t("transfer:copyRecipient")}
                  />
                </dd>
              </div>
            </dl>
          )}
        </CardContent>
        {(waiting || stopped) && (
          <CardFooter className="flex-col gap-3">
            {waiting && (
              <p className="text-sm text-muted-foreground">
                {t("transfer:checkSigner")}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={onBack}
              className="w-full"
            >
              {t("transfer:back")}
            </Button>
          </CardFooter>
        )}
      </Card>
    </PageShell>
  );
}
