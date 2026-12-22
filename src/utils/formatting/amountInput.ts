/**
 * Phone decimal keypads in comma locales offer only a comma, so one comma is
 * read as the decimal mark ("1,5" is 1.5) and surrounding spaces are dropped.
 * That includes three decimals after a zero: "0,001" cannot group thousands.
 * A comma that could group thousands ("1,000", "12,345,678") or that appears
 * next to a dot stays in the value, and validation refuses it.
 */
export function normalizeAmount(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.includes(",")) return trimmed;
  return /^(\d*,(\d{1,2}|\d{4,})|0*,\d{3})$/.test(trimmed)
    ? trimmed.replace(",", ".")
    : trimmed;
}

/** Whether numbers in this locale are written with a decimal comma. */
export function usesDecimalComma(locale: string | undefined): boolean {
  try {
    return new Intl.NumberFormat(locale)
      .formatToParts(1.5)
      .some((part) => part.type === "decimal" && part.value === ",");
  } catch {
    return false;
  }
}

/**
 * Show a comma as a dot at the moment it is typed, where a comma is the
 * decimal mark. Such a keypad has no dot, so without this "1,234" could not be
 * entered at all. Only a single typed comma counts: pasted text keeps its
 * commas, because "1,000" copied from elsewhere may mean a thousand.
 */
export function dotForTypedComma(
  previous: string,
  next: string,
  decimalComma: boolean,
): string {
  if (!decimalComma || next.includes(".") || next.split(",").length !== 2) return next;
  return next.replace(",", "") === previous ? next.replace(",", ".") : next;
}
