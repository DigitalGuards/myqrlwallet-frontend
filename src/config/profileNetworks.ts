import { QRL_PROVIDER } from "@/config";
import { V3_NETWORK_IDS } from "@/config/deploymentProfile";
import { IS_V3_PROFILE } from "@/config/runtimeProfile";

/** Every network whose accounts belong to the running build's profile. */
export const profileNetworks = (): string[] =>
  IS_V3_PROFILE
    ? [...V3_NETWORK_IDS]
    : Object.keys(QRL_PROVIDER).filter((id) => !V3_NETWORK_IDS.includes(id));
