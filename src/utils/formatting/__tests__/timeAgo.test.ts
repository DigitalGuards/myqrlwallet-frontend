import { describe, expect, it } from "@jest/globals";
import { timeAgo } from "../timeAgo";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const now = 1_800_000_000_000;

describe("timeAgo", () => {
  it.each([
    [0, "1 minute ago"],
    // A device clock that was set back.
    [-HOUR, "1 minute ago"],
    [59 * MINUTE + 59_000, "59 minutes ago"],
    [HOUR, "1 hour ago"],
    [24 * HOUR - 1, "23 hours ago"],
    [47 * HOUR, "47 hours ago"],
    [48 * HOUR, "2 days ago"],
  ])("%i ms ago reads %s", (ago, words) => {
    expect(timeAgo(now - ago, now, "en")).toBe(words);
  });

  it.each([
    ["de", "vor 3 Stunden"],
    ["es", "hace 3 horas"],
    ["ru", "3 часа назад"],
    ["zh-CN", "3小时前"],
  ])("speaks %s", (language, words) => {
    expect(timeAgo(now - 3 * HOUR, now, language)).toBe(words);
  });
});
