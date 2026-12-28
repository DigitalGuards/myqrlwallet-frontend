/**
 * Phone decimal keypads in comma locales offer only a comma, so one comma is
 * read as the decimal mark ("1,5" is 1.5) and surrounding spaces are dropped.
 * That includes three decimals after a single zero: "0,001" is never grouped.
 * A comma that could group thousands ("1,000", "12,345,678") or that appears
 * next to a dot stays in the value, and validation refuses it.
 */
export function normalizeAmount(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.includes(",")) return trimmed;
  return /^(\d*,(\d{1,2}|\d{4,})|0,\d{3})$/.test(trimmed)
    ? trimmed.replace(",", ".")
    : trimmed;
}

/**
 * Whether a typed comma means a decimal mark on this device: the language
 * writes numbers that way, or it is an iPhone. Its decimal keypad has one
 * separator key, set by the region and not by the language, so a comma on it
 * is always the decimal mark. An iPad has both keys, so there the language
 * decides: "1,000" typed in English stays a thousand and is refused.
 */
export function typesDecimalComma(locale: string, iPhone: boolean): boolean {
  if (iPhone) return true;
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
 * entered at all. Only one comma typed at the end counts. Pasted text and a
 * comma placed inside a finished number ("1000" to "1,000") keep it, because
 * those may mean a thousand, and validation refuses them.
 */
export function dotForTypedComma(
  previous: string,
  next: string,
  decimalComma: boolean,
): string {
  if (!decimalComma || /[.,]/.test(previous)) return next;
  return next === `${previous},` ? `${previous}.` : next;
}
