import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { QrlMark } from "@/components/Core/Header/MyQRLWalletLogo/QrlMark";
import { CompactAddressText } from "@/components/UI/QrlAddress";
import { cn } from "@/utils/cn";
import type { Seal } from "@/utils/proof/calls";
import type { Answer } from "@/utils/proof/lookup";
import { Guilloche } from "./Guilloche";
import {
  dayText,
  groupsOf,
  numberText,
  sizeText,
  timeText,
  whenText,
} from "./proofText";
import { SealPlace, WaxSeal } from "./WaxSeal";

/** What the sheet says as long as it has no seal. */
export type Draft = "ready" | "way" | "unchecked";

/** A fingerprint that is still being taken. */
const BLANK = "\u00b7".repeat(128);

function Row({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="border-t border-[hsl(210_30%_85%)] py-2.5">
      <dt className="flex flex-wrap justify-between gap-x-4 text-sm text-[hsl(218_18%_32%)]">
        {title}
        {note && <span>{note}</span>}
      </dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

/** The first seal, and the one of this wallet or else the second. */
function namedSeals(
  seals: readonly [Seal, ...Seal[]],
  mine: Seal | null,
): readonly Seal[] {
  const [first, second] = seals;
  const other = mine && mine.by !== first.by ? mine : second;
  return other ? [first, other] : [first];
}

/**
 * White paper in both themes. Without a seal it is a draft with an empty place
 * for the wax.
 */
export function Certificate({
  file,
  fingerprint,
  answer,
  draft,
  network,
  landing,
  owns,
  className,
}: {
  file: { name: string; size: number };
  fingerprint: string | null;
  answer: Extract<Answer, { kind: "sealed" }> | null;
  draft: Draft;
  network: string;
  /** Drops the wax on the paper: for a seal that has just been made. */
  landing: boolean;
  /** True for an address of this wallet. */
  owns: (address: string) => boolean;
  className?: string;
}) {
  const { t, i18n } = useTranslation("proof");
  const { language } = i18n;
  const first = answer?.seals[0];
  const named = answer ? namedSeals(answer.seals, answer.mine) : [];
  const more = (answer?.count ?? 0) - named.length;
  const [title, text] =
    draft === "ready"
      ? [t("draftReady"), t("draftReadyText")]
      : draft === "way"
        ? [t("draftWay"), t("draftWayText")]
        : [t("draftUnchecked"), t("draftUncheckedText")];
  return (
    <div className={cn("relative mx-auto w-full max-w-[27rem]", className)}>
      <div className="relative overflow-hidden rounded-md bg-[hsl(210_40%_99%)] text-[hsl(222_47%_10%)] shadow-[0_30px_60px_-24px_hsl(222_60%_4%/0.55),0_1px_3px_hsl(222_50%_10%/0.18)]">
        <Guilloche
          at={[330, 470]}
          className="absolute inset-0 h-full w-full text-[hsl(203_92%_40%/0.3)]"
        />
        <div className="relative bg-[linear-gradient(100deg,hsl(210_40%_99%)_34%,transparent_96%)] px-6 pb-24 pt-7 sm:px-9 sm:pt-9">
          <p className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[hsl(218_18%_32%)]">
            <QrlMark className="h-5 w-5 text-[hsl(206_90%_36%)]" />
            <b className="font-display text-base font-semibold tracking-tight text-[hsl(222_47%_10%)]">
              MyQRLProof
            </b>
            <span className="ml-auto">{t("tagline")}</span>
          </p>
          <p className="text-balance font-display text-[1.7rem] font-semibold leading-[1.12] tracking-tight sm:text-[2rem]">
            {first ? (
              <>
                {t("sealedOn")}
                <span className="block text-balance">
                  {dayText(first.time, language)}
                </span>
              </>
            ) : (
              title
            )}
          </p>
          <p className="mt-2 text-[hsl(218_18%_32%)]">
            {first
              ? t("timeAndBlock", {
                  time: timeText(first.time, language),
                  block: numberText(first.block, language),
                })
              : text}
          </p>
          <dl className="mt-5">
            <Row title={t("file")} note={t("nameNote")}>
              <span className="[overflow-wrap:anywhere]">
                <b className="font-semibold">{file.name}</b>,{" "}
                <span className="whitespace-nowrap">
                  {sizeText(file.size, language)}
                </span>
              </span>
            </Row>
            {named.length > 0 && (
              <Row title={t("sealedBy")}>
                <ul className="space-y-1.5">
                  {named.map(({ by, time }, i) => (
                    <li key={by} className="text-[min(0.8rem,3vw)]">
                      <CompactAddressText address={by} />
                      {(i > 0 || owns(by)) && (
                        <span className="block text-sm text-[hsl(218_18%_32%)]">
                          {owns(by) && t("you")}
                          {i > 0 && owns(by) && ", "}
                          {i > 0 && whenText(time, language)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {more > 0 && (
                  <span className="mt-1 block text-sm text-[hsl(218_18%_32%)]">
                    {t("more", { number: numberText(more, language) })}
                  </span>
                )}
              </Row>
            )}
            <Row title={t("fingerprint")} note="SHA-512">
              <span
                aria-hidden={fingerprint === null || undefined}
                className={cn(
                  "mt-1 grid w-fit grid-cols-8 gap-x-[0.55em] font-mono text-[min(0.78rem,2.95vw)] font-medium leading-[1.65] tracking-tight",
                  fingerprint === null && "text-[hsl(218_18%_60%)]",
                )}
              >
                {groupsOf(fingerprint ?? BLANK).map((group, i) => (
                  <span key={`${String(i)}${group}`}>{group}</span>
                ))}
              </span>
            </Row>
            <Row title={t("network")}>
              {/* The seal covers the other end of this row. */}
              <span className="block max-w-[58%]">{network}</span>
            </Row>
          </dl>
        </div>
      </div>
      {first ? (
        <WaxSeal
          className={cn(
            "absolute -bottom-5 -right-3 w-[36%] drop-shadow-[0_9px_10px_hsl(16_80%_14%/0.4)] sm:-right-6",
            landing && "seal-lands",
          )}
        />
      ) : (
        <SealPlace className="absolute bottom-3 right-3 w-[27%]" />
      )}
    </div>
  );
}
