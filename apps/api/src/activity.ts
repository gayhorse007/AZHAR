import type { IncomingMessage, ServerResponse } from "node:http";
import type { ActivityAction, ActivityFeed, ActivitySnapshot } from "@azhar/sdk";
import { HttpError, sendJson } from "./http.js";

/**
 * GET /api/transactions: decoded CreditVault activity (mints, redemptions, GPU spends, POL), newest first,
 * with all-time totals in `scoreboard`. `action` and `limit` narrow `items` only, never the totals.
 *
 * The chain is read at most once per CACHE_MS however many visitors poll. When a read fails, the last good result is
 * returned with `stale: true`; with nothing to fall back on the answer is 502. In memory only, nothing is stored.
 */

export const ACTIVITY_PATH = "/api/transactions";
const CACHE_MS = 15_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const ACTIONS: readonly ActivityAction[] = ["mint", "redeem", "gpu_spend", "pol"];

export function createActivityHandler(feed: ActivityFeed, now: () => number = Date.now) {
  let last: ActivitySnapshot | undefined;
  let failed = false;
  let readAt = -Infinity;
  let reading: Promise<void> | undefined;

  function update(): Promise<void> {
    if (now() - readAt < CACHE_MS) return Promise.resolve();
    reading ??= feed
      .refresh()
      .then(
        (s) => {
          last = s;
          failed = false;
        },
        () => {
          failed = true;
        },
      )
      .finally(() => {
        readAt = now(); // Failures count too, so an RPC outage is not hammered.
        reading = undefined;
      });
    return reading;
  }

  return async function handleActivity(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");

    const action = url.searchParams.get("action");
    if (action !== null && !ACTIONS.includes(action as ActivityAction)) {
      throw new HttpError(400, `action must be one of ${ACTIONS.join(", ")}`);
    }
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
    if (rawLimit === "" || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new HttpError(400, `limit must be a whole number from 1 to ${MAX_LIMIT}`);
    }

    await update();
    if (!last) throw new HttpError(502, "Could not read Robinhood Chain");
    const items = action ? last.items.filter((i) => i.action === action) : last.items;
    res.setHeader("Cache-Control", `public, max-age=${CACHE_MS / 1000}`);
    sendJson(res, 200, { ...last, stale: failed, items: items.slice(0, limit) });
  };
}
