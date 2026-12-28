import { networkName } from "@/i18n/networkName";
import { useTranslation } from "react-i18next";
import { useStore } from "../../../../../stores/store";
import { observer } from "mobx-react-lite";
import { AVAILABLE_NETWORKS, IS_V3_PROFILE } from "@/config";
import { MAINNET_V3_ID } from "@/config/deploymentProfile";
import { SettingsRow } from "../SettingsList";
import { stringValue } from "@/utils/guards";
import { logger } from "@/utils/log";

const isMainnet = (id: string) => id === "MAIN_NET" || id === MAINNET_V3_ID;

/** Network row: a plain name when the build lists one network, else a choice. */
export const NetworkSettings = observer(() => {
  const { t } = useTranslation(["settings", "common"]);
  const { t: common } = useTranslation("common");
  const { qrlStore } = useStore();
  const { blockchain, isLoading } = qrlStore.qrlConnection;
  const networks = [...AVAILABLE_NETWORKS]
    .sort(
      (left, right) =>
        Number(isMainnet(right.id)) - Number(isMainnet(left.id)),
    )
    .map(({ id, name }) => ({
      id,
      label: IS_V3_PROFILE
        ? networkName(name, common)
        : id === "MAIN_NET"
          ? t("common:mainnet")
          : t("common:testnet"),
    }));

  if (networks.length <= 1) {
    return (
      <SettingsRow
        title={t("settings:network")}
        right={
          <span className="shrink-0 text-sm text-muted-foreground">
            {networks[0]?.label}
          </span>
        }
      />
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3 py-3">
      <label
        htmlFor="wallet-network"
        className="min-w-0 flex-1 text-sm font-medium"
      >
        {t("settings:network")}
      </label>
      <select
        id="wallet-network"
        className="h-9 max-w-full rounded-md border border-input bg-background px-2 text-sm"
        value={stringValue(blockchain)}
        disabled={isLoading}
        onChange={(event) => {
          void Promise.resolve(
            qrlStore.selectBlockchain(event.target.value),
          ).catch((error: unknown) => {
            logger.error("Failed to select network:", error);
          });
        }}
      >
        {networks.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
});
