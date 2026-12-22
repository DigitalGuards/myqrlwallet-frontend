import { describe, expect, it } from "@jest/globals";
import {
  dotForTypedComma,
  normalizeAmount,
  usesDecimalComma,
} from "../amountInput";

/** The value after each key, the way the send field keeps it. */
function type(keys: string, decimalComma: boolean): string {
  return Array.from(keys).reduce(
    (value, key) => dotForTypedComma(value, value + key, decimalComma),
    "",
  );
}

describe("normalizeAmount", () => {
  it.each([
    ["0,001", "0.001"],
    ["0,000", "0.000"],
    ["00,125", "00.125"],
    [",125", ".125"],
    ["0,0003", "0.0003"],
    ["1,5", "1.5"],
    [" 2.5 ", "2.5"],
  ])("reads %j as %j", (text, amount) => {
    expect(normalizeAmount(text)).toBe(amount);
  });

  it.each(["1,000", "10,500", "12,345,678", "0,001,000", "1,000.5", "0,001.5"])(
    "leaves %j for validation to refuse",
    (text) => {
      expect(normalizeAmount(text)).toBe(text);
    },
  );
});

describe("dotForTypedComma", () => {
  it("lets a comma keypad enter three decimals", () => {
    expect(type("1,234", true)).toBe("1.234");
    expect(type("0,0003", true)).toBe("0.0003");
  });

  it("keeps a typed comma where a dot is the decimal mark", () => {
    expect(type("1,234", false)).toBe("1,234");
  });

  it("handles a comma typed in the middle of a number", () => {
    expect(dotForTypedComma("1234", "1,234", true)).toBe("1.234");
  });

  it("keeps pasted text and a second separator as they are", () => {
    expect(dotForTypedComma("", "1,000", true)).toBe("1,000");
    expect(dotForTypedComma("5", "1,000", true)).toBe("1,000");
    expect(dotForTypedComma("1.5", "1.5,", true)).toBe("1.5,");
    expect(dotForTypedComma("1,000", "1,000,", true)).toBe("1,000,");
  });
});

describe("usesDecimalComma", () => {
  it.each([
    ["nl-NL", true],
    ["de-DE", true],
    ["ru", true],
    ["en-US", false],
    ["zh-CN", false],
    ["not a locale", false],
  ])("%s: %s", (locale, expected) => {
    expect(usesDecimalComma(locale)).toBe(expected);
  });
});
