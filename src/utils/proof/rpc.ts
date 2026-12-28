import { isRecord } from "@/utils/guards";

const TIMEOUT = 12_000;
const PAUSE = 900;

export interface Reply {
  result: unknown;
  /** The server's clock in milliseconds, or this device's when it is not told. */
  now: number;
}

async function once(
  url: string,
  method: string,
  params: readonly unknown[],
): Promise<Reply> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(TIMEOUT),
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error(`The network answered with ${response.status}`);
  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    !("result" in body) ||
    (body["error"] !== undefined && body["error"] !== null)
  )
    throw new Error("The network answered with an error");
  const date = Date.parse(response.headers.get("date") ?? "");
  return { result: body["result"], now: Number.isNaN(date) ? Date.now() : date };
}

/** One question to the network, asked a second time when the first got no answer. */
export async function ask(
  url: string,
  method: string,
  params: readonly unknown[],
): Promise<Reply> {
  try {
    return await once(url, method, params);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, PAUSE));
    return once(url, method, params);
  }
}
