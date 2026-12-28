import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/UI/Button";
import { Card, CardContent } from "@/components/UI/Card";
import { cn } from "@/utils/cn";
import type { SealedFile } from "@/utils/proof/sealedFiles";
import { whenText } from "./proofText";
import { WaxSeal } from "./WaxSeal";

const SHOWN = 8;

/** The files this browser knows a name for, the newest first. */
export function SealedList({
  files,
  onOpen,
}: {
  files: readonly SealedFile[];
  onOpen: (file: SealedFile) => void;
}) {
  const { t, i18n } = useTranslation("proof");
  const [shown, setShown] = useState(SHOWN);
  if (files.length === 0) return null;
  return (
    <Card className="mt-4">
      <CardContent className="pb-2 pt-5">
        <h2 className="text-lg font-semibold">{t("yours")}</h2>
        <ul className="mt-1 divide-y divide-border">
          {files.slice(0, shown).map((file) => (
            <li key={file.fingerprint}>
              <button
                type="button"
                className="group flex w-full cursor-pointer items-center gap-3.5 rounded-sm py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  onOpen(file);
                }}
              >
                <WaxSeal
                  small
                  className={cn(
                    "h-10 w-10 shrink-0",
                    file.seal === null && "opacity-45 grayscale",
                  )}
                />
                <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:justify-between sm:gap-4">
                  <span className="block truncate font-medium">
                    {file.name}
                  </span>
                  <span className="block shrink-0 text-sm text-muted-foreground">
                    {file.seal === null
                      ? t("onItsWay")
                      : whenText(file.seal.time, i18n.language)}
                  </span>
                </span>
                <ChevronRight
                  className="h-5 w-5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                  aria-hidden="true"
                />
              </button>
            </li>
          ))}
        </ul>
        {files.length > shown && (
          <Button
            variant="ghost"
            className="mb-2 mt-1"
            onClick={() => {
              setShown(files.length);
            }}
          >
            {t("showMore")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
