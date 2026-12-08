/**
 * Live proof on the QRL 2.0 test network with Keccak-512 (64-byte) block and
 * transaction hashes: the wallet's own seed send path, from fee quote and gas
 * estimate to signing, broadcast and receipt, through the wallet backend's
 * /api/qrl-rpc/testnet512 proxy route, until the send status and History both
 * read confirmed. History's own receipt poll and the remote-signer receipt
 * poll then confirm the same transaction through the proxy again.
 *
 * Skipped unless QRL_LIVE_SEND=1. It needs:
 *   QRL_LIVE_NODE_URL     JSON-RPC of a node on that network
 *   QRL_LIVE_BACKEND_DIR  a myqrlwallet-backend checkout with dependencies
 *   QRL_LIVE_SEED_FILE    a file holding a funded account's 0x hex seed
 *
 * The test starts the backend on a free loopback port, pinned to the chain id
 * and block 0 the node reports, and stops it afterwards. It sends a tiny
 * amount from the account to itself. The seed is never printed.
 *
 * It runs in the node environment with an in-memory localStorage: the HTTP
 * provider counts response bytes with `instanceof Uint8Array`, which Node's
 * response chunks fail inside jsdom's separate realm.
 */
jest.mock("@/config/runtimeProfile", () => {
  Object.defineProperty(globalThis, "__QRL_WALLET_PROFILE__", {
    value: "v3-private",
    configurable: true,
  });
  return jest.requireActual<typeof import("@/config/runtimeProfile")>(
    "@/config/runtimeProfile",
  );
});
jest.mock("@/config", () => ({
  QRL_PROVIDER: {
    TEST_NET: { id: "TEST_NET", url: "https://legacy.invalid" },
    MAIN_NET: { id: "MAIN_NET", url: "https://main.invalid" },
    // Filled in from the node before the store connects.
    TEST_NET_V3: {
      id: "TEST_NET_V3",
      name: "QRL live test network",
      url: "",
      expectedChainId: "",
      genesisHash: "",
    },
  },
  EXPLORER_BASE: "https://explorer.invalid",
  AVAILABLE_NETWORKS: [{ id: "TEST_NET_V3" }],
  DEFAULT_NETWORK_ID: "TEST_NET_V3",
}));
jest.mock("@/utils", () => ({ log: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ deriveHexSeedAsync: jest.fn() }));
jest.mock("@/utils/storage", () => ({
  StorageUtil: jest.requireActual<typeof import("@/utils/storage/storage")>(
    "@/utils/storage/storage",
  ).default,
}));
jest.mock("@/utils/nativeApp", () => ({ isInNativeApp: () => false }));
jest.mock("@/utils/web3", () => ({
  getQrlWeb3: () =>
    Promise.resolve(
      jest.requireActual<typeof import("@theqrl/web3")>("@theqrl/web3"),
    ),
}));

import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { runInAction } from "mobx";
import Web3 from "@theqrl/web3";
import { QRL_PROVIDER } from "@/config";
import { deriveHexSeedAsync } from "@/utils/crypto";
import { isRecord } from "@/utils/guards";
import { FEE_NOT_SHOWN } from "@/utils/web3/feePolicy";
import QrlStore from "../qrlStore";
import {
  TransactionHistoryStore,
  transactionHistoryStore,
} from "../transactionHistoryStore";

const describeLive =
  process.env["QRL_LIVE_SEND"] === "1" ? describe : describe.skip;

const NETWORK_CHAIN_ID = "0x301826";
const HASH_64 = /^0x[0-9a-f]{128}$/;
const HISTORY_KEY_PREFIX = "qrl:transaction-history:v1:";
const SEND_TIMEOUT_MS = 6 * 60_000;

/** The parts of Storage the wallet uses, kept in memory. */
class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for the live send test`);
  return value;
}

/** The funded account's seed, checked for shape. Never logged. */
function readSeed(): string {
  const seed = readFileSync(
    requiredEnvironment("QRL_LIVE_SEED_FILE"),
    "utf8",
  ).trim();
  if (!/^0x[0-9a-fA-F]+$/.test(seed)) {
    throw new Error("QRL_LIVE_SEED_FILE must hold a 0x-prefixed hex seed");
  }
  return seed;
}

function httpJson(url: string, body?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = httpRequest(
      url,
      {
        method: payload === undefined ? "GET" : "POST",
        headers:
          payload === undefined ? {} : { "content-type": "application/json" },
        timeout: 20_000,
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(
              new Error(
                `${url} answered ${response.statusCode ?? 0} without JSON`,
              ),
            );
          }
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error(`${url} timed out`)));
    request.on("error", reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

async function nodeRpc(
  url: string,
  method: string,
  params: unknown[] = [],
): Promise<unknown> {
  const answer = await httpJson(url, { jsonrpc: "2.0", id: 1, method, params });
  if (!isRecord(answer) || "error" in answer) {
    throw new Error(`${method} failed: ${JSON.stringify(answer)}`);
  }
  return answer["result"];
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        isRecord(address) && typeof address["port"] === "number"
          ? address["port"]
          : 0;
      server.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error("No free port"));
      });
    });
  });
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

async function waitFor<T>(
  what: string,
  read: () => T | null | Promise<T | null>,
  timeoutMs: number,
  intervalMs = 1_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(intervalMs);
  }
}

interface Backend {
  readonly url: string;
  stop(): Promise<void>;
}

/** Start the wallet backend with only the testnet512 route pinned to this node. */
async function startBackend(
  nodeUrl: string,
  chainId: string,
  genesisHash: string,
): Promise<Backend> {
  const directory = requiredEnvironment("QRL_LIVE_BACKEND_DIR");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let output = "";
  const child: ChildProcess = spawn(
    join(directory, "node_modules", ".bin", "tsx"),
    ["src/server.ts"],
    {
      cwd: directory,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env["PATH"] ?? "",
        NODE_ENV: "development",
        LISTEN_HOST: "127.0.0.1",
        PORT: String(port),
        ALLOWED_ORIGINS: "http://localhost",
        RPC_ENDPOINTS_TESTNET512: nodeUrl,
        RPC_EXPECTED_CHAIN_ID_TESTNET512: BigInt(chainId).toString(),
        RPC_EXPECTED_GENESIS_HASH_TESTNET512: genesisHash,
      },
    },
  );
  const collect = (chunk: Buffer) => {
    output = `${output}${chunk.toString("utf8")}`.slice(-4_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      resolve();
    });
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    // SIGKILL after ten seconds; the timer goes as soon as the backend exits.
    const force = setTimeout(() => {
      child.kill("SIGKILL");
    }, 10_000);
    await exited;
    clearTimeout(force);
  };
  try {
    await waitFor(
      "the backend's testnet512 route to verify the node",
      async () => {
        if (child.exitCode !== null)
          throw new Error(`The backend exited:\n${output}`);
        try {
          const state = await httpJson(`${url}/api/qrl-rpc/testnet512`);
          return isRecord(state) && state["ready"] === true ? true : null;
        } catch {
          return null;
        }
      },
      90_000,
      500,
    );
  } catch (error) {
    await stop();
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${output}`,
    );
  }
  return { url, stop };
}

describeLive(
  "seed send on the Keccak-512 test network through the wallet backend",
  () => {
    let backend: Backend | undefined;
    let nodeUrl = "";
    let rpcUrl = "";
    let chainId = "";
    let genesisHash = "";

    beforeAll(async () => {
      Object.defineProperty(globalThis, "localStorage", {
        value: new MemoryStorage(),
        configurable: true,
      });
      nodeUrl = requiredEnvironment("QRL_LIVE_NODE_URL");
      const chain = await nodeRpc(nodeUrl, "qrl_chainId");
      if (typeof chain !== "string")
        throw new Error("qrl_chainId returned no chain id");
      chainId = chain;
      const block0 = await nodeRpc(nodeUrl, "qrl_getBlockByNumber", [
        "0x0",
        false,
      ]);
      if (!isRecord(block0) || typeof block0["hash"] !== "string") {
        throw new Error("qrl_getBlockByNumber returned no block 0");
      }
      genesisHash = block0["hash"].toLowerCase();
      backend = await startBackend(nodeUrl, chainId, genesisHash);
      rpcUrl = `${backend.url}/api/qrl-rpc/testnet512`;
    }, 120_000);

    afterAll(async () => {
      await backend?.stop();
    }, 30_000);

    it("runs on the 64-byte-hash network", () => {
      expect(chainId).toBe(NETWORK_CHAIN_ID);
      expect(genesisHash).toMatch(HASH_64);
    });

    it(
      "sends from a seed account and confirms it in the send status and in History",
      async () => {
        const seed = readSeed();
        jest.mocked(deriveHexSeedAsync).mockResolvedValue(seed);
        const from = new Web3(rpcUrl).qrl.accounts.seedToAccount(seed).address;
        const balance = await nodeRpc(nodeUrl, "qrl_getBalance", [
          from,
          "latest",
        ]);
        expect(typeof balance === "string" && BigInt(balance) > 0n).toBe(true);

        Object.assign(QRL_PROVIDER.TEST_NET_V3, {
          url: rpcUrl,
          expectedChainId: chainId,
          genesisHash,
        });
        jest
          .spyOn(QrlStore.prototype, "fetchAccounts")
          .mockResolvedValue(undefined);
        jest
          .spyOn(QrlStore.prototype, "validateActiveAccount")
          .mockResolvedValue(undefined);
        jest
          .spyOn(QrlStore.prototype, "fetchQrlPrice")
          .mockResolvedValue(undefined);
        const store = new QrlStore();
        store._Web3 = Web3;
        store._utils = Web3.utils;
        store.activeAccount.accountAddress = from;
        store.qrlAccounts.accounts = [
          { accountAddress: from, accountBalance: "0", source: "seed" },
        ];
        // The store connects on its own right after construction, as in the
        // app: chain id and block 0 verified through the proxy.
        await waitFor(
          "the store to verify the network",
          () =>
            store.qrlConnection.isConnected && !store.qrlConnection.isLoading
              ? true
              : null,
          60_000,
          250,
        );
        expect(store.qrlConnection).toMatchObject({
          blockchain: "TEST_NET_V3",
          isConnected: true,
        });

        // The send screen's call: amount in Quanta, the seed path's fee level.
        await store.signAndSendTransaction(
          from,
          from,
          "0.000001",
          "live fixture",
          "medium",
          FEE_NOT_SHOWN,
        );
        expect(store.transactionStatus.error).toBeNull();
        const txHash = await waitFor(
          "the broadcast hash",
          () => store.transactionStatus.txHash,
          60_000,
        );
        expect(txHash).toMatch(HASH_64);
        expect(
          transactionHistoryStore
            .getSnapshot()
            .entries.find((tx) => tx.hash === txHash),
        ).toMatchObject({ blockchain: "TEST_NET_V3", state: "pending" });

        const state = await waitFor(
          "the receipt",
          () =>
            store.transactionStatus.state === "pending"
              ? null
              : store.transactionStatus.state,
          SEND_TIMEOUT_MS - 120_000,
          2_000,
        );
        expect(state).toBe("confirmed");
        const receipt = store.transactionStatus.receipt;
        expect(receipt?.transactionHash).toBe(txHash);
        expect(receipt?.blockHash).toMatch(HASH_64);
        const confirmed = transactionHistoryStore
          .getSnapshot()
          .entries.find((tx) => tx.hash === txHash);
        expect(confirmed).toMatchObject({
          blockchain: "TEST_NET_V3",
          from,
          to: from,
          amount: "0.000001",
          state: "confirmed",
        });

        // The node holds the transaction under the very hash the wallet recorded.
        const nodeReceipt = await nodeRpc(
          nodeUrl,
          "qrl_getTransactionReceipt",
          [txHash],
        );
        expect(nodeReceipt).toMatchObject({
          transactionHash: txHash,
          status: "0x1",
        });

        // History's own receipt poll, as the History screen runs it, through
        // the proxy: a saved copy of the entry, put back to pending, is
        // confirmed again.
        if (confirmed === undefined)
          throw new Error("History lost the transaction");
        const historyStorage = new MemoryStorage();
        historyStorage.setItem(
          `${HISTORY_KEY_PREFIX}${confirmed.blockchain}:${from.toLowerCase()}:${txHash}`,
          JSON.stringify({
            ...confirmed,
            state: "pending",
            blockNumber: "",
            paidFees: null,
          }),
        );
        const reloaded = new TransactionHistoryStore(() => historyStorage);
        expect(
          reloaded.getSnapshot().entries.find((tx) => tx.hash === txHash)
            ?.state,
        ).toBe("pending");
        const provider = store.qrlInstance;
        if (provider === undefined)
          throw new Error("The store lost its provider");
        await reloaded.reconcile(
          "TEST_NET_V3",
          from,
          { request: (args) => provider.requestManager.send(args) },
          () => false,
        );
        expect(
          reloaded.getSnapshot().entries.find((tx) => tx.hash === txHash),
        ).toMatchObject({
          state: "confirmed",
          blockNumber: confirmed.blockNumber,
        });

        // The receipt poll the extension and phone signers rely on.
        runInAction(() => {
          store.transactionStatus = {
            ...store.transactionStatus,
            state: "pending",
            receipt: null,
          };
        });
        await store.pollForReceipt(txHash);
        await waitFor(
          "the remote-signer receipt poll",
          () => (store.transactionStatus.state === "confirmed" ? true : null),
          60_000,
        );
        expect(store.transactionStatus.receipt?.transactionHash).toBe(txHash);
        store.cancelReceiptPoller();
      },
      SEND_TIMEOUT_MS,
    );
  },
);
