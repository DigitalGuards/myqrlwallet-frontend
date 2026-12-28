/**
 * Dates, sizes and numbers of the Proof page. Every time is UTC and says so:
 * two people who look at the same seal have to read the same date.
 */

/** English dates as on the certificate of the website: 26 December 2026. */
const localeOf = (language: string): string =>
  language === "en" ? "en-GB" : language;

export function dayText(seconds: number, language: string): string {
  return new Intl.DateTimeFormat(localeOf(language), {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(seconds * 1000);
}

export function timeText(seconds: number, language: string): string {
  const time = new Intl.DateTimeFormat(localeOf(language), {
    timeStyle: "short",
    timeZone: "UTC",
  }).format(seconds * 1000);
  return `${time} UTC`;
}

/** Day and time in one, for lists. */
export function whenText(seconds: number, language: string): string {
  const when = new Intl.DateTimeFormat(localeOf(language), {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(seconds * 1000);
  return `${when} UTC`;
}

export function numberText(value: number, language: string): string {
  return new Intl.NumberFormat(language).format(value);
}

const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

export function sizeText(bytes: number, language: string): string {
  let value = bytes;
  let step = 0;
  while (value >= 999.5 && step < UNITS.length - 1) {
    value /= 1000;
    step += 1;
  }
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: UNITS[step] ?? "byte",
    unitDisplay: step === 0 ? "long" : "short",
    maximumFractionDigits: value < 10 ? 1 : 0,
  }).format(value);
}

/** Four characters at a time, as people read long numbers. */
export const groupsOf = (hex: string): string[] => hex.match(/.{1,4}/g) ?? [];
