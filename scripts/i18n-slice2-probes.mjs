import assert from "node:assert/strict";

/** Synthetic display states only: this probe never unlocks a seed or sends a transaction. */
export async function slice2Screens({
  page,
  origin,
  catalogs,
  snapshot,
  address,
}) {
  const recipient = `Q${"2".repeat(128)}`;
  const hash = `0x${"a".repeat(128)}`;
  const go = async (path) => {
    await page.evaluate((path) => {
      for (const prefix of ["", "qrlwallet:v3:"])
        localStorage.setItem(
          `${prefix}ACTIVE_PAGE`,
          JSON.stringify({ value: path, timestamp: Date.now(), version: "v1" }),
        );
    }, path);
    await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
    await page.locator("[data-page-shell] h1").waitFor();
  };
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await go("/address-book");
  await snapshot("contacts-empty");
  await click(catalogs.contacts.add);
  await snapshot("contacts-add");
  await click(catalogs.contacts.save);
  await page
    .getByText(catalogs.contacts.nameRequired, { exact: true })
    .waitFor();
  await snapshot("contacts-error");
  await page.locator("#ab-name").fill("Savings");
  await page.locator("#ab-address").fill(recipient);
  await click(catalogs.contacts.save);
  await page.getByText("Savings", { exact: true }).waitFor();
  await snapshot("contacts");
  await page.getByTitle(catalogs.contacts.rename, { exact: true }).click();
  await snapshot("contacts-rename");
  await click(catalogs.common.cancel);
  await page.getByTitle(catalogs.contacts.delete, { exact: true }).click();
  await snapshot("contacts-delete");
  await click(catalogs.common.cancel);

  await go("/account-list");
  await snapshot("accounts");
  await page
    .getByRole("button", { name: catalogs.accounts.showQr, exact: true })
    .first()
    .click();
  await snapshot("accounts-qr");
  await click(catalogs.common.close);

  await go("/transfer");
  await snapshot("transfer");
  await page
    .getByRole("button", {
      name: catalogs.transfer.send.replace("{{asset}}", "Quanta"),
      exact: true,
    })
    .scrollIntoViewIfNeeded();
  await snapshot("transfer-form-bottom");
  await page.getByTitle(catalogs.common.contacts, { exact: true }).click();
  await snapshot("transfer-contacts");
  await page.getByRole("button", { name: /Savings/ }).click();
  await page
    .getByPlaceholder(catalogs.transfer.enterAmount, { exact: true })
    .fill("0");
  await page
    .getByText(catalogs.transfer.positiveAmount, { exact: true })
    .waitFor();
  await snapshot("transfer-error");
  await page
    .getByPlaceholder(catalogs.transfer.enterAmount, { exact: true })
    .fill("1");
  await snapshot("transfer-recipient");
  for (const [state, signer] of [
    ["preparing", "seed"],
    ["awaiting-approval", "mobile"],
    ["awaiting-approval", "extension"],
    ["awaiting-approval", "desktop"],
    ["rejected", "seed"],
    ["failed", "seed"],
  ]) {
    await page.evaluate(
      ({ state, signer, address, recipient }) => {
        const store = window.__APP_STORE__;
        if (!store) throw new Error("Missing fixture store");
        store.qrlStore.transactionStatus = {
          state,
          txHash: null,
          receipt: null,
          error:
            state === "rejected"
              ? "The approval request was cancelled."
              : state === "failed"
                ? "Transaction failed. Please try again."
                : null,
          details: {
            from: address,
            to: recipient,
            amount: "1.234567",
            asset: "Quanta",
            blockchain: store.qrlStore.qrlConnection.blockchain,
            signer,
          },
        };
      },
      { state, signer, address, recipient },
    );
    await snapshot(`transfer-${state}-${signer}`);
  }

  // With its hash a payment leaves that page: the history opens with it.
  const saveEntry = (entry) =>
    page.evaluate(
      ({ entry, address, recipient, hash }) => {
        const { blockchain } = window.__APP_STORE__.qrlStore.qrlConnection;
        const key = `qrl:transaction-history:v1:${blockchain}:${address.toLowerCase()}:${hash}`;
        const newValue = entry
          ? JSON.stringify({
              blockchain,
              from: address,
              to: recipient,
              hash,
              submittedAt: Date.now(),
              nonce: null,
              ...entry,
            })
          : null;
        if (newValue === null) localStorage.removeItem(key);
        else localStorage.setItem(key, newValue);
        // As another tab would report it.
        window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      },
      { entry, address, recipient, hash },
    );
  await saveEntry({
    amount: "1.987654",
    asset: "Quanta",
    state: "pending",
    blockNumber: "",
    paidFees: null,
  });
  await page.evaluate((txHash) => {
    const { qrlStore } = window.__APP_STORE__;
    qrlStore.transactionStatus = {
      ...qrlStore.transactionStatus,
      state: "pending",
      txHash,
      error: null,
    };
  }, hash);
  await page.waitForURL(`${origin}/tx-history`);
  const row = page
    .getByRole("listitem")
    .getByRole("link")
    .filter({ hasText: catalogs.history.sent });
  const title = (name) =>
    page.getByRole("heading", { level: 1, name, exact: true });
  await row.getByText(catalogs.history.pending, { exact: true }).waitFor();
  await snapshot("history-sent-pending");
  await row.click();
  await title(catalogs.transfer.signedSent).waitFor();
  await snapshot("history-card-pending");
  // A token names its own unit. The longest texts of a card have to wrap.
  const settled = {
    state: "confirmed",
    blockNumber: "30521",
    blockHash: `0x${"b".repeat(128)}`,
    paidFees: "0.000315000000147",
  };
  await saveEntry({
    amount: "123456789.123456789012345678",
    asset: "LONGSYMBOLWITHOUTANYSPACE",
    ...settled,
  });
  await title(catalogs.transfer.completed).waitFor();
  await page.getByText("30521", { exact: true }).waitFor();
  await snapshot("history-card-confirmed");
  await page
    .getByText(catalogs.transfer.networkFee, { exact: true })
    .scrollIntoViewIfNeeded();
  await snapshot("history-card-bottom");
  // The list cuts such a name short, which the check for clipped links would
  // report. It gets the payment as it was.
  await saveEntry({ amount: "1.987654", asset: "Quanta", ...settled });
  await click(catalogs.common.back);
  await title(catalogs.history.pageTitle).waitFor();
  await row.getByText(catalogs.history.confirmed, { exact: true }).waitFor();
  await snapshot("history-sent-confirmed");
  if (catalogs.code === "en") {
    // A reload stays with the history and the payment.
    await page.reload({ waitUntil: "networkidle" });
    await row.waitFor();
    assert.equal(page.url(), `${origin}/tx-history`);
  }
  await saveEntry(null);

  let historyState = "rows";
  await page.route("**/tx-history", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      status: historyState === "error" ? 501 : 200,
      headers: { "access-control-allow-origin": "*" },
      contentType: "application/json",
      body: JSON.stringify({
        transactions:
          historyState === "rows"
            ? [
                {},
                { InOut: 1, From: recipient, To: address },
                { InOut: 1, From: "", To: address, Amount: "0" },
                { To: "", Status: "0x0" },
              ].map((patch, index) => ({
                ID: String(index),
                InOut: 0,
                TxType: "0x2",
                Address: address,
                From: address,
                To: recipient,
                TxHash: `0x${String(index).repeat(128)}`,
                TimeStamp: "0x42",
                Amount: "1.234567",
                PaidFees: "0.000021",
                BlockNumber: "0x42",
                Status: "0x1",
                ...patch,
              }))
            : [],
      }),
    });
  });
  await go("/tx-history");
  for (const text of ["unknownSender", "contractCreation", "failed"])
    await page.getByText(catalogs.history[text], { exact: true }).waitFor();
  await snapshot("history-full");
  historyState = "empty";
  await go("/tx-history");
  await page.getByText(catalogs.history.empty, { exact: true }).waitFor();
  await snapshot("history-full-empty");
  historyState = "error";
  await go("/tx-history");
  await page
    .getByRole("alert")
    .filter({ hasText: catalogs.history.unavailable })
    .waitFor();
  await snapshot("history-full-error");
  assert.equal(await page.locator("html").getAttribute("lang"), catalogs.code);
  await go("/settings");
}
