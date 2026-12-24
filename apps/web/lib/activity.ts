"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createPublicClient, http, type PublicClient } from "viem";
import { createActivityFeed, robinhoodChain, type ActivityFeed, type ActivityScoreboard, type ActivitySnapshot } from "@azhar/sdk";
import { API_URL, RPC_URL, VAULT } from "./config";

export const ACTIVITY_REFRESH_MS = 25_000;
/** `scoreboard` is missing when the API is still on a build from before it existed. */
export type Activity = Omit<ActivitySnapshot, "scoreboard"> & { scoreboard?: ActivityScoreboard; stale?: boolean };

let feed: ActivityFeed | undefined;

/** The API caches and decodes for every visitor. Builds without an API (e.g. GitHub Pages) read the public RPC. */
async function fetchActivity(signal: AbortSignal): Promise<Activity> {
  if (!API_URL) {
    feed ??= createActivityFeed({
      vault: VAULT,
      publicClient: createPublicClient({ chain: robinhoodChain, transport: http(RPC_URL, { batch: { batchSize: 50 } }) }) as PublicClient,
    });
    return feed.refresh();
  }
  const res = await fetch(`${API_URL}/api/transactions?limit=200`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(res.status === 502 ? "Robinhood Chain did not respond" : `The activity service answered ${res.status}`);
  return (await res.json()) as Activity;
}

/** Live vault activity, shared by the Activity page and the dashboard strip. Polling stops while the tab is hidden. */
export function useActivity() {
  return useQuery({
    queryKey: ["activity"],
    queryFn: ({ signal }) => fetchActivity(signal),
    refetchInterval: ACTIVITY_REFRESH_MS,
    retry: 1,
  });
}

/** Current unix seconds, ticking so relative times stay right between refreshes. */
export function useNow(everyMs = 5_000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
