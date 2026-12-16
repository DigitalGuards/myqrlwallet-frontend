/**
 * Where the Show full button may show its visible word. The chip keeps the
 * address on one line only while the screen is at least about 283px plus the
 * word's own width (text-xs), so a longer word hides on wider phones. Below
 * the tier only the icon shows (display: none, so no hidden text spills out
 * of the button); the button's aria-label keeps its name.
 *
 * Measured in the phone app's build: English "Show full" (9 characters) fits
 * from 335px, Spanish "Mostrar todo" (12) from about 360px, German and
 * Russian (18 to 20) from about 410px.
 */
export function showFullLabelClass(label: string): string {
  if (label.length <= 9) return "max-[340px]:hidden";
  if (label.length <= 12) return "max-[380px]:hidden";
  return "max-[420px]:hidden";
}
