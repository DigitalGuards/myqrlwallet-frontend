import { observer } from "mobx-react-lite";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/UI/Button";
import { Card, CardContent } from "@/components/UI/Card";
import { isPinnedMainnet } from "@/config/deploymentProfile";
import { useStore } from "@/stores/store";
import { cn } from "@/utils/cn";
import { isInNativeApp } from "@/utils/nativeApp";
import { FilePicker } from "./FilePicker";
import { Guilloche } from "./Guilloche";
import type { ProofDesk } from "./proofDesk";
import { SealedList } from "./SealedList";
import { WaxSeal } from "./WaxSeal";

/** The place for a file. A mouse can drop one, a finger can only choose one. */
function FileField({ desk, over }: { desk: ProofDesk; over: boolean }) {
  const { t } = useTranslation("proof");
  return (
    <Card className="relative overflow-hidden">
      <Guilloche
        at={[227, 300]}
        scale={0.98}
        className="absolute inset-0 h-full w-full text-primary opacity-25"
      />
      <FilePicker
        onFiles={(files) => {
          void desk.take(files);
        }}
        className={cn(
          "relative m-4 flex min-h-[21rem] flex-col items-center justify-center border-2 border-dashed bg-[radial-gradient(closest-side,hsl(var(--card))_52%,transparent)] p-6 text-center transition-colors",
          over
            ? "border-primary bg-primary/10"
            : "border-primary/45 hover:border-primary/80",
        )}
      >
        <WaxSeal className="mb-4 w-28 drop-shadow-[0_8px_10px_hsl(16_80%_14%/0.4)]" />
        {over ? (
          <span className="text-balance text-2xl font-semibold">
            {t("letGo")}
          </span>
        ) : (
          <>
            <span className="text-balance text-2xl font-semibold">
              <span className="pointer-coarse:hidden">{t("dropTitle")}</span>
              <span className="hidden pointer-coarse:inline">
                {t("tapTitle")}
              </span>
            </span>
            {/* The phone app opens the files of the device, and no photo library. */}
            {!isInNativeApp() && (
              <span className="mt-1 text-balance text-muted-foreground">
                <span className="pointer-coarse:hidden">{t("dropHint")}</span>
                <span className="hidden pointer-coarse:inline">
                  {t("tapHint")}
                </span>
              </span>
            )}
            <Button asChild size="lg" className="mt-5">
              <span>{t("choose")}</span>
            </Button>
          </>
        )}
      </FilePicker>
    </Card>
  );
}

const Problem = observer(function Problem({ desk }: { desk: ProofDesk }) {
  const { t } = useTranslation("proof");
  const problem = desk.desk.step === "empty" ? desk.desk.problem : null;
  if (problem === null) return null;
  return (
    <p
      role="alert"
      className="mb-4 rounded-md border border-destructive px-4 py-3 text-pretty"
    >
      {problem === "several"
        ? t("several")
        : problem === "empty"
          ? t("empty")
          : t("unreadable")}
    </p>
  );
});

export const ProofStart = observer(function ProofStart({
  desk,
  over,
}: {
  desk: ProofDesk;
  over: boolean;
}) {
  const { qrlStore } = useStore();
  const { t } = useTranslation("proof");
  const facts = [
    [t("private"), t("privateText")],
    [t("easy"), t("easyText")],
    [t("feeOnly"), t("feeOnlyText")],
  ] as const;
  return (
    <>
      <Problem desk={desk} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,21rem)]">
        <FileField desk={desk} over={over} />
        <Card>
          <CardContent className="flex h-full flex-col justify-between gap-5 pt-6">
            <dl className="divide-y divide-border">
              {facts.map(([fact, text]) => (
                <div key={fact} className="py-3 first:pt-0">
                  <dt className="font-semibold">{fact}</dt>
                  <dd className="mt-0.5 text-pretty text-muted-foreground">
                    {text}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-pretty text-sm text-muted-foreground">
              {t("limits")}
              {!isPinnedMainnet(qrlStore.activeNetwork) && (
                <> {t("testNetwork")}</>
              )}
            </p>
          </CardContent>
        </Card>
      </div>
      <SealedList
        files={desk.files}
        onOpen={(file) => {
          desk.open(file);
        }}
      />
    </>
  );
});
