/** @jest-environment jsdom */
import {
  fakeHistory,
  fakeRouterModule as mockRouterModule,
} from "@/test-utils/fakeRouterHistory";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { useTranslation } from "react-i18next";
import { applyLanguage, i18n } from "../index";
import { transferMessage } from "../transferMessage";
import { transferError } from "../transferError";
import AddressBook from "@/components/Core/Body/AddressBook/AddressBook";
import { HistoryRowLink } from "@/components/Core/Body/TransactionHistory/HistoryRowLink";
import {
  TransactionCard,
  TransactionCardTitle,
} from "@/components/Core/Body/TransactionHistory/TransactionCard";
import { SendStatus } from "@/components/Core/Body/Transfer/SendStatus";
import { GasFeeNotice } from "@/components/Core/Body/Transfer/GasFeeNotice/GasFeeNotice";
import { deferred } from "@/test-utils/deferred";
import type { HistoryRow } from "@/utils/transactionHistory";

const mockEstimate = jest.fn<Promise<bigint>, []>();
const mockProvider = { estimateGas: mockEstimate };
jest.mock("@/stores/store", () => ({
  useStore: () => ({ qrlStore: { qrlInstance: mockProvider } }),
}));
jest.mock("@/stores/qrlStore", () => ({
  quoteFees: () =>
    Promise.resolve({
      expectedFeePerGas: 3n,
      maxFeePerGas: 5n,
      maxPriorityFeePerGas: 1n,
    }),
}));
jest.mock("@/config/runtimeProfile", () => ({
  profileStorageKey: (key: string) => key,
}));
jest.mock("@/config", () => ({
  getExplorerTxUrl: (hash: string) => `https://explorer.example/tx/${hash}`,
  getExplorerBlockUrl: () => "https://explorer.example/block",
}));
jest.mock("@/utils", () =>
  jest.requireActual<typeof import("@/utils/cn")>("@/utils/cn"),
);
jest.mock("react-router", () => mockRouterModule());
jest.mock("@/router/router", () => ({
  ROUTES: { ADDRESS_BOOK: "/address-book", TRANSFER: "/transfer" },
}));
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => false,
  copyToClipboard: () => Promise.resolve(true),
  openExternalUrl: jest.fn(),
}));

beforeEach(async () => {
  fakeHistory.reset("/address-book");
  localStorage.clear();
  jest.clearAllMocks();
  await applyLanguage("en");
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

it("updates a visible contact validation error without closing the dialog or changing its input", async () => {
  render(
    <HelmetProvider>
      <AddressBook />
    </HelmetProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Savings" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(
    screen.getByText("Not a valid QRL address (Q + 128 hex characters)"),
  ).toBeTruthy();
  await act(() => applyLanguage("de"));
  expect(
    screen.getByText("Ungültige QRL-Adresse (Q + 128 Hex-Zeichen)"),
  ).toBeTruthy();
  expect(screen.getByDisplayValue("Savings")).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("updates an existing send outcome", async () => {
  render(
    <HelmetProvider>
      <SendStatus
        status={{
          state: "failed",
          txHash: null,
          receipt: null,
          error: "Transaction failed. Please try again.",
        }}
        onBack={jest.fn()}
      />
    </HelmetProvider>,
  );
  await act(() => applyLanguage("es"));
  expect(screen.getByRole("heading").textContent).toBe("Transacción fallida");
  expect(screen.getByRole("status").textContent).toBe(
    "La transacción ha fallado. Inténtalo de nuevo.",
  );
  expect(
    screen.getByRole("button", { name: "Volver al formulario" }),
  ).toBeTruthy();
});

it("updates a history row and its card, and preserves the hash, the amount and the explorer target", async () => {
  const hash = `0x${"a".repeat(128)}`;
  const tx: HistoryRow = {
    ID: hash,
    InOut: 0,
    TxType: "0x2",
    Address: "sender",
    From: "sender",
    To: `Q${"2".repeat(128)}`,
    TxHash: hash,
    TimeStamp: "0x68000000",
    Amount: "1234.5678",
    BlockNumber: "",
    state: "pending",
  };
  render(
    <>
      <ul>
        <HistoryRowLink tx={tx} search="?tx=row" onOpen={jest.fn()} />
      </ul>
      <h1>
        <TransactionCardTitle tx={tx} />
      </h1>
      <TransactionCard tx={tx} blockchain="TEST_NET" />
    </>,
  );
  await act(() => applyLanguage("de"));
  const row = screen.getByRole("link", { name: /^Gesendet/ });
  expect(row.textContent).toMatch(
    /^Gesendet-1,234\.56 QuantaAn Q22222222.*Ausstehend$/,
  );
  expect(screen.getByRole("status").textContent).toBe("Ausstehend");
  expect(screen.getByRole("heading").textContent).toBe("Signiert und gesendet");
  expect(
    screen.getByText(/wartet auf die Aufnahme in einen Block/),
  ).toBeTruthy();
  expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
    "Betrag",
    "Empfänger",
    "Transaktionshash",
  ]);
  expect(screen.getByText("1,234.5678 Quanta")).toBeTruthy();
  expect(screen.getByText(hash)).toBeTruthy();
  expect(
    screen
      .getByRole("link", { name: `Transaktion ${hash} im Explorer ansehen` })
      .getAttribute("href"),
  ).toBe(`https://explorer.example/tx/${hash}`);
});

it("keeps the existing fee quote when changing language", async () => {
  jest.useFakeTimers();
  const estimate = deferred<bigint>();
  mockEstimate.mockReturnValue(estimate.promise);
  render(
    <GasFeeNotice
      from="sender"
      to="recipient"
      value="1"
      isSubmitting={false}
      feeLevel="medium"
      onFeeLevelChange={jest.fn()}
    />,
  );
  await act(() => jest.advanceTimersByTimeAsync(500));
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Estimating fee...")).toBeTruthy();
  await act(async () => {
    estimate.resolve(21000n);
    await estimate.promise;
  });
  const amount = screen.getByText(/^≈/).textContent;
  await act(() => applyLanguage("de"));
  await act(() => jest.advanceTimersByTimeAsync(500));
  expect(screen.getByText("Netzwerkgebühr")).toBeTruthy();
  expect(screen.getByText(/^≈/).textContent).toBe(amount);
  // The store/provider fixture must stay stable across language renders.
  expect(mockEstimate).toHaveBeenCalledTimes(1);
});

it.each([1, 2, 5, 21])(
  "uses Russian cardinal plurals for %s remaining PIN attempts",
  async (count) => {
    await applyLanguage("ru");
    const t = i18n.getFixedT("ru", ["transfer", "common", "settings"] as const);
    const result = transferMessage(
      `Incorrect PIN. ${count} attempt${count === 1 ? "" : "s"} remaining.`,
      t,
    );
    expect(result).toContain(String(count));
    expect(result).toContain(
      count === 1 || count === 21
        ? "попытка"
        : count === 2
          ? "попытки"
          : "попыток",
    );
  },
);

it("keeps stored decimal precision errors live and preserves their original value", async () => {
  const message = transferError({
    key: "transfer:decimals",
    count: 6,
    digits: "06",
  });
  function ErrorMessage() {
    const { t } = useTranslation(["transfer", "common", "settings"] as const);
    return <p>{transferMessage(message, t)}</p>;
  }
  render(<ErrorMessage />);
  expect(
    screen.getByText("Enter an amount with at most 06 decimal places"),
  ).toBeTruthy();
  await act(() => applyLanguage("zh-CN"));
  expect(screen.getByText("输入最多 06 位小数的金额")).toBeTruthy();
});

it.each([
  "<script>alert(1)</script>",
  "Node says: transfer:seedMismatch",
  "",
  "Transaction failed: service reason <raw>",
])("preserves unknown runtime error data: %s", async (reason) => {
  await applyLanguage("de");
  const t = i18n.getFixedT("de", ["transfer", "common", "settings"] as const);
  const result = transferMessage(
    transferError({ key: "transfer:transferFailed", reason }),
    t,
  );
  expect(result).toBe(`Überweisung fehlgeschlagen: ${reason}`);
});
