import { useSyncExternalStore } from "react";
import {
  readAskPinAtApproval,
  subscribeAskPinAtApproval,
} from "@/utils/approvalPinSetting";

/** The "Ask for my PIN at every approval" setting; re-renders when it changes. */
export function useAskPinAtApproval(): boolean {
  return useSyncExternalStore(subscribeAskPinAtApproval, readAskPinAtApproval);
}
