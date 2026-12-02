// Headless Chromium only (Playwright's own). Real-browser probe of the dApp
// approval screen on small phones. Synthetic requests, local RPC replies, no
// signatures. For every phone width, root text size and request kind:
//   - the dialog opens at the top of the request (nothing scrolled away, even
//     with the PIN field focused),
//   - Approve (Connect for a pairing) is enabled without any scrolling once the
//     fee and network checks are done,
//   - Reject and Approve sit inside the screen without scrolling the dialog,
//   - nothing overflows sideways.
// Plus the reason line under the buttons while the fee is pending, the fee
// check failed, and the network check is pending.
// Usage: npm run build, then npm run smoke:approvals [-- --languages en,de]
import { approvalCopy, approvalLanguages, runApprovalLanguages } from "./approval-languages.mjs";
import { smokeLanguages } from "./i18n-smoke-options.mjs";
import { relayErrorProbes } from "./approval-relay-error-probes.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { address, consentURI, fixture, rpcAnswer } from "./approval-fixtures.mjs";

export const widths = [320, 360, 412];
export const fonts = [16, 18, 20, 24];
export const kinds = ["transfer", "call132", "call2000", "message", "typed", "consent"];
export const reasonCases = ["fee-pending", "fee-failed", "chain-pending", "queued-double-tap"];
const height = 640;
const scale = 2.625;

const port = process.env.APPROVAL_PORT || "4176";
const origin = `http://localhost:${port}`;
const output = process.env.APPROVAL_ARTIFACTS || join(tmpdir(), "approval-visibility");
const started = Date.now();
if (!process.env.APPROVAL_LANGUAGE) {
  // `--languages de,es` selects languages (default: all five); each one runs
  // as its own probe process.
  await runApprovalLanguages(output, smokeLanguages(process.argv.slice(2), approvalLanguages));
  process.exit(0);
}
const language = process.env.APPROVAL_LANGUAGE;
assert(approvalLanguages.includes(language), "Unsupported approval probe language");
const t = await approvalCopy(language);

function request(kind) {
  if (kind === "consent") return { method: "consent" };
  if (kind === "message") return fixture("qrl_signMessage", false);
  if (kind === "typed") return fixture("qrl_signTypedData", false);
  const approval = fixture("qrl_sendTransaction", false);
  approval.params[0].value = "0x0";
  if (kind === "call132") approval.params[0].data = `0x${"ab".repeat(132)}`;
  if (kind === "call2000") approval.params[0].data = `0x${"ab".repeat(2000)}`;
  return approval;
}

const server = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js", "--config", "config/vite.config.ts", "preview",
    "--host", "localhost", "--port", port, "--strictPort",
    ...(process.env.APPROVAL_DIST ? ["--outDir", process.env.APPROVAL_DIST] : []),
  ],
  { stdio: ["ignore", "ignore", "inherit"] },
);

// What the local RPC answers: "ok", or a held / failing reply for the methods
// behind the fee quote or the chain check.
const feeMethods = ["qrl_estimateGas", "qrl_gasPrice", "qrl_getBlockByNumber", "qrl_maxPriorityFeePerGas"];
let rpcMode = { kind: "ok" };
function holdRpc(methods) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  rpcMode = { kind: "hold", methods, gate };
  return () => { release(); rpcMode = { kind: "ok" }; };
}

const results = [];
const reasons = [];
const failures = [];
let browser;
try {
  await mkdir(output, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    if (server.exitCode !== null) throw new Error(`Preview exited (${server.exitCode})`);
    try { await fetch(origin); break; } catch (error) {
      if (attempt > 60) throw new Error(`Preview failed to start on port ${port}`, { cause: error });
      await sleep(250);
    }
  }
  browser = await chromium.launch({ channel: "chromium", headless: true });

  async function newPage(width, font) {
    const context = await browser.newContext({
      viewport: { width, height }, deviceScaleFactor: scale, colorScheme: "dark",
      isMobile: true, hasTouch: true,
    });
    await context.addInitScript((language) => {
      for (const prefix of ["", "qrlwallet:v3:"])
        localStorage.setItem(`${prefix}WALLET_LANGUAGE`, JSON.stringify(language));
    }, language);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", async (route) => {
      const req = route.request();
      if (new URL(req.url()).origin === origin) return route.continue();
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() === "POST" && req.url().includes("/qrl-rpc")) {
        const body = req.postDataJSON();
        const reply = async (rpc) => {
          const mode = rpcMode;
          if (mode.kind === "hold" && mode.methods.includes(rpc.method)) await mode.gate;
          if (mode.kind === "fail" && mode.methods.includes(rpc.method))
            return { jsonrpc: "2.0", id: rpc.id, error: { code: -32000, message: "unavailable" } };
          return { jsonrpc: "2.0", id: rpc.id, result: rpcAnswer(rpc.method) };
        };
        return route.fulfill({ headers, contentType: "application/json",
          body: JSON.stringify(Array.isArray(body) ? await Promise.all(body.map(reply)) : await reply(body)) });
      }
      return route.fulfill({ headers, contentType: "application/json", body: "{}" });
    });
    await page.goto(origin);
    await page.waitForFunction((l) => document.documentElement.lang === l && Boolean(window.__APP_STORE__), language);
    // The wallet overwrites the active account while it loads, so measure
    // only a wallet that has finished loading.
    await page.waitForFunction(
      () =>
        Boolean(window.__APP_STORE__.qrlStore.qrlInstance) &&
        !window.__APP_STORE__.qrlStore.qrlAccounts.isLoading,
    );
    await page.addStyleTag({ content: `html{font-size:${font}px !important}` });
    await page.evaluate(() => document.fonts.ready);
    return { context, page, errors };
  }

  async function open(page, kind) {
    const approval = request(kind);
    await page.evaluate(({ approval, uri, address }) => {
      const { dappConnectStore: store, qrlStore } = window.__APP_STORE__;
      qrlStore.activeAccount.accountAddress = address;
      if (approval.method === "consent") { store.requestDesktopConnect(uri, "link"); return; }
      const pending = { ...approval, id: Math.floor(Math.random() * 1e9), sessionId: "visibility-probe", timestamp: Date.now() };
      store.pendingRequests = [pending];
      store.currentApproval = pending;
      store.approvalModalOpen = true;
    }, { approval, uri: consentURI(false), address });
    await page.getByRole("dialog").waitFor();
    await page.waitForTimeout(600);
  }

  async function close(page) {
    await page.keyboard.press("Escape").catch(() => {});
    await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 3000 }).catch(async () => {
      await page.evaluate(() => {
        const { dappConnectStore: s } = window.__APP_STORE__;
        s.approvalModalOpen = false; s.currentApproval = null; s.pendingRequests = []; s.clearDesktopConnect();
      });
    });
  }

  const primaryLabel = (kind) => (kind === "consent" ? t("Connect") : t("Approve"));

  async function measure(page, kind) {
    const labels = kind === "consent" ? [t("Connect"), t("Cancel")] : [t("Approve"), t("Reject")];
    return page.evaluate(({ primary, labels }) => {
      const dialog = document.querySelector("[role=dialog]");
      const all = [...dialog.querySelectorAll("button")];
      const button = all.find((el) => el.textContent.trim() === primary);
      const inside = (el) => {
        const r = el.getBoundingClientRect();
        return r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && r.left >= -0.5 && r.right <= innerWidth + 0.5;
      };
      const title = dialog.querySelector("h2");
      const scrolled = [dialog, ...dialog.querySelectorAll("*")]
        .filter((el) => el.scrollTop > 0.5).map((el) => `${el.localName}:${Math.round(el.scrollTop)}`);
      return {
        enabled: Boolean(button && !button.disabled),
        primaryInside: button ? inside(button) : false,
        actionsInside: labels.every((label) => {
          const found = all.find((el) => el.textContent.trim() === label);
          return Boolean(found) && inside(found);
        }),
        titleInside: title ? inside(title) : false,
        // The PIN field sits in the fixed bottom area, so it is always on screen.
        pinInside: (() => {
          const pin = dialog.querySelector("input[type=password]");
          return pin ? inside(pin) : null;
        })(),
        scrolledAtOpen: scrolled,
        overflowX: dialog.scrollWidth - dialog.clientWidth,
      };
    }, { primary: primaryLabel(kind), labels });
  }

  async function untilEnabled(page, kind) {
    for (let i = 0; i < 60; i++) {
      if ((await measure(page, kind)).enabled) return true;
      await page.waitForTimeout(100);
    }
    return false;
  }

  for (const width of widths) for (const font of fonts) {
    const { context, page, errors } = await newPage(width, font);
    try {
      for (const kind of kinds) {
        const record = { language, width, font, kind };
        try {
          await open(page, kind);
          // Position first: nothing scrolls before this point.
          const atOpen = await measure(page, kind);
          record.scrolledAtOpen = atOpen.scrolledAtOpen;
          record.titleInside = atOpen.titleInside;
          record.enabled = await untilEnabled(page, kind);
          const settled = await measure(page, kind);
          record.primaryInside = settled.primaryInside;
          record.actionsInside = settled.actionsInside;
          record.pinInside = settled.pinInside;
          record.overflowX = settled.overflowX;
        } catch (error) {
          record.error = String(error.message).split("\n")[0];
        }
        const problems = [];
        if (record.error) problems.push(record.error);
        if (record.scrolledAtOpen?.length) problems.push(`opened scrolled: ${record.scrolledAtOpen.join(",")}`);
        if (record.titleInside === false) problems.push("title not on screen at open");
        if (record.enabled === false) problems.push("primary action stayed disabled without scrolling");
        if (record.primaryInside === false) problems.push("primary action outside the screen");
        if (record.pinInside === false) problems.push("PIN field outside the screen");
        if (record.actionsInside === false) problems.push("an action button outside the screen");
        if (record.overflowX > 1) problems.push(`horizontal overflow ${record.overflowX}px`);
        record.problems = problems;
        results.push(record);
        if (problems.length) failures.push(record);
        await close(page);
      }
    } finally {
      assert.deepEqual(errors, [], "page errors");
      await context.close();
    }
  }

  // The one reason line under the buttons.
  const reasonText = {
    "fee-pending": t("Waiting for the network fee"),
    "fee-failed": t("The network fee could not be checked, so this cannot be approved yet."),
    "chain-pending": t("Waiting for the network check"),
  };
  for (const name of reasonCases) {
    const { context, page } = await newPage(360, 16);
    const record = { language, case: name };
    if (name === "queued-double-tap") {
      try {
        // A promoted request appears under the finger that answered the one
        // before it: a second tap 150 ms later must not reach it.
        // The wallet keeps overwriting the active account for a moment after
        // its instance is up (stored account hydration), so let that settle
        // before the fixture account is set.
        await page.waitForTimeout(2500);
        const message = `0x${Buffer.from("A long message the user never scrolled through. ".repeat(80)).toString("hex")}`;
        await page.evaluate(({ address, message }) => {
          const { dappConnectStore: store, qrlStore } = window.__APP_STORE__;
          qrlStore.activeAccount.accountAddress = address;
          const dappInfo = { name: "Probe dApp", url: "https://dapp.example", chainId: "0x301825" };
          const first = { id: 1, sessionId: "queue-probe", method: "qrl_requestAccounts", params: [], dappInfo, timestamp: Date.now() };
          const second = { id: 2, sessionId: "queue-probe", method: "qrl_signMessage", params: [address, message], dappInfo: { ...dappInfo }, timestamp: Date.now() };
          store.pendingRequests = [first, second];
          store.currentApproval = first;
          store.approvalModalOpen = true;
        }, { address, message });
        await page.getByRole("dialog").waitFor();
        const approve = page.getByRole("button", { name: t("Approve") });
        assert.equal(await approve.isDisabled(), true, "Approve must wait out the arming window");
        assert.equal(await untilEnabled(page, "transfer"), true, "Approve never armed");
        await approve.click();
        await page.waitForTimeout(150);
        await page.getByRole("button", { name: t("Approve") }).click({ force: true, timeout: 1000 }).catch(() => {});
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => {
          const { dappConnectStore: store } = window.__APP_STORE__;
          const dialog = document.querySelector("[role=dialog]");
          return { current: store.currentApproval?.id ?? null, pending: store.pendingRequests.map((r) => r.id), dialog: dialog?.textContent ?? "" };
        });
        record.afterQuickTaps = { current: after.current, pending: after.pending };
        assert.equal(after.current, 2, "the promoted request must still be current");
        assert.ok(after.pending.includes(2), "the promoted request must still be pending");
        assert.ok(!after.dialog.includes("Please enter your PIN"), "the second tap reached the promoted request");
        assert.equal(await untilEnabled(page, "transfer"), true, "the promoted Approve never armed");
        await page.getByRole("button", { name: t("Approve") }).click();
        // The typed-PIN prompt proves the tap reached the approve handler.
        await page.getByText("Please enter your PIN").waitFor({ timeout: 10000 }).catch(async (error) => {
          record.dialogText = (await page.getByRole("dialog").textContent()).slice(-200);
          throw error;
        });
      } catch (error) {
        record.error = String(error.message).split("\n")[0];
        failures.push(record);
      }
      reasons.push(record);
      await context.close();
      continue;
    }
    try {
      let release = () => {};
      if (name === "fee-pending") release = holdRpc(feeMethods);
      else if (name === "fee-failed") rpcMode = { kind: "fail", methods: feeMethods };
      else release = holdRpc(["qrl_chainId"]);
      await open(page, name === "chain-pending" ? "typed" : "transfer");
      const label = t("Approve");
      const state = () => page.evaluate((label) => {
        const dialog = document.querySelector("[role=dialog]");
        const button = [...dialog.querySelectorAll("button")].find((el) => el.textContent.trim() === label);
        return { disabled: Boolean(button?.disabled), reason: document.getElementById("approval-reason")?.textContent ?? null };
      }, label);
      const before = await state();
      record.before = before;
      assert.equal(before.disabled, true, `${name}: Approve should be disabled`);
      assert.equal(before.reason, reasonText[name], `${name}: wrong reason line`);
      if (name !== "fee-failed") {
        release();
        assert.equal(await untilEnabled(page, name === "chain-pending" ? "typed" : "transfer"), true, `${name}: Approve never enabled`);
        record.after = await state();
        assert.equal(record.after.reason, null, `${name}: reason line stayed`);
      }
      rpcMode = { kind: "ok" };
    } catch (error) {
      rpcMode = { kind: "ok" };
      record.error = String(error.message).split("\n")[0];
      failures.push(record);
    }
    reasons.push(record);
    await context.close();
  }

  const relayErrors = await relayErrorProbes({ origin, language, output });
  const durationSeconds = (Date.now() - started) / 1000;
  await writeFile(
    join(output, "results.json"),
    JSON.stringify({ language, durationSeconds, results, reasons, relayErrors }, null, 2),
  );
  assert.deepEqual(failures, [], `approval screen failures: ${JSON.stringify(failures.slice(0, 5))}`);
  console.log(
    `approval-visibility: ${results.length} cases, ${reasons.length} reason checks; ${durationSeconds}s`,
  );
} finally {
  await browser?.close();
  server.kill();
}
