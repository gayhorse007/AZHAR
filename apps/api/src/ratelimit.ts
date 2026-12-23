import type { IncomingMessage } from "node:http";

const WINDOW_MS = 60_000;
/** Bounds memory when many addresses arrive in one window. */
const MAX_CLIENTS = 10_000;

/**
 * Fixed-window request limit per client, in memory only. Protects the RPC and vendor APIs behind uncached routes.
 *
 * The client is `X-Real-IP`, which Railway's public edge sets and overwrites. Without that header (local runs, or a
 * host that does not send it) nothing is limited, so visitors behind an unknown proxy are never counted as one.
 */
export function createRateLimiter(limit: number, now: () => number = Date.now) {
  const counts = new Map<string, number>();
  let windowEnds = 0;

  /** Seconds to wait when over the limit, otherwise 0. */
  return function check(req: Pick<IncomingMessage, "headers">): number {
    const ip = req.headers["x-real-ip"];
    if (typeof ip !== "string" || !ip) return 0;
    const t = now();
    if (t >= windowEnds) {
      counts.clear();
      windowEnds = t + WINDOW_MS;
    }
    const n = (counts.get(ip) ?? 0) + 1;
    if (n === 1 && counts.size >= MAX_CLIENTS) counts.delete(counts.keys().next().value!);
    counts.set(ip, n);
    return n > limit ? Math.max(1, Math.ceil((windowEnds - t) / 1000)) : 0;
  };
}
