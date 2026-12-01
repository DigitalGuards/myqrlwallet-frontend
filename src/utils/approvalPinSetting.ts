import { profileStorageKey } from "@/config/runtimeProfile";

/**
 * "Ask for my PIN at every approval", a per-device wallet setting. Off by
 * default. When on, a dApp approval that signs always needs the PIN typed in
 * the approval dialog, even when the phone app has handed the wallet its PIN
 * after Device Login.
 *
 * Only the Settings screen writes it (`saveAskPinAtApproval`). It lives under
 * its own key, outside the wallet settings object that bridge messages merge
 * into, and outside the browser's six-hour expiry for stored values: a
 * security setting must not lapse by itself. Anything but a stored `true`
 * reads as off.
 */
export const ASK_PIN_STORAGE_KEY = profileStorageKey("ASK_PIN_AT_APPROVAL");

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** The saved choice, read from storage every time so a signing tap sees the current value. */
export function readAskPinAtApproval(): boolean {
  try {
    const raw = localStorage.getItem(ASK_PIN_STORAGE_KEY);
    if (raw === null) return false;
    const value: unknown = JSON.parse(raw);
    return value === true;
  } catch {
    return false;
  }
}

/** Persists the choice. Returns false when storage refused the write. */
export function saveAskPinAtApproval(enabled: boolean): boolean {
  try {
    if (enabled) localStorage.setItem(ASK_PIN_STORAGE_KEY, "true");
    else localStorage.removeItem(ASK_PIN_STORAGE_KEY);
  } catch {
    return false;
  }
  notify();
  return true;
}

export function subscribeAskPinAtApproval(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === ASK_PIN_STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}
