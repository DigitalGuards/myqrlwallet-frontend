import { Loader } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AccountPendingState } from "@/stores/qrlStore";
import ConnectionFailed from "../Home/ConnectionFailed/ConnectionFailed";

/**
 * Stands where a page would say that there is no account, for as long as that
 * is not certain (`qrlStore.accountPending`): a spinner while the wallet is
 * being read, the card with Retry when the network did not answer.
 */
export function AccountPending({ state }: { state: AccountPendingState }) {
  const { t } = useTranslation(["common"]);
  if (state === "unreachable") return <ConnectionFailed />;
  return (
    <div role="status">
      <Loader
        aria-hidden="true"
        className="animate-spin text-foreground"
        size={32}
      />
      <span className="sr-only">{t("common:loading")}</span>
    </div>
  );
}
