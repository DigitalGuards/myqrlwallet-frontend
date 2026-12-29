import { ExternalLink, Loader } from "lucide-react";
import { observer } from "mobx-react-lite";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/UI/Button";
import { Card, CardContent } from "@/components/UI/Card";
import { QrlAddress } from "@/components/UI/QrlAddress";
import { getExplorerAddressUrl, getExplorerTxUrl } from "@/config";
import { networkName } from "@/i18n/networkName";
import { transferMessage } from "@/i18n/transferMessage";
import type QrlStore from "@/stores/qrlStore";
import { useStore } from "@/stores/store";
import { cn } from "@/utils/cn";
import type { Seal } from "@/utils/proof/calls";
import type { Answer } from "@/utils/proof/lookup";
import {
  isInNativeApp,
  nativeDeclaresAndroid,
  nativeSavesFiles,
} from "@/utils/nativeApp";
import { certificateUrl } from "@/utils/proof/proofPage";
import { Certificate, type Draft } from "./Certificate";
import { FilePicker } from "./FilePicker";
import type { DeskFile, ProofDesk, Stage } from "./proofDesk";
import { dayText, numberText, timeText, whenText } from "./proofText";
import { SealForm } from "./SealForm";

type Sealed = Extract<Answer, { kind: "sealed" }>;

const Text = ({ children }: { children: ReactNode }) => (
  <p className="mt-4 text-pretty text-muted-foreground lg:text-lg">{children}</p>
);

const Actions = ({ children }: { children: ReactNode }) => (
  <div className="mt-6 flex flex-wrap gap-3 *:grow sm:*:grow-0">{children}</div>
);

const isPhoto = ({ name }: DeskFile) =>
  /\.(?:jpe?g|png|heic|heif|webp|dng|mov|mp4|3gp)$/i.test(name);
/**
 * A phone may hand over a changed copy, so the page gives the sealed bytes back:
 * in its browser, and in an app that can save them. The iPhone app takes the
 * exact file and saves none.
 */
const givesBack = () =>
  isInNativeApp()
    ? nativeSavesFiles()
    : window.matchMedia("(pointer: coarse)").matches;
/**
 * Android can take the location out of a photo or video before a page gets it,
 * and says nothing about it. The app declares Android, a browser names it.
 */
const onAndroid = () =>
  nativeDeclaresAndroid() || navigator.userAgent.includes("Android");

const ownsAddress = (store: QrlStore, address: string): boolean => {
  const same = (other: string) => other.toLowerCase() === address.toLowerCase();
  return (
    same(store.activeAccount.accountAddress) ||
    store.qrlAccounts.accounts.some(({ accountAddress }) =>
      same(accountAddress),
    )
  );
};

const Another = observer(function Another({ desk }: { desk: ProofDesk }) {
  const { t } = useTranslation("proof");
  return (
    <FilePicker
      className="flex"
      disabled={desk.busy}
      onFiles={(files) => {
        void desk.take(files);
      }}
    >
      <Button asChild size="lg" variant="outline" className="w-full">
        <span>{t("another")}</span>
      </Button>
    </FilePicker>
  );
});

const download = (blob: File) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = blob.name;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
};

/** Gives the sealed bytes back: a phone may have handed over a changed copy. */
const KeepFile = observer(function KeepFile({
  desk,
  blob,
}: {
  desk: ProofDesk;
  blob: File;
}) {
  const { t } = useTranslation("proof");
  const { copy } = desk;
  return (
    <Button
      type="button"
      size="lg"
      variant="outline"
      disabled={copy === "saving" || copy === "saved"}
      onClick={() => {
        // The web view of the app cannot save a file by itself.
        if (isInNativeApp()) void desk.save();
        else download(blob);
      }}
    >
      {copy === "saving" && (
        <Loader className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
      )}
      {copy === "saved" ? t("savedFile") : t("saveFile")}
    </Button>
  );
});

const NotSaved = observer(function NotSaved({ desk }: { desk: ProofDesk }) {
  const { t } = useTranslation("proof");
  if (desk.copy !== "failed") return null;
  return (
    <p role="alert" className="mt-4 text-pretty text-destructive">
      {t("saveFailed")}
    </p>
  );
});

const NoSeal = observer(function NoSeal({
  desk,
  file,
  answer,
}: {
  desk: ProofDesk;
  file: DeskFile;
  answer: Answer | null;
}) {
  const { t, i18n } = useTranslation("proof");
  const { language } = i18n;
  const photo = isPhoto(file);
  const back = photo && givesBack();
  return (
    <>
      {answer?.kind === "none" && (
        <Text>
          {t("noneText", {
            block: numberText(answer.block, language),
            day: dayText(answer.time, language),
            time: timeText(answer.time, language),
          })}
        </Text>
      )}
      <SealForm desk={desk} />
      <ul className="mt-6 list-disc space-y-1.5 text-pretty pl-5 text-muted-foreground marker:text-primary">
        <li>{t("onlyFingerprint")}</li>
        <li>{back ? t("keepPhoto") : t("keepFile")}</li>
        <li>{photo && onAndroid() ? t("expectedPhoto") : t("expected")}</li>
      </ul>
      <Actions>
        {back && file.blob && <KeepFile desk={desk} blob={file.blob} />}
        <Another desk={desk} />
      </Actions>
      <NotSaved desk={desk} />
    </>
  );
});

const IsSealed = observer(function IsSealed({
  desk,
  file,
  fingerprint,
  answer,
}: {
  desk: ProofDesk;
  file: DeskFile;
  fingerprint: string;
  answer: Sealed;
}) {
  const { t, i18n } = useTranslation("proof");
  const { language } = i18n;
  const { mine } = answer;
  const shown = desk.fresh && mine ? mine : answer.seals[0];
  const words = {
    day: dayText(shown.time, language),
    time: timeText(shown.time, language),
    block: numberText(shown.block, language),
  };
  const url = desk.network
    ? certificateUrl(desk.network.contract, fingerprint)
    : null;
  // Whoever left while the seal was on its way comes back by choosing the photo
  // again, and may still have no copy that fits it.
  const keeps = desk.fresh || (mine !== null && isPhoto(file));
  return (
    <>
      <Text>
        {desk.fresh ? (
          t("yourSeal", words)
        ) : (
          <>
            {t("sealedText", words)}
            {/* A file from the list was not read again. */}
            {file.blob && <> {t("unchanged")}</>}
          </>
        )}
      </Text>
      {mine === null && desk.waits && <Text>{t("yourWay")}</Text>}
      <Actions>
        {mine === null && !desk.offers && !desk.waits && (
          <Button
            size="lg"
            onClick={() => {
              desk.offer();
            }}
          >
            {t("sealToo")}
          </Button>
        )}
        {keeps && file.blob && givesBack() && (
          <KeepFile desk={desk} blob={file.blob} />
        )}
        {url && (
          <Button
            asChild
            size="lg"
            variant={mine === null ? "outline" : "default"}
            className="max-sm:px-4"
          >
            <a href={url} target="_blank" rel="noopener noreferrer">
              {t("print")}
              <ExternalLink className="ml-2 h-4 w-4" aria-hidden="true" />
            </a>
          </Button>
        )}
        <Another desk={desk} />
      </Actions>
      <NotSaved desk={desk} />
      {mine === null && desk.offers && !desk.waits && <SealForm desk={desk} />}
    </>
  );
});

/** The transaction of a seal of this visit, on the explorer. */
const Transaction = observer(function Transaction() {
  const { qrlStore } = useStore();
  const { t } = useTranslation(["transfer", "common"]);
  const { txHash } = qrlStore.transactionStatus;
  const url =
    txHash && getExplorerTxUrl(txHash, qrlStore.qrlConnection.blockchain);
  if (!url) return null;
  return (
    <Button asChild size="lg" variant="outline">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t("transfer:viewTransaction", { hash: txHash })}
      >
        {t("common:explorer")}
        <ExternalLink className="ml-2 h-4 w-4" aria-hidden="true" />
      </a>
    </Button>
  );
});

/** A seal that is being signed, is on its way, or did not go through. */
const Sealing = observer(function Sealing({
  desk,
  stage,
}: {
  desk: ProofDesk;
  stage: Exclude<
    Stage,
    "empty" | "reading" | "asking" | "none" | "sealed" | "unknown"
  >;
}) {
  const { qrlStore } = useStore();
  const { t } = useTranslation("proof");
  const { t: transfer } = useTranslation(["transfer", "common", "settings"]);
  const { error, receipt } = qrlStore.transactionStatus;
  // Of a seal from the list, the wallet does not know the transaction.
  const transaction = desk.sealing !== null && <Transaction />;
  const back = (
    <Button
      size="lg"
      variant="outline"
      onClick={() => {
        desk.back();
      }}
    >
      {t("backToFile")}
    </Button>
  );
  switch (stage) {
    case "preparing":
      return <Text>{transfer("transfer:preparing")}</Text>;
    case "approve":
      return (
        <>
          <Text>
            {desk.signer === "desktop"
              ? transfer("transfer:approveDesktop")
              : desk.signer === "mobile"
                ? transfer("transfer:approveMobile")
                : transfer("transfer:approveExtension")}
          </Text>
          <Actions>{back}</Actions>
          <p className="mt-4 text-pretty text-sm text-muted-foreground">
            {transfer("transfer:checkSigner")}
          </p>
        </>
      );
    case "way":
      return (
        <>
          <Text>{t("wayText")}</Text>
          <Actions>
            {transaction}
            <Another desk={desk} />
          </Actions>
        </>
      );
    case "late":
      return (
        <>
          <Text>{t("lateText")}</Text>
          <Actions>
            {transaction}
            <Button
              size="lg"
              variant="outline"
              onClick={() => {
                desk.again();
              }}
            >
              {t("again")}
            </Button>
            <Another desk={desk} />
          </Actions>
        </>
      );
    case "unread":
      return (
        <>
          <Text>{t("unreadText")}</Text>
          <Actions>
            <Button
              size="lg"
              disabled={desk.looking}
              onClick={() => {
                void desk.confirm();
              }}
            >
              {t("tryAgain")}
            </Button>
            {transaction}
          </Actions>
        </>
      );
    case "stopped":
      return (
        <>
          <Text>
            {receipt === null ? transferMessage(error, transfer) : t("refused")}
          </Text>
          <Actions>
            {back}
            {transaction}
          </Actions>
        </>
      );
  }
});

function useHeadline(desk: ProofDesk): ReactNode {
  const { t, i18n } = useTranslation("proof");
  const { t: transfer } = useTranslation("transfer");
  const { qrlStore } = useStore();
  const { stage } = desk;
  const answer = desk.desk.step === "known" ? desk.desk.answer : null;
  switch (stage) {
    case "empty":
    case "reading":
      return t("reading");
    case "asking":
      return t("asking");
    case "unknown":
      return t("unknown");
    case "none":
      return t("none");
    case "sealed":
      return desk.fresh || answer?.kind !== "sealed" ? (
        t("sealed")
      ) : (
        <Trans
          t={t}
          i18nKey="sealedOnDay"
          values={{ day: dayText(answer.seals[0].time, i18n.language) }}
          components={{ day: <span className="inline-block" /> }}
        />
      );
    case "preparing":
      return transfer("preparingTitle");
    case "approve":
      return transfer("waitingApproval");
    case "way":
    case "late":
      return t("onItsWay");
    case "unread":
      return t("unread");
    case "stopped":
      return qrlStore.transactionStatus.state === "rejected"
        ? t("notApproved")
        : transfer("failed");
  }
}

const draftOf = (stage: Stage): Draft => {
  switch (stage) {
    case "way":
    case "late":
      return "way";
    case "reading":
    case "asking":
    case "unknown":
    case "unread":
      return "unchecked";
    default:
      return "ready";
  }
};

const SHOWN = 5;

/** Who sealed the file, with the full addresses. */
const Seals = observer(function Seals({
  seals,
  count,
}: {
  seals: readonly Seal[];
  count: number;
}) {
  const { qrlStore } = useStore();
  const { t, i18n } = useTranslation("proof");
  const [shown, setShown] = useState(SHOWN);
  const { blockchain } = qrlStore.qrlConnection;
  return (
    <Card className="mt-12">
      <CardContent className="pb-2 pt-5">
        <h2 className="text-lg font-semibold">{t("seals", { count })}</h2>
        <ol className="mt-1 divide-y divide-border">
          {seals.slice(0, shown).map(({ by, time }) => (
            <li
              key={by}
              className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3"
            >
              <QrlAddress
                address={by}
                revealable
                copyable
                href={getExplorerAddressUrl(by, blockchain) || undefined}
              />
              <span className="text-sm text-muted-foreground">
                {ownsAddress(qrlStore, by) && <>{t("you")}, </>}
                {whenText(time, i18n.language)}
              </span>
            </li>
          ))}
        </ol>
        {seals.length > shown && (
          <Button
            variant="ghost"
            className="mb-2 mt-1"
            onClick={() => {
              setShown(seals.length);
            }}
          >
            {t("showMore")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
});

/** A file that was chosen: what the chain says about it, beside its certificate. */
export const ProofFile = observer(function ProofFile({
  desk,
}: {
  desk: ProofDesk;
}) {
  const { qrlStore } = useStore();
  const { t } = useTranslation("proof");
  const { t: common } = useTranslation("common");
  const headline = useHeadline(desk);
  const title = useRef<HTMLHeadingElement>(null);
  const { stage, desk: lies } = desk;
  const file = lies.step === "empty" ? null : lies.file;

  // Another file is another page, also for a keyboard and a screen reader.
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [file]);

  if (lies.step === "empty") return null;
  const answer = lies.step === "known" ? lies.answer : null;
  const sealed = stage === "sealed" && answer?.kind === "sealed" ? answer : null;
  const fingerprint = lies.step === "known" ? lies.fingerprint : null;
  return (
    <>
      <div
        className={cn(
          "grid gap-9 pt-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,27rem)] lg:gap-14 lg:pr-6",
          sealed && !desk.offers ? "items-center" : "items-start",
        )}
      >
        <div className="min-w-0">
          <div role="status">
            <h2
              ref={title}
              tabIndex={-1}
              className="text-balance text-3xl font-semibold leading-tight outline-none [overflow-wrap:anywhere] lg:text-4xl lg:leading-[1.08] xl:text-[2.6rem]"
            >
              {headline}
            </h2>
          </div>
          {stage === "empty" ? null : stage === "reading" ? (
            <>
              <Text>{t("readingText")}</Text>
              <p className="mt-6 font-numeric text-4xl font-semibold">
                {`${String(Math.floor((lies.step === "reading" ? lies.part : 1) * 100))}%`}
              </p>
            </>
          ) : stage === "asking" ? (
            <Text>{t("askingText")}</Text>
          ) : stage === "unknown" ? (
            <>
              <Text>{t("unknownText")}</Text>
              <Actions>
                <Button
                  size="lg"
                  onClick={() => {
                    void desk.check();
                  }}
                >
                  {t("tryAgain")}
                </Button>
                <Another desk={desk} />
              </Actions>
            </>
          ) : stage === "none" ? (
            <NoSeal desk={desk} file={lies.file} answer={answer} />
          ) : stage === "sealed" ? (
            sealed &&
            fingerprint !== null && (
              <IsSealed
                desk={desk}
                file={lies.file}
                fingerprint={fingerprint}
                answer={sealed}
              />
            )
          ) : (
            <Sealing desk={desk} stage={stage} />
          )}
        </div>
        <Certificate
          file={lies.file}
          fingerprint={fingerprint}
          answer={sealed}
          draft={draftOf(stage)}
          network={networkName(qrlStore.activeNetwork?.name ?? "", common)}
          landing={desk.fresh}
          owns={(address) => ownsAddress(qrlStore, address)}
          className={cn(
            // Beside the page's title, which is short in every language.
            "lg:-mt-[5.5rem]",
            // On a phone a sealed file shows its certificate first.
            sealed && !desk.offers && "max-lg:order-first",
          )}
        />
      </div>
      {sealed?.seals.some(({ by }) => !ownsAddress(qrlStore, by)) && (
        <Seals seals={sealed.seals} count={sealed.count} />
      )}
    </>
  );
});
