import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createRateLimiter } from "../src/ratelimit.js";

const from = (ip?: string) => ({ headers: ip ? { "x-real-ip": ip } : {} });

describe("rate limiter", () => {
  it("counts each client separately and resets every minute", () => {
    let t = 0;
    const check = createRateLimiter(2, () => t);
    expect([check(from("a")), check(from("a")), check(from("b"))]).toEqual([0, 0, 0]);
    t = 15_000;
    expect(check(from("a"))).toBe(45);
    expect(check(from("b"))).toBe(0);
    t = 60_000;
    expect(check(from("a"))).toBe(0);
  });

  it("does not limit when the client address is unknown", () => {
    const check = createRateLimiter(1);
    for (let i = 0; i < 5; i++) expect(check(from())).toBe(0);
  });

  it("answers 429 with CORS and Retry-After on uncached routes only", async () => {
    const web = "https://azhar.example.app";
    const server = createApp(loadConfig({ CORS_ALLOWED_ORIGINS: web, RH_RPC_URL: "http://127.0.0.1:9" }), {
      rateLimit: 1,
      log: () => {},
      fetchImpl: async () => new Response("<script>1</script>", { headers: { "content-type": "text/html" } }),
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const get = (path: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers: { origin: web, "x-real-ip": "1.2.3.4" } });
      const ok = await get("/api/texel/gpus");
      expect(ok.status).toBe(200);
      // Vendor HTML must stay inert on this origin.
      expect(ok.headers.get("content-security-policy")).toContain("sandbox");
      const over = await get("/api/texel/gpus");
      expect(over.status).toBe(429);
      expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(over.headers.get("access-control-allow-origin")).toBe(web);
      expect((await get("/health")).status).toBe(200);
      expect((await get("/llms.txt")).status).toBe(200);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
