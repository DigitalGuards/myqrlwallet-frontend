# Approval screen

Approvals and pairing consent are translated into English, German, Spanish, Russian and Simplified Chinese. Error details keep the original English strings in every language.

## What gates Approve

Approve (Connect for a pairing) has no scroll requirement. It is disabled only while one of these holds, and the line under the buttons names the one that applies (`#approval-reason`), in this order. Only a disabled Approve has a line:

- a vault refund error blocks the request ("Refund fields must be zero..."; never clears);
- the network check for typed data failed ("The wallet could not check its network..."), with Retry in the details;
- the fee quote for a transaction failed ("The network fee could not be checked..."), with Retry in the details;
- the network check is running ("Waiting for the network check");
- the fee quote is pending ("Waiting for the network fee");
- the arming window (below) has not passed: no line, it lasts one second.

## Arming window

A request promoted from the queue appears under the finger that answered the one before it. For `APPROVAL_ARMING_MS` (1000 ms, `hooks/useArmingWindow.ts`) after any approval or connection dialog is shown, Approve and Connect are disabled and the approve handler returns at once, so a second tap, Enter in the PIN field or a stale enabled button cannot reach the new request. The window starts again when the page becomes visible (`visibilitychange`) or the window gets focus, so a dialog that mounted unseen is not already armed when the user first sees it. The window also starts again when the fee quote or the network check stops blocking Approve (the moment new information first shows) and when the reviewed content changes in place; typing, a re-render or a signature in flight leave it alone. In the phone app the page keeps running under the lock cover and sees neither, so the bridge dispatches `APPROVAL_REARM_EVENT` when the app reports `APP_UNLOCKED` (sent every time its lock cover lifts), `APP_STATE` active, or hands over the PIN (`UNLOCK_WITH_PIN`); the hook listens to that event and imports nothing from the bridge.

## What is signed is what was shown

A tap is bound to the content of the review that was rendered (`reviewContentKey`: session, request ID, method, params, dApp identity, account and network). The approve path compares it with the live store at the tap and again after the PIN unlock, and refuses when the request, the account, the network or the provider changed. A replacement request object with identical content is also refused for a tap that was started on the old one. `reviewIdentity.ts` provides the injective encoding and the per-request generation that remounts the dialog.

## Layout

The dialog keeps a 90dvh cap. The identity header and the bottom area stay fixed; the details region scrolls between them (`min-h-[60px]`, `min-h-[48px]` for the consent). The bottom area holds the error line, the PIN field, the reason line and the buttons, so the PIN field is always on screen. Review text wraps anywhere inside the details region (`reviewLayout.css`), so long addresses, hashes and values never widen it. The PIN field takes focus without scrolling the details (`focus({ preventScroll: true })`), so the dialog opens at the top of the request.

## PIN

The injected Device Login PIN signs when the app handed one over; otherwise the typed PIN in the bottom area does. Whether the app hands the PIN to the page at all is the app's own setting: while its "PIN at every approval" switch is on, the app sends no PIN and the field shows. Digits typed into the field are emptied when the app locks (`APP_LOCKED` dispatches `APPROVAL_LOCK_EVENT`), also when no PIN was ever handed over. The connection consent signs nothing and never asks for a PIN.

## Evidence

`npm run smoke:approvals` serves the production build in headless Chromium with synthetic requests and local network replies. For each language it opens six request kinds (plain transfer, contract call with 132 and with 2,000 bytes of data, message, typed data, pairing consent) at 320, 360 and 412 px wide with root text sizes 16, 18, 20 and 24 px on a 640 px high screen, and requires: the dialog opens with nothing scrolled and its title on screen; the primary action is enabled without any scrolling; both buttons are inside the screen; nothing overflows sideways. Three further cases hold or fail the RPC reply and require the exact reason line, and a fourth taps Approve twice 150 ms apart on a queued request pair and requires the promoted request to stay pending until the window has passed. When a PIN field exists it must be on screen. Relay probes exercise the actual socket, service, store and consent modal.

## CI

`ci.yml` runs the language matrix as `approval-smoke-shard`, one job per language running `npm run smoke:approvals -- --languages <language>`. `approval-scope` decides whether it runs: always on promotion and release pull requests into `main`, the weekly run and dispatch, and on other pull requests only when approval paths change. `check-approval-shards.mjs` requires every language exactly once with its complete result set (72 cases and 4 reason checks).
