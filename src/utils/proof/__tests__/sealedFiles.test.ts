/** @jest-environment jsdom */
import { CONTRACT, FP, NOW } from "@/test-utils/proof";
import {
  clearSealedFiles,
  hasSealedFiles,
  keepSealedFilesOf,
  readSealedFiles,
  rememberSealedFile,
  settleSealedFile,
  type SealedFile,
} from "../sealedFiles";

const scope = {
  genesisHash: `0x${"ab".repeat(64)}`,
  contract: CONTRACT,
  account: `Q${"Cd".repeat(64)}`,
};
const file = (n: number, more: Partial<SealedFile> = {}): SealedFile => ({
  fingerprint: n.toString(16).padStart(128, "0"),
  name: `File ${n}.pdf`,
  size: n,
  asked: NOW * 1000,
  sent: false,
  seal: null,
  ...more,
});

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  jest.restoreAllMocks();
});

it("keeps the newest first, each file once, and at most 200", () => {
  expect(readSealedFiles(scope)).toEqual([]);
  for (let n = 1; n <= 205; n += 1) rememberSealedFile(scope, file(n));
  rememberSealedFile(scope, file(100, { sent: true }));
  const files = readSealedFiles(scope);
  expect(files).toHaveLength(200);
  expect(files[0]).toEqual(file(100, { sent: true }));
  expect(files.filter(({ name }) => name === "File 100.pdf")).toHaveLength(1);
});

it("settles one file and takes one out", () => {
  rememberSealedFile(scope, file(1));
  rememberSealedFile(scope, file(2));
  const seal = { time: NOW, block: 7 };
  settleSealedFile(scope, file(1).fingerprint, { seal });
  settleSealedFile(scope, file(2).fingerprint, null);
  settleSealedFile(scope, FP, { seal });
  expect(readSealedFiles(scope)).toEqual([file(1, { seal })]);
});

it("keeps accounts, contracts and chains apart, whatever the spelling", () => {
  rememberSealedFile(scope, file(1));
  expect(
    readSealedFiles({ ...scope, account: scope.account.replace("Q", "q") }),
  ).toHaveLength(1);
  for (const other of [
    { ...scope, account: `Q${"ef".repeat(64)}` },
    { ...scope, contract: `Q${"ef".repeat(64)}` },
    { ...scope, genesisHash: `0x${"ef".repeat(64)}` },
  ])
    expect(readSealedFiles(other)).toEqual([]);
});

it("leaves out what it cannot read", () => {
  rememberSealedFile(scope, file(1));
  const [key] = Object.keys(window.localStorage);
  if (key === undefined) throw new Error("Nothing was stored");
  const store = (value: string) => {
    window.localStorage.setItem(key, value);
  };
  store(JSON.stringify([{ name: "x" }, null, file(3), { ...file(4), seal: 1 }]));
  expect(readSealedFiles(scope)).toEqual([file(3)]);
  store("{");
  expect(readSealedFiles(scope)).toEqual([]);
  store('{"0":1}');
  expect(readSealedFiles(scope)).toEqual([]);
});

it("goes on without a list when the browser stores nothing", () => {
  jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  expect(() => {
    rememberSealedFile(scope, file(1));
  }).not.toThrow();
  expect(readSealedFiles(scope)).toEqual([]);
});

it("knows whether it keeps the name of a file, whoever sealed it", () => {
  window.localStorage.setItem("something-else", "stays");
  expect(hasSealedFiles()).toBe(false);
  rememberSealedFile({ ...scope, account: `Q${"ef".repeat(64)}` }, file(1));
  expect(hasSealedFiles()).toBe(true);
  settleSealedFile(
    { ...scope, account: `Q${"ef".repeat(64)}` },
    file(1).fingerprint,
    null,
  );
  expect(hasSealedFiles()).toBe(false);
  rememberSealedFile(scope, file(2));
  jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("SecurityError");
  });
  expect(hasSealedFiles()).toBe(false);
});

it("erases every list and nothing else", () => {
  rememberSealedFile(scope, file(1));
  rememberSealedFile({ ...scope, account: `Q${"ef".repeat(64)}` }, file(2));
  window.localStorage.setItem("something-else", "stays");
  clearSealedFiles();
  expect(Object.keys(window.localStorage)).toEqual(["something-else"]);
});

it("keeps the lists of the named accounts on every network, and no other", () => {
  const other = { ...scope, account: `Q${"ef".repeat(64)}` };
  const elsewhere = { ...scope, genesisHash: `0x${"ef".repeat(64)}` };
  const lists = [scope, elsewhere, other];
  for (const each of lists) rememberSealedFile(each, file(1));
  window.localStorage.setItem(`something-else:${other.account}`, "stays");
  keepSealedFilesOf([`Q${scope.account.slice(1).toUpperCase()}`]);
  expect(lists.map((each) => readSealedFiles(each).length)).toEqual([1, 1, 0]);
  expect(window.localStorage).toHaveLength(3);
  keepSealedFilesOf([]);
  expect(Object.values(window.localStorage)).toEqual(["stays"]);
});
