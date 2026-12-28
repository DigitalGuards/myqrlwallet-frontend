import {
  dayText,
  groupsOf,
  numberText,
  sizeText,
  timeText,
  whenText,
} from "../proofText";

/** 26 December 2026, 22:20:52 UTC: the next day in most of Asia. */
const TIME = 1_798_323_652;

it.each([
  ["en", "26 December 2026", "26 December 2026 at 22:20 UTC"],
  ["de", "26. Dezember 2026", "26. Dezember 2026 um 22:20 UTC"],
  ["es", "26 de diciembre de 2026", "26 de diciembre de 2026 a las 22:20 UTC"],
  ["ru", "26 \u0434\u0435\u043a\u0430\u0431\u0440\u044f 2026 \u0433.", "26 \u0434\u0435\u043a\u0430\u0431\u0440\u044f 2026 \u0433. \u0432 22:20 UTC"],
  ["zh-CN", "2026\u5e7412\u670826\u65e5", "2026\u5e7412\u670826\u65e5 22:20 UTC"],
])("gives the time of a seal in UTC, in words of %s", (language, day, when) => {
  expect(dayText(TIME, language)).toBe(day);
  expect(whenText(TIME, language).replace(/\s/g, " ")).toBe(when);
  expect(timeText(TIME, language)).toBe("22:20 UTC");
});

it("writes sizes and block numbers the way the language does", () => {
  expect(sizeText(27, "en")).toBe("27 bytes");
  expect(sizeText(1_834_567, "en")).toBe("1.8 MB");
  expect(sizeText(1_834_567, "de").replace(/\s/g, " ")).toBe("1,8 MB");
  expect(numberText(21_826, "en")).toBe("21,826");
  expect(numberText(21_826, "de")).toBe("21.826");
});

it("cuts a fingerprint into groups of four", () => {
  const groups = groupsOf("0123456789abcdef".repeat(8));
  expect(groups).toHaveLength(32);
  expect(groups.slice(0, 4)).toEqual(["0123", "4567", "89ab", "cdef"]);
});
