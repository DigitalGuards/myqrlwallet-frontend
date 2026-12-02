/** @jest-environment jsdom */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  ASK_PIN_STORAGE_KEY,
  readAskPinAtApproval,
  saveAskPinAtApproval,
  subscribeAskPinAtApproval,
} from "../approvalPinSetting";

beforeEach(() => {
  localStorage.clear();
});

it("is off by default", () => {
  expect(readAskPinAtApproval()).toBe(false);
});

it("reads on only for a stored true", () => {
  expect(saveAskPinAtApproval(true)).toBe(true);
  expect(readAskPinAtApproval()).toBe(true);
  for (const raw of ["false", "1", '"true"', "{}", "null", "not json", ""]) {
    localStorage.setItem(ASK_PIN_STORAGE_KEY, raw);
    expect(readAskPinAtApproval()).toBe(false);
  }
});

it("turning it off removes the stored value and tells subscribers", () => {
  saveAskPinAtApproval(true);
  const listener = jest.fn();
  const stop = subscribeAskPinAtApproval(listener);
  saveAskPinAtApproval(false);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(ASK_PIN_STORAGE_KEY)).toBeNull();
  expect(readAskPinAtApproval()).toBe(false);
  stop();
  saveAskPinAtApproval(true);
  expect(listener).toHaveBeenCalledTimes(1);
});

it("does not expire like the browser's other stored values", () => {
  saveAskPinAtApproval(true);
  jest.useFakeTimers().setSystemTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
  try {
    expect(readAskPinAtApproval()).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

it("is written only by the Settings screen, never by a bridge or dApp message handler", () => {
  const writers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__") walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name) && fs.readFileSync(full, "utf8").includes("saveAskPinAtApproval")) {
        writers.push(path.relative("src", full));
      }
    }
  };
  walk("src");
  expect(writers.sort()).toEqual([
    "components/Core/Body/Settings/AskPinAtApprovalSetting.tsx",
    "utils/approvalPinSetting.ts",
  ]);
});
