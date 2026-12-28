import { describe, expect, it } from "@jest/globals";
import {
  dotForTypedComma,
  normalizeAmount,
  typesDecimalComma,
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
    ["0,0003", "0.0003"],
    ["1,5", "1.5"],
    [" 2.5 ", "2.5"],
  ])("reads %j as %j", (text, amount) => {
    expect(normalizeAmount(text)).toBe(amount);
  });

  it.each(["1,000", "10,500", "12,345,678", "0,001,000", "1,000.5", "0,001.5", ",500", "00,125"])(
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

  it("never turns a finished number into a smaller one", () => {
    // The caret goes back into "1000" to group it: that means a thousand.
    expect(dotForTypedComma("1000", "1,000", true)).toBe("1,000");
    expect(normalizeAmount(dotForTypedComma("1000", "1,000", true))).toBe("1,000");
  });

  it("keeps pasted text and a second separator as they are", () => {
    expect(dotForTypedComma("", "1,000", true)).toBe("1,000");
    expect(dotForTypedComma("5", "1,000", true)).toBe("1,000");
    expect(dotForTypedComma("1.5", "1.5,", true)).toBe("1.5,");
    expect(dotForTypedComma("1,000", "1,000,", true)).toBe("1,000,");
  });
});

describe("typesDecimalComma", () => {
  it("never reads a thousand typed in English on an iPad as one", () => {
    const typed = type("1,000", typesDecimalComma("en-US", false));
    expect(typed).toBe("1,000");
    expect(normalizeAmount(typed)).toBe("1,000");
  });

  it.each([
    ["nl-NL", false, true],
    ["de-DE", false, true],
    ["ru", false, true],
    ["en-US", false, false],
    ["zh-CN", false, false],
    ["not a locale", false, false],
    // English as the language, the Netherlands as the region.
    ["en-US", true, true],
  ])("%s, iPhone %s: %s", (locale, iPhone, expected) => {
    expect(typesDecimalComma(locale, iPhone)).toBe(expected);
  });
});
