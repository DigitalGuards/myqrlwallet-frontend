/**
 * Whether the phone app is in front, as the app last reported it (`APP_STATE`).
 * Before any report, and in a plain browser where none ever comes, the page
 * counts as in front. Read by the approval dialog to decide whether its PIN
 * field may take the focus by itself.
 */
let nativeAppInFront = true;

export function setNativeAppInFront(inFront: boolean): void {
  nativeAppInFront = inFront;
}

export function isNativeAppInFront(): boolean {
  return nativeAppInFront;
}

/** Takes the focus out of a focused input, so no field waits for the user's return. */
export function blurFocusedInput(): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  )
    active.blur();
}
