import { observer } from "mobx-react-lite";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BackButton } from "@/components/Core/Layout/BackButton";
import { RouteBack } from "@/components/Core/Layout/PageBack";
import { PageShell } from "@/components/Core/Layout/PageShell";
import { Loading } from "@/components/UI/Loading";
import { ROUTES } from "@/router/routes";
import { useStore } from "@/stores/store";
import { scrollToTop } from "@/utils/scrollToTop";
import { useBackDismiss } from "@/utils/useBackDismiss";
import { ProofDesk } from "./proofDesk";
import { ProofFile } from "./ProofFile";
import { ProofStart } from "./ProofStart";
import { usePageDrop } from "./usePageDrop";

/** MyQRLProof: seals the fingerprint of a file on the chain, and checks one. */
const Proof = observer(function Proof() {
  const { qrlStore } = useStore();
  const { t } = useTranslation("proof");
  const [desk] = useState(() => new ProofDesk(qrlStore));
  useEffect(() => desk.start(), [desk]);
  // Another file is another page, and so is the start: each opens at its top,
  // where a file that was refused says why.
  const lies = desk.desk;
  const shown = lies.step === "empty" ? lies.problem : lies.file;
  useEffect(() => {
    scrollToTop();
  }, [shown]);
  const over = usePageDrop((files) => {
    if (desk.network) void desk.take(files);
  });
  const atStart = lies.step === "empty";
  // Android's own Back leaves the file first, and holds while the page does.
  useBackDismiss(!atStart, () => {
    if (!desk.busy) desk.close();
  });

  if (!qrlStore.activeNetwork) return <Loading />;
  // The menu has no Proof item here, so this is an old link or the page that
  // was open before a change of network.
  if (!desk.network)
    return (
      <PageShell
        title="MyQRLProof"
        seoTitle="MyQRLProof"
        back={<RouteBack route={ROUTES.PROOF} />}
      >
        <p className="text-sm text-muted-foreground">{t("notHere")}</p>
      </PageShell>
    );
  return (
    <PageShell
      title="MyQRLProof"
      seoTitle="MyQRLProof"
      subtitle={
        atStart && (
          <>
            {t("subtitle")} <span className="inline-block">{t("lead")}</span>
          </>
        )
      }
      width="xwide"
      back={
        atStart ? (
          <RouteBack route={ROUTES.PROOF} />
        ) : (
          <div className="-mt-2 mb-2">
            <BackButton
              label={t("backToStart")}
              disabled={desk.busy}
              onClick={() => {
                desk.close();
              }}
            />
          </div>
        )
      }
    >
      {atStart ? (
        <ProofStart desk={desk} over={over} />
      ) : (
        <ProofFile desk={desk} />
      )}
      {over && !atStart && !desk.busy && (
        <div className="pointer-events-none fixed inset-4 z-50 grid place-items-center rounded-lg border-2 border-dashed border-primary bg-background/90 p-6">
          <p className="text-balance text-center text-2xl font-semibold">
            {t("letGo")}
          </p>
        </div>
      )}
    </PageShell>
  );
});

export default Proof;
