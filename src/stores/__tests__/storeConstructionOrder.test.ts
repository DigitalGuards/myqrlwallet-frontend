/** @jest-environment jsdom */
/**
 * The first reconnectAll() runs from inside the root store's constructor, when
 * the exported `store` singleton does not exist yet. This builds the real root
 * store, the real qrlStore and dappConnectStore and the real service, with
 * network, relay sockets and the token and NFT stores replaced.
 */
jest.mock("@/config", () => ({
  QRL_PROVIDER: {
    TEST_NET: { id: "TEST_NET", name: "Testnet", url: "https://legacy.invalid" },
  },
  EXPLORER_BASE: "https://explorer.invalid",
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ deriveHexSeedAsync: jest.fn() }));
jest.mock("@/utils/storage", () => ({
  StorageUtil: jest.requireActual<typeof import("@/utils/storage/storage")>(
    "@/utils/storage/storage",
  ).default,
}));
jest.mock("@/utils/nativeApp", () => ({
  isInNativeApp: () => false,
  parseExternalHttpUrl: () => null,
  sendToNative: () => true,
  triggerHaptic: () => undefined,
  logToNative: () => false,
}));
jest.mock("@/utils/web3", () => ({ getQrlWeb3: jest.fn() }));
jest.mock("../tokenStore", () => jest.fn(() => ({})));
jest.mock("../nftStore", () => jest.fn(() => ({})));
jest.mock("@/utils/mobileConnect/mobileConnection", () => ({}));
jest.mock("@/services/dappConnect/SocketClient", () => ({
  SocketNotConnectedError: class extends Error {},
  RelayChannelNotJoinedError: class extends Error {},
  SocketClient: class {
    disconnect(): void {
      /* no relay in this test */
    }
  },
}));

import { TextDecoder, TextEncoder } from "node:util";
import QrlStore from "../qrlStore";

// jsdom ships neither, and the PQ crypto module builds its labels at import.
const encoders: Partial<Pick<typeof globalThis, "TextEncoder" | "TextDecoder">> =
  globalThis;
Object.assign(globalThis, {
  TextEncoder: encoders.TextEncoder ?? TextEncoder,
  TextDecoder: encoders.TextDecoder ?? TextDecoder,
});

it("reconnects after the real signal when the first reconnectAll runs inside the constructor", async () => {
  // The real validation settles the real signal; the network steps are skipped.
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest
    .spyOn(QrlStore.prototype, "initializeBlockchain")
    .mockImplementation(async function (this: QrlStore) {
      await gate;
      await this.validateActiveAccount();
    });
  // Store first, as in the app: the service module imports the store module.
  const { store } = await import("../store");
  const { dappConnectService } = await import(
    "@/services/dappConnect/DAppConnectService"
  );
  const { SessionStore } = await import("@/services/dappConnect/SessionStore");
  const maintenance = jest.spyOn(SessionStore, "getAll");

  // The constructor started the reconnect; it is still in flight.
  const pending = dappConnectService["reconnectInFlight"];
  if (pending === null) throw new Error("expected a reconnect in flight");
  const callsWhileWaiting = maintenance.mock.calls.length;
  for (let turn = 0; turn < 20; turn++) await new Promise((r) => setTimeout(r, 0));
  expect(maintenance.mock.calls.length).toBe(callsWhileWaiting);
  expect(store.qrlStore.accountStateEstablished).toBe(false);

  release();
  await expect(pending).resolves.toBeUndefined();
  expect(store.qrlStore.accountStateEstablished).toBe(true);
  expect(maintenance.mock.calls.length).toBeGreaterThan(callsWhileWaiting);
});
