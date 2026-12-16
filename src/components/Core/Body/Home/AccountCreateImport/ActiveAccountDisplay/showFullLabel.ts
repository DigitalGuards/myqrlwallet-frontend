/**
 * Where the Show full button may show its word. The chip keeps the address
 * on one line only while the screen is at least about 283px plus the word's
 * own width (text-xs), so a longer word hides on wider phones. Below the
 * tier only the icon shows; the word stays as screen reader text, so the
 * button keeps its name.
 *
 * Measured in the phone app's build: English "Show full" (9 characters) fits
 * from 335px, Spanish "Mostrar todo" (12) from about 360px, German and
 * Russian (18 to 20) from about 410px.
 */
export function showFullLabelClass(label: string): string {
  if (label.length <= 9) return "max-[340px]:sr-only";
  if (label.length <= 12) return "max-[380px]:sr-only";
  return "max-[420px]:sr-only";
}
