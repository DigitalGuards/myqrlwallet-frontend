import {
  isFingerprint,
  readCount,
  readMark,
  readSeals,
  sealCountData,
  sealData,
  sealOfData,
  sealsOfData,
} from "../calls";
import { CONTRACT, FP, NOW, page, word } from "@/test-utils/proof";

const A = CONTRACT.slice(1).toLowerCase();
const B = "ab".repeat(64);

it("makes the call data that web3 6.1.0 makes", () => {
  expect(sealData(FP)).toBe(`0xbbf8f8fe${FP}`);
  expect(sealCountData(FP)).toBe(`0x7aeb5b3b${FP}`);
  expect(sealOfData(FP, CONTRACT)).toBe(`0xb1efbe39${FP}${A}`);
  expect(sealsOfData(FP, 0, 100)).toBe(
    `0x01c0294f${FP}${word(0)}${word("64")}`,
  );
});

it.each(["", "0".repeat(128), FP.toUpperCase().replace("1", "A"), FP.slice(1), `0x${FP}`])(
  "never seals %p",
  (text) => {
    expect(isFingerprint(text)).toBe(false);
    expect(() => sealData(text)).toThrow("Not a fingerprint");
  },
);

it("reads the answers, with the checksum of every address", () => {
  expect(readCount(`0x${word(3)}`)).toBe(3);
  expect(readMark(`0x${word(0)}${word(0)}`)).toBeNull();
  expect(readMark(`0x${word(NOW)}${word(21_810)}`)).toEqual({
    time: NOW,
    block: 21_810,
  });
  expect(readSeals(page())).toEqual([]);
  const seals = readSeals(page([A, NOW, 7], [B, NOW + 60, 8]));
  expect(seals[0]).toEqual({ by: CONTRACT, time: NOW, block: 7 });
  expect(seals[1]).toMatchObject({ time: NOW + 60, block: 8 });
  expect(seals[1]?.by.toLowerCase()).toBe(`q${B}`);
});

it.each([
  "0x",
  null,
  undefined,
  {},
  "",
  `0x${word(64)}`,
  page([A, NOW, 7]).slice(0, -2),
  page([A, NOW, 7]).slice(0, -128),
  page([A, NOW, 7]) + word(1),
  page([A, 0, 7]),
  `0x${word(32)}${word(0)}`,
  `0x${word(64)}${word(101)}`,
  `0x${word(64)}${"f".repeat(128)}`,
])("refuses an odd list (%#)", (answer) => {
  expect(() => readSeals(answer)).toThrow();
});

it("refuses an odd count and an odd mark", () => {
  for (const answer of ["0x", null, `0x${word(1)}${word(1)}${word(1)}`]) {
    expect(() => readCount(answer)).toThrow();
    expect(() => readMark(answer)).toThrow();
  }
});
