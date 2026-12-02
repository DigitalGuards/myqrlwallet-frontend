import { useCallback, useEffect, useRef, useState } from "react";

/**
 * How long an approval or connection dialog ignores Approve and Connect after
 * it is shown, and again after the page becomes visible or the window gets
 * focus. A request promoted from the queue appears under the finger that
 * answered the one before it, so a second tap in this window belongs to the
 * previous dialog. The owner may change the length after a first look.
 */
export const APPROVAL_ARMING_MS = 1000;

/**
 * Dispatched on `window` when the phone app lifts its lock cover or hands the
 * wallet its PIN. While the app is locked the page keeps running under an
 * opaque native cover and sees no `visibilitychange` or `focus`, so the bridge
 * sends this signal to start the window again.
 */
export const APPROVAL_REARM_EVENT = "qrl-wallet:approval-rearm";

/**
 * Dispatched on `window` when the phone app locks. An approval dialog empties
 * its PIN field on it: with the app's own "PIN at every approval" switch on the
 * app never hands over a PIN, so nothing else would clear digits typed before
 * the lock.
 */
export const APPROVAL_LOCK_EVENT = "qrl-wallet:approval-lock";

/** Tells every open approval dialog that the app locked. */
export function notifyApprovalLocked(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(APPROVAL_LOCK_EVENT));
}

/** Starts the window again in every open dialog. */
export function rearmApprovalWindow(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(APPROVAL_REARM_EVENT));
}

/**
 * `armed` turns true once the window has passed without the page being hidden
 * in between. `isArmed` reads the same state without waiting for a render, for
 * the handler that must refuse a tap that raced the state update. `rearm`
 * starts the window again on demand, for what Approve was waiting for.
 */
export function useArmingWindow(ms: number = APPROVAL_ARMING_MS): {
  armed: boolean;
  isArmed: () => boolean;
  rearm: () => void;
} {
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const armRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      armedRef.current = false;
      setArmed(false);
      clearTimeout(timer);
      timer = setTimeout(() => {
        armedRef.current = true;
        setArmed(true);
      }, ms);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") arm();
    };
    armRef.current = arm;
    arm();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", arm);
    window.addEventListener(APPROVAL_REARM_EVENT, arm);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", arm);
      window.removeEventListener(APPROVAL_REARM_EVENT, arm);
    };
  }, [ms]);
  const isArmed = useCallback(() => armedRef.current, []);
  const rearm = useCallback(() => { armRef.current(); }, []);
  return { armed, isArmed, rearm };
}
