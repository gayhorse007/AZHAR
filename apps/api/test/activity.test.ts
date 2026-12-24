import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { ActivityAction, ActivityItem, ActivityScoreboard, ActivitySnapshot } from "@azhar/sdk";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const WEB = "https://azhar.example.app";
const item = (action: ActivityAction, n: number) => ({ id: `0x${n}:0`, action, blockNumber: n }) as ActivityItem;
const scoreboard: ActivityScoreboard = {
  confirmedTxs: 250,
  creditVaultTxs: 240,
  mints: { count: 130, usdgTotal: "9000000" },
  redemptions: { count: 99, usdgTotal: "5000000" },
  vendorSpends: { count: 11, byVendor: { texel: { count: 6, sku: "AION" }, latens: { count: 5, sku: "KYRO" } } },
  polAccruedUsdg: "123456",
};
const snap = (items: ActivityItem[]): ActivitySnapshot => ({ chainId: 4663, vault: "0x00000000000000000000000000000000000000aa", latestBlock: 9, updatedAt: 1, items, scoreboard });

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function start(refresh: () => Promise<ActivitySnapshot>) {
  const logs: string[] = [];
  server = createApp(loadConfig({ CORS_ALLOWED_ORIGINS: WEB, RH_RPC_URL: "http://127.0.0.1:9" }), { activityFeed: { refresh }, log: (l) => logs.push(l) });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/transactions`, logs };
}

describe("GET /api/transactions", () => {
  it("returns, filters and limits activity, reading the chain once for concurrent callers", async () => {
    let reads = 0;
    const { url, logs } = await start(async () => (reads++, snap([item("mint", 3), item("redeem", 2), item("mint", 1)])));
    const [all, mints, one] = await Promise.all(["", "?action=mint", "?limit=1"].map((q) => fetch(url + q, { headers: { origin: WEB } })));
    expect(all!.status).toBe(200);
    expect(all!.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(all!.headers.get("cache-control")).toBe("public, max-age=15");
    expect(await all!.json()).toMatchObject({ chainId: 4663, stale: false, items: [{ blockNumber: 3 }, { blockNumber: 2 }, { blockNumber: 1 }] });
    expect(((await mints!.json()) as ActivitySnapshot).items.map((i) => i.blockNumber)).toEqual([3, 1]);
    expect(((await one!.json()) as ActivitySnapshot).items).toHaveLength(1);
    expect(reads).toBe(1);
    expect(logs[0]).toMatch(/^GET \/api\/transactions 200/);
  });

  it("returns all-time totals that filters and limits do not change", async () => {
    const { url } = await start(async () => snap([item("mint", 3), item("redeem", 2)]));
    for (const q of ["", "?action=pol", "?limit=1"]) {
      expect(((await (await fetch(url + q)).json()) as ActivitySnapshot).scoreboard).toEqual(scoreboard);
    }
  });

  it("rejects bad parameters, methods and origins", async () => {
    const { url } = await start(async () => snap([]));
    for (const q of ["?action=swap", "?limit=0", "?limit=201", "?limit=x", "?limit="]) expect((await fetch(url + q)).status).toBe(400);
    expect((await fetch(url, { method: "POST" })).status).toBe(405);
    expect((await fetch(url, { headers: { origin: "https://evil.example" } })).status).toBe(403);
  });

  it("answers 502 without leaking details when the chain has never been read, and does not hammer it", async () => {
    let reads = 0;
    const { url } = await start(async () => {
      reads++;
      throw new Error("https://secret-rpc.example/key");
    });
    for (let i = 0; i < 2; i++) {
      const r = await fetch(url);
      expect(r.status).toBe(502);
      expect(await r.json()).toEqual({ error: "Could not read Robinhood Chain" });
    }
    expect(reads).toBe(1);
  });
});

describe("activity cache", () => {
  it("serves the last good result as stale when a later read fails", async () => {
    const { createActivityHandler } = await import("../src/activity.js");
    let ok = true;
    let time = 0;
    const handler = createActivityHandler({ refresh: async () => (ok ? snap([item("mint", 1)]) : Promise.reject(new Error("down"))) }, () => time);
    const call = async () => {
      let body = "";
      await handler({ method: "GET" } as never, { setHeader() {}, writeHead() {}, end: (d: string) => (body = d) } as never, new URL("http://x/api/transactions"));
      return JSON.parse(body) as { stale: boolean; items: unknown[] };
    };
    expect((await call()).stale).toBe(false);
    ok = false;
    expect((await call()).stale).toBe(false);
    time = 14_999;
    expect((await call()).stale).toBe(false);
    time = 15_000;
    expect(await call()).toMatchObject({ stale: true, items: [{ blockNumber: 1 }], scoreboard });
  });
});
