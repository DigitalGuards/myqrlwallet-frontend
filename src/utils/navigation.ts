/**
 * Navigation utilities with native app awareness
 */

import type { NavigateFunction } from "react-router";
import {
  isInNativeApp,
  openNativeDApps,
  openNativeSettings,
} from "@/utils/nativeApp";
import { ROUTES } from "@/router/router";

/**
 * Mobile Settings opens the native screen. Web and desktop Settings use
 * the renderer route, which selects the settings view for that platform.
 * The connected dApps open on the app's own screen when it has one: that list
 * also holds the earlier connections.
 */
export const navigateTo = (url: string, navigate: NavigateFunction): void => {
  if (url === ROUTES.SETTINGS && isInNativeApp()) {
    openNativeSettings();
  } else if (url !== ROUTES.DAPP_SESSIONS || !openNativeDApps()) {
    void navigate(url);
  }
};
