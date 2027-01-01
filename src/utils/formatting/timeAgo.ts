const MINUTE = 60_000;

/** A moment in the past as the reader says it, for example "3 hours ago". */
export function timeAgo(then: number, now: number, language: string): string {
  const format = new Intl.RelativeTimeFormat(language);
  const minutes = Math.max(1, Math.floor((now - then) / MINUTE));
  if (minutes < 60) return format.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return format.format(-hours, "hour");
  return format.format(-Math.floor(hours / 24), "day");
}
