import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import { publicOrigin, type AgentDeps } from "../src/agent.js";
import { decodeFunctionData } from "viem";
import { ADDRESSES, SKUS, attestaVerifier, creditVaultAbi, type VaultState } from "@azhar/sdk";
import { ConfigError, loadConfig, parseOrigins } from "../src/config.js";

const WEB = "https://azhar.example.app";
const TOKEN = "test-token-0123456789abcdef";
// Dummy key of repeated bytes: valid format only, never used on-chain.
const TEST_KEY = `0x${"11".repeat(32)}`;

const ATTESTA = "https://api.attestagpu.xyz";

interface UpstreamCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Attesta = (path: string, signal: AbortSignal) => Response | Promise<Response>;

async function start(env: NodeJS.ProcessEnv, calls: UpstreamCall[] = [], logs: string[] = [], agentDeps?: AgentDeps, attesta?: Attesta) {
  const config = loadConfig({ CORS_ALLOWED_ORIGINS: `${WEB}, http://localhost:3000`, RH_RPC_URL: "http://127.0.0.1:9", ...env });
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers,
      body: init?.body ? Buffer.from(init.body as Uint8Array).toString() : undefined,
    });
    if (url.startsWith(ATTESTA) && attesta) return attesta(url.slice(ATTESTA.length), init!.signal!);
    if (url.endsWith("/instances") && !headers["payment-signature"]) {
      return new Response(JSON.stringify({ error: "payment required" }), {
        status: 402,
        headers: { "content-type": "application/json", "PAYMENT-REQUIRED": "eyJ4NDAyVmVyc2lvbiI6Mn0=", "set-cookie": "a=b" },
      });
    }
    return new Response(JSON.stringify({ open: ["h100"], data: [] }), {
      status: 200,
      headers: { "content-type": "application/json", "set-cookie": "tracking=1", "PAYMENT-RESPONSE": "receipt" },
    });
  };
  const server = createApp(config, { fetchImpl, log: (l) => logs.push(l), agentDeps });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, base, config };
}

const stop = (s: Server) => new Promise<void>((r) => s.close(() => r()));

describe("config", () => {
  it("refuses a private key without both opt-ins", () => {
    expect(() => loadConfig({ AGENT_PRIVATE_KEY: TEST_KEY })).toThrow(ConfigError);
    expect(() => loadConfig({ AGENT_PRIVATE_KEY: TEST_KEY, ALLOW_REMOTE_SIGNING: "true" })).toThrow(/MCP_AUTH_TOKEN/);
    expect(() => loadConfig({ AGENT_PRIVATE_KEY: TEST_KEY, MCP_AUTH_TOKEN: TOKEN })).toThrow(/ALLOW_REMOTE_SIGNING/);
    expect(() => loadConfig({ AGENT_PRIVATE_KEY: "0x12", ALLOW_REMOTE_SIGNING: "true", MCP_AUTH_TOKEN: TOKEN })).toThrow(
      /32-byte/,
    );
  });

  it("enables signing only with key, flag and token", () => {
    const c = loadConfig({ AGENT_PRIVATE_KEY: TEST_KEY, ALLOW_REMOTE_SIGNING: "true", MCP_AUTH_TOKEN: TOKEN });
    expect(c.remoteSigning).toBe(true);
    expect(c.mcpEnv.privateKey).toBe(TEST_KEY);
    const off = loadConfig({ ALLOW_REMOTE_SIGNING: "true", MCP_AUTH_TOKEN: TOKEN });
    expect(off.remoteSigning).toBe(false);
    expect(off.mcpEnv.privateKey).toBeUndefined();
  });

  it("validates port, token and origins", () => {
    expect(loadConfig({}).port).toBe(8080);
    expect(loadConfig({ PORT: "3001" }).port).toBe(3001);
    expect(loadConfig({}).host).toBe("0.0.0.0");
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadConfig({ MCP_AUTH_TOKEN: "short" })).toThrow(/at least/);
    expect([...parseOrigins(" https://a.com/ ,http://localhost:3000")]).toEqual(["https://a.com", "http://localhost:3000"]);
    expect(() => parseOrigins("*")).toThrow(/exact/);
    expect(() => parseOrigins("https://*.vercel.app")).toThrow(/exact/);
    expect(() => parseOrigins("not a url")).toThrow(/invalid/);
  });
});

describe("http api", () => {
  const calls: UpstreamCall[] = [];
  const logs: string[] = [];
  let server: Server;
  let base: string;

  beforeAll(async () => {
    ({ server, base } = await start({}, calls, logs));
  });
  afterAll(() => stop(server));

  it("GET /health", async () => {
    const r = await fetch(`${base}/health`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, corsOrigins: [WEB, "http://localhost:3000"] });
  });

  it("allows listed origins and exposes x402 headers", async () => {
    const r = await fetch(`${base}/health`, { headers: { origin: WEB } });
    expect(r.headers.get("access-control-allow-origin")).toBe(WEB);
    const exposed = r.headers.get("access-control-expose-headers") ?? "";
    for (const h of ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"]) expect(exposed).toContain(h);
  });

  it("refuses other origins, including on preflight", async () => {
    const r = await fetch(`${base}/api/texel/gpus`, { headers: { origin: "https://evil.example" } });
    expect(r.status).toBe(403);
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    const pre = await fetch(`${base}/api/texel/instances`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(pre.status).toBe(403);
  });

  it("answers preflight for x402 headers and refuses unknown headers", async () => {
    const ok = await fetch(`${base}/api/texel/instances`, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type, payment-signature, x-payment",
      },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-headers")).toContain("payment-signature");
    const bad = await fetch(`${base}/api/texel/instances`, {
      method: "OPTIONS",
      headers: { origin: WEB, "access-control-request-method": "POST", "access-control-request-headers": "x-api-key" },
    });
    expect(bad.status).toBe(403);
  });

  it("proxies GET /api/texel/gpus with the query and without cookies", async () => {
    calls.length = 0;
    const r = await fetch(`${base}/api/texel/gpus?region=us`, { headers: { origin: WEB, cookie: "session=secret" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ open: ["h100"], data: [] });
    expect(calls[0]!.url).toBe("https://texel.run/api/v1/gpus?region=us");
    expect(calls[0]!.headers.cookie).toBeUndefined();
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(r.headers.get("payment-response")).toBe("receipt");
    expect(r.headers.get("access-control-allow-origin")).toBe(WEB);
  });

  it("proxies LATENS to its fixed agent API, forwarding only the wallet and payment headers", async () => {
    calls.length = 0;
    const g = await fetch(`${base}/api/latens/offers?model=H100+SXM&limit=10`, { headers: { origin: WEB } });
    expect(g.status).toBe(200);
    expect(g.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(calls[0]!.url).toBe("https://latens.trade/api/v1/agent/offers?model=H100+SXM&limit=10");

    const wallet = "0x68080cDadFd3D3EC6A6aF0662dC14A6121FDD7e5";
    const p = await fetch(`${base}/api/latens/execute`, {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json", "x-latens-wallet": wallet, "x-payment": "abc", authorization: "Bearer x" },
      body: JSON.stringify({ gpuModel: "H100 SXM" }),
    });
    expect(p.status).toBe(200);
    expect(calls[1]!.url).toBe("https://latens.trade/api/v1/agent/execute");
    expect(calls[1]!.headers["x-latens-wallet"]).toBe(wallet);
    expect(calls[1]!.headers["x-payment"]).toBe("abc");
    expect(calls[1]!.headers.authorization).toBeUndefined();

    const pre = await fetch(`${base}/api/latens/execute`, {
      method: "OPTIONS",
      headers: { origin: WEB, "access-control-request-method": "POST", "access-control-request-headers": "content-type, x-latens-wallet, x-payment" },
    });
    expect(pre.status).toBe(204);
    expect((await fetch(`${base}/api/latens/..%2fadmin`, { headers: { origin: WEB } })).status).toBe(400);
  });

  it("forwards the x402 challenge and the payment signature", async () => {
    calls.length = 0;
    const body = JSON.stringify({ gpu: "h100", minutes: 10 });
    const first = await fetch(`${base}/api/texel/instances`, {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json" },
      body,
    });
    expect(first.status).toBe(402);
    expect(first.headers.get("payment-required")).toBe("eyJ4NDAyVmVyc2lvbiI6Mn0=");
    expect(first.headers.get("set-cookie")).toBeNull();

    const second = await fetch(`${base}/api/texel/instances`, {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json", "payment-signature": "signed-payload" },
      body,
    });
    expect(second.status).toBe(200);
    expect(calls[1]!.method).toBe("POST");
    expect(calls[1]!.body).toBe(body);
    expect(calls[1]!.headers["payment-signature"]).toBe("signed-payload");
  });

  it("rejects bad paths, methods and bodies", async () => {
    for (const p of ["..%2f..%2fadmin", "%2e%2e/admin", "x%2f..%2f..%2fadmin", "%5c..%5cadmin", "%2fetc", "a%00b", "%zz"]) {
      expect([400, 404], p).toContain((await fetch(`${base}/api/texel/${p}`)).status);
    }
    expect(calls.some((c) => /admin|etc/.test(c.url))).toBe(false);
    // Normalised by the URL parser to /api/texel/b: still inside the upstream prefix.
    calls.length = 0;
    await fetch(`${base}/api/texel/a/../b`);
    expect(calls[0]?.url).toBe("https://texel.run/api/v1/b");
    calls.length = 0;
    expect((await fetch(`${base}/api/texel/gpus`, { method: "DELETE" })).status).toBe(405);
    const form = await fetch(`${base}/api/texel/instances`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x",
    });
    expect(form.status).toBe(415);
    const big = await fetch(`${base}/api/texel/instances`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(70_000) }),
    });
    expect(big.status).toBe(413);
  });

  it("serves MCP over Streamable HTTP", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("seed_pol");
    expect(client.getInstructions()).toMatch(/confirm=true/);
    await client.close();
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
  });

  it("never logs paths, ids or headers", () => {
    const joined = logs.join("\n");
    expect(joined).not.toMatch(/signed-payload|session=secret|region=us|instances/);
    expect(joined).toMatch(/GET \/api\/texel\/\* 200/);
  });
});

describe("mcp auth", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    ({ server, base } = await start({ MCP_AUTH_TOKEN: TOKEN }));
  });
  afterAll(() => stop(server));

  it("requires the bearer token when configured", async () => {
    const init = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    expect((await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify(init) })).status).toBe(401);
    const wrong = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...headers, authorization: "Bearer nope" },
      body: JSON.stringify(init),
    });
    expect(wrong.status).toBe(401);

    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
      }),
    );
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await client.close();
  });
});

// ---------------------------------------------------------------- agent API (/api/v1, discovery, x402 rent)

const RECIPIENT = "0x00000000000000000000000000000000000000bb";
const CREDIT = "0x00000000000000000000000000000000000000c1";

function vaultState(overrides: Partial<VaultState> = {}): VaultState {
  return {
    sku: "AION",
    credit: CREDIT,
    reserve: 1_000_000_000n,
    supply: 266_000_000_000_000_000_000n,
    backingPerCredit: 3_759_398n,
    polAccrued: 0n,
    polDeployed: 0n,
    polThreshold: 100_000_000n,
    polTokenId: 0n,
    pool: "0x0000000000000000000000000000000000000000",
    poolFee: 500,
    tickLower: -887270,
    tickUpper: 887270,
    feeBps: 25,
    paused: false,
    reference: { price: 3_750_000n, updatedAt: 1_766_300_000, fresh: true },
    impliedHours: 1_000_000_000_000_000_000n,
    uniswap: null,
    ...overrides,
  } as VaultState;
}

function stubDeps(state: VaultState): AgentDeps {
  return {
    sdk: { vault: ADDRESSES.creditVault },
    getVaultState: async () => state,
    quoteMint: async (_s, usdgIn) => ({ usdgIn, vault: { shares: 26_600_000_000_000_000_000n, fee: 250_000n }, uniswap: null, best: "vault" }),
    // What previewRedeem returns at zero supply: virtual shares make it meaningless.
    quoteRedeem: async (_s, shares) => ({ shares, vault: { usdgOut: 99_750_000_000_000_000n, fee: 1n }, uniswap: null, best: "vault" }),
    listTexelGpusForSku: async () => [{ id: "h100-sxm", name: "H100 SXM", vramGb: 80, rateCreditsPerHour: 3, open: true }],
    listLatensOffersForSku: async () => [
      {
        model: "H100 SXM",
        offers: { data: [{ id: "vast:1", provider: "vast", gpu_model: "H100 SXM", gpu_raw_name: "H100 SXM", gpu_count: 1, vram_per_gpu_gb: 80, hourly_price_usd: 1.79, availability_status: "available", region: "US" }] },
      },
    ],
  } as AgentDeps;
}

describe("agent api", () => {
  const calls: UpstreamCall[] = [];
  const logs: string[] = [];
  let server: Server;
  let base: string;
  let emptyServer: Server;
  let emptyBase: string;

  beforeAll(async () => {
    ({ server, base } = await start({}, calls, logs, stubDeps(vaultState())));
    ({ server: emptyServer, base: emptyBase } = await start({}, [], [], stubDeps(vaultState({ supply: 0n, reserve: 0n }))));
  });
  afterAll(async () => {
    await stop(server);
    await stop(emptyServer);
  });

  it("keeps the trust section identical in both llms files", async () => {
    const section = (f: string) => /## Trust & POL mechanics\r?\n[\s\S]*?(?=\r?\n## )/.exec(readFileSync(new URL(`../../web/public/${f}`, import.meta.url), "utf8"))?.[0];
    const text = section("llms.txt");
    expect(text).toContain("MAX_FEE_BPS");
    expect(section("llms-full.txt")).toBe(text);
    const served = await (await fetch(`${base}/llms.txt`)).text();
    expect(served).toContain(text);
    expect(served).toContain("https://www.azhar.trade/.well-known/x402");
  });

  it("serves llms.txt as plain text", async () => {
    const r = await fetch(`${base}/llms.txt`, { headers: { origin: WEB } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(r.headers.get("access-control-allow-origin")).toBe(WEB);
    const text = await r.text();
    expect(text.startsWith("# AZHAR\n")).toBe(true);
    expect(text).toContain("https://api.azhar.trade/.well-known/x402");
    expect(text).toContain(ADDRESSES.creditVault!);
    expect((await fetch(`${base}/llms.txt`, { method: "POST" })).status).toBe(405);
    expect(logs.some((l) => l.includes("/llms.txt 200"))).toBe(true);
  });

  it("builds the manifest mcp url from x-forwarded-proto and Host", async () => {
    const host = new URL(base).host;
    const https = (await (await fetch(`${base}/.well-known/x402`, { headers: { "x-forwarded-proto": "https" } })).json()) as Record<string, any>;
    expect(https.mcp.url).toBe(`https://${host}/mcp`);
    const junk = (await (await fetch(`${base}/.well-known/x402`, { headers: { "x-forwarded-proto": "javascript" } })).json()) as Record<string, any>;
    expect(junk.mcp.url).toBe(`http://${host}/mcp`);
    expect(publicOrigin({ headers: { host: "evil.com/<script>" } })).toBeNull();
    expect(publicOrigin({ headers: { host: "api.azhar.trade", "x-forwarded-proto": "https, http" } })).toBe(
      "https://api.azhar.trade",
    );
    expect(publicOrigin({ headers: {} })).toBeNull();
  });

  it("notes bearer auth in the manifest without exposing the token", async () => {
    const token = "t".repeat(32);
    const { server: s, base: b } = await start({ MCP_AUTH_TOKEN: token }, [], [], stubDeps(vaultState()));
    try {
      const text = await (await fetch(`${b}/.well-known/x402`)).text();
      expect(text).not.toContain(token);
      const m = JSON.parse(text) as Record<string, any>;
      expect(m.mcp.auth).toMatchObject({ type: "bearer", header: "Authorization" });
    } finally {
      await stop(s);
    }
  });

  it("serves the x402 discovery manifest at both paths", async () => {
    for (const p of ["/.well-known/x402", "/api/x402"]) {
      const r = await fetch(`${base}${p}`, { headers: { origin: WEB } });
      expect(r.status).toBe(200);
      expect(r.headers.get("access-control-allow-origin")).toBe(WEB);
      const m = (await r.json()) as Record<string, any>;
      expect(m.chain.chainId).toBe(4663);
      expect(m.contracts.creditVault).toBe(ADDRESSES.creditVault);
      expect(m.contracts.usdg).toBe(ADDRESSES.usdg);
      expect(m.contracts.credits.AION).toBe(CREDIT);
      expect(m.mcp.url).toBe(`${base}/mcp`);
      expect(m.mcp.transport).toBe("streamable-http");
      expect(m.mcp.auth).toBeUndefined();
      expect(m.mcp.local).toMatchObject({ command: "node", args: ["packages/mcp/dist/index.js"] });
      // Unpublished on npm: recommending npx would let whoever claims the name run code on agents' machines.
      expect(JSON.stringify(m)).not.toContain("npx");
      expect(m.payments[0].payTo).toBe(ADDRESSES.texelCredits);
      expect(m.endpoints.map((e: { path: string }) => e.path)).toContain("/api/v1/tx/mint");

      const head = await fetch(`${base}${p}`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toMatch(/^application\/json/);
      expect((await fetch(`${base}${p}`, { method: "POST" })).status).toBe(405);
    }
  });

  it("returns vault and POL state with bigints as strings", async () => {
    const v = (await (await fetch(`${base}/api/v1/vaults`)).json()) as Record<string, any>;
    expect(v.vaults).toHaveLength(SKUS.length);
    expect(v.vaults[0].supply).toBe("266000000000000000000");
    expect(v.vaults[0].uniswap.pool).toBeNull();
    const p = (await (await fetch(`${base}/api/v1/pol`)).json()) as Record<string, any>;
    expect(p.pools[0].pol.threshold).toBe("100000000");
    expect(p.pools[0].uniswap.tickLower).toBe(-887270);
  });

  it("quotes mints and refuses zero-supply redeems instead of returning virtual-share numbers", async () => {
    const m = await fetch(`${base}/api/v1/quote?action=mint&sku=aion&amount=100`);
    expect(m.status).toBe(200);
    expect(((await m.json()) as Record<string, any>).quote.vault.shares).toBe("26600000000000000000");

    const z = await fetch(`${emptyBase}/api/v1/quote?action=redeem&sku=AION&amount=1`);
    expect(z.status).toBe(409);
    const body = (await z.json()) as Record<string, any>;
    expect(body.error).toBe("no_supply");
    expect(JSON.stringify(body)).not.toContain("99750000000000000");

    expect((await fetch(`${base}/api/v1/quote?action=swap&sku=AION&amount=1`)).status).toBe(409);
    expect((await fetch(`${base}/api/v1/quote?action=burn&sku=AION&amount=1`)).status).toBe(400);
    expect((await fetch(`${base}/api/v1/quote?action=mint&sku=XYZ&amount=1`)).status).toBe(400);
    expect((await fetch(`${base}/api/v1/quote?action=mint&sku=AION&amount=-1`)).status).toBe(400);
  });

  it("normalizes Texel and LATENS offers", async () => {
    const t = (await (await fetch(`${base}/api/v1/gpu/offers?provider=texel&sku=AION`)).json()) as Record<string, any>;
    expect(t.offers[0]).toMatchObject({ provider: "texel", id: "h100-sxm", available: true, vramGb: 80 });
    expect(t.offers[0].pricePerHourUsd).toBeCloseTo(2.1, 5);
    const l = (await (await fetch(`${base}/api/v1/gpu/offers?provider=latens&sku=AION`)).json()) as Record<string, any>;
    expect(l.offers[0]).toMatchObject({ provider: "latens", id: "vast:1", gpuModel: "H100 SXM", pricePerHourUsd: 1.79, available: true });
  });

  it("builds unsigned mint and redeem transactions for the caller's own wallet", async () => {
    const post = (b: string, path: string, body: unknown) =>
      fetch(`${b}/api/v1/tx/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const m = await post(base, "mint", { sku: "AION", usdgIn: "100", recipient: RECIPIENT, slippageBps: 50 });
    expect(m.status).toBe(200);
    const mint = (await m.json()) as Record<string, any>;
    expect(mint.chainId).toBe(4663);
    expect(mint.to).toBe(ADDRESSES.creditVault);
    expect(mint.value).toBe("0");
    expect(mint.approvalTx.to).toBe(ADDRESSES.usdg);
    expect(mint.steps).toHaveLength(2);
    const decoded = decodeFunctionData({ abi: creditVaultAbi, data: mint.data });
    expect(decoded.functionName).toBe("mint");
    expect(JSON.stringify(decoded.args, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toContain(RECIPIENT);

    const r = await post(base, "redeem", { sku: "AION", credits: "1", recipient: RECIPIENT });
    expect(r.status).toBe(200);
    expect(((await r.json()) as Record<string, any>).approvalTx).toBeUndefined();

    expect((await post(emptyBase, "redeem", { sku: "AION", credits: "1", recipient: RECIPIENT })).status).toBe(409);
    // More than the whole supply can never be redeemed: refuse instead of quoting past the reserve.
    const over = await post(base, "redeem", { sku: "AION", credits: "1000000000", recipient: RECIPIENT });
    expect(over.status).toBe(409);
    expect(((await over.json()) as Record<string, any>).error).toBe("exceeds_supply");
    expect((await fetch(`${base}/api/v1/quote?action=redeem&sku=AION&amount=1000000000`)).status).toBe(409);

    expect((await post(base, "swap", { sku: "AION", direction: "buy", amountIn: "10", recipient: RECIPIENT })).status).toBe(409);
    expect((await post(base, "pol", { sku: "AION", action: "seed" })).status).toBe(409);
    expect((await post(base, "mint", { sku: "AION", usdgIn: "100", recipient: "nope" })).status).toBe(400);
    expect((await fetch(`${base}/api/v1/tx/mint`)).status).toBe(405);
  });

  it("relays Texel's x402 challenge on /api/v1/gpu/rent and forwards the payment signature", async () => {
    calls.length = 0;
    const body = JSON.stringify({ gpu: "h100-sxm", minutes: 10, sshKey: "ssh-ed25519 AAAAC3Nza test" });
    const first = await fetch(`${base}/api/v1/gpu/rent`, { method: "POST", headers: { origin: WEB, "content-type": "application/json" }, body });
    expect(first.status).toBe(402);
    expect(first.headers.get("payment-required")).toBe("eyJ4NDAyVmVyc2lvbiI6Mn0=");
    expect(first.headers.get("access-control-expose-headers")).toContain("PAYMENT-REQUIRED");
    expect(first.headers.get("set-cookie")).toBeNull();
    expect(calls[0]!.url).toBe("https://texel.run/api/v1/instances");

    const paid = await fetch(`${base}/api/v1/gpu/rent`, {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json", "payment-signature": "c2lnbmVk", cookie: "x=1" },
      body,
    });
    expect(paid.status).toBe(200);
    expect(paid.headers.get("payment-response")).toBe("receipt");
    expect(calls[1]!.headers["payment-signature"]).toBe("c2lnbmVk");
    expect(calls[1]!.headers.cookie).toBeUndefined();

    const bad = (k: Record<string, unknown>) =>
      fetch(`${base}/api/v1/gpu/rent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(k) });
    expect((await bad({ gpu: "h100-sxm", minutes: 5, sshKey: "ssh-ed25519 AAAA" })).status).toBe(400);
    expect((await bad({ gpu: "../x", sshKey: "ssh-ed25519 AAAA" })).status).toBe(400);
    expect((await bad({ gpu: "h100-sxm", sshKey: "-----BEGIN OPENSSH PRIVATE KEY-----" })).status).toBe(400);
  });

  it("logs only fixed route groups for agent routes", () => {
    expect(logs.some((l) => l.includes("/api/v1/tx/*"))).toBe(true);
    expect(logs.join("\n")).not.toMatch(/c2lnbmVk|ssh-ed25519|h100-sxm|0x0{38}bb/);
  });
});

// ---------------------------------------------------------------- Attesta verifier (off by default)

describe("attesta verifications", () => {
  const REGISTRY = "0xB2c9002fC057d5A7499b7402dB18DB44440b73C0";
  const NODE = "0x00000000000000000000000000000000000000Ad";
  const hash = (n: number) => `0x${String(n).padStart(64, "0")}`;
  const result = (code: string, n: number) => ({
    verdict: code, code, deciding_field: null, fields: { throughput: "match" }, independent_validators: 0, flags: [], tx_hash: hash(n), block: n,
  });
  const verdict = (code: string, n: number, gpu = "H100") => ({ job_key: hash(n), market_id: 1, node_index: 0, gpu, gpu_count: 1, ...result(code, n) });
  const list = (...verdicts: unknown[]) => Response.json({ chain_id: 4663, registry: REGISTRY, count: verdicts.length, verdicts });
  const verifierConfig = { chain_id: 4663, contracts: { registry: REGISTRY }, seats: { panel_size: 3 }, fees_attesta: { base_fee: "2000" }, subsidy: { rate_bps: 7000 }, registry: {} };
  const report = { committed: true, commit_tx: hash(2), revealed: false, reveal_tx: null };
  const ON = { ATTESTA_VERIFIER_ENABLED: "true", ATTESTA_PROVIDER_TEXEL: NODE };

  async function run(env: NodeJS.ProcessEnv, attesta: Attesta, fn: (get: (path: string) => Promise<{ status: number; body: any }>, seen: () => string[]) => Promise<void>) {
    const calls: UpstreamCall[] = [];
    const { server, base } = await start(env, calls, [], stubDeps(vaultState()), attesta);
    const get = async (path: string) => {
      const r = await fetch(base + path);
      return { status: r.status, body: await r.json() };
    };
    try {
      await fn(get, () => calls.filter((c) => c.url.startsWith(ATTESTA)).map((c) => c.url.slice(ATTESTA.length)));
    } finally {
      server.closeAllConnections();
      await stop(server);
    }
  }
  const manifestPaths = (m: { endpoints: { path: string }[] }) => m.endpoints.map((e) => e.path).filter((p) => p.includes("verifications"));

  it("does nothing by default: no calls, 503, unchanged offers and manifest", async () => {
    for (const flag of [undefined, "false", "1", "TRUE"]) {
      await run({ ATTESTA_VERIFIER_ENABLED: flag, ATTESTA_PROVIDER_TEXEL: NODE }, () => list(verdict("match", 1)), async (get, seen) => {
        for (const path of ["/api/v1/verifications", "/api/v1/verifications/job_1"]) {
          expect(await get(path)).toEqual({ status: 503, body: { enabled: false, error: "Attesta verifier is disabled" } });
        }
        for (const provider of ["texel", "latens"]) {
          const offers = await get(`/api/v1/gpu/offers?sku=AION&provider=${provider}`);
          expect(offers.status).toBe(200);
          expect(JSON.stringify(offers.body)).not.toContain("verification");
        }
        expect(manifestPaths((await get("/.well-known/x402")).body)).toEqual([]);
        expect(seen()).toEqual([]);
      });
    }
  });

  it("returns verdicts, a summary and explorer links when enabled, and caches them", async () => {
    const attesta: Attesta = (path) => {
      if (path === "/v1/verifier/config") return Response.json(verifierConfig);
      if (path.startsWith("/v1/verdicts?")) return list(verdict("match", 9), verdict("mismatch", 8), verdict("insufficient_evidence", 7), verdict("match", 6, "H200"));
      if (path.endsWith(hash(404))) return Response.json({ error: { code: "not_found", message: "no rental with that job key" } }, { status: 404 });
      return Response.json({
        chain_id: 4663, registry: REGISTRY, job_key: hash(5), status: "open", buyer: NODE, gpu: "H100", registered_tx: hash(1), reports: { provider: report, buyer: report }, result: null,
      });
    };
    await run(ON, attesta, async (get, seen) => {
      const all = await get("/api/v1/verifications?provider=texel&limit=50");
      expect(all.status).toBe(200);
      expect(all.body).toMatchObject({ enabled: true, registry: REGISTRY, verifier: { seats: { panel_size: 3 } } });
      expect(all.body.summary).toEqual({ totalVerdicts: 4, matches: 2, mismatches: 1, matchRate: 0.5, latestVerdictId: hash(9), latestVerdictBlock: 9, latestVerdictAt: null });
      expect(all.body.verdicts[0].explorerUrl).toBe(`https://robinhoodchain.blockscout.com/tx/${hash(9)}`);
      await get("/api/v1/verifications?provider=texel&limit=50");
      expect(seen().sort()).toEqual([`/v1/verdicts?limit=50&provider=${NODE.toLowerCase()}`, "/v1/verifier/config"]);

      const one = await get(`/api/v1/verifications/${hash(5)}`);
      expect(one.body).toMatchObject({ enabled: true, registry: REGISTRY, verdict: { status: "open", result: null } });
      expect(one.body.explorer).toMatchObject({ registered: `https://robinhoodchain.blockscout.com/tx/${hash(1)}`, finalized: null });
      expect(await get(`/api/v1/verifications/${hash(404)}`)).toMatchObject({ status: 404, body: { enabled: true, verdict: null } });
      expect((await get("/api/v1/verifications/..%2fconfig")).status).toBe(400);
      expect((await get("/api/v1/verifications?limit=101")).status).toBe(400);
      // No node address is configured for LATENS, so its name cannot be looked up.
      expect((await get("/api/v1/verifications?provider=latens")).status).toBe(400);

      // Offers count only this vendor's verdicts on this credit's GPU.
      const offers = await get("/api/v1/gpu/offers?sku=AION&provider=texel");
      expect(offers.body.offers[0].verification).toMatchObject({ source: "attesta", registry: REGISTRY, summary: { totalVerdicts: 3, matches: 1 } });
      expect((await get("/api/v1/gpu/offers?sku=AION&provider=latens")).body.offers[0].verification).toBeNull();
      // Attesta cannot verify A100s, so it is not asked.
      const before = seen().length;
      expect((await get("/api/v1/gpu/offers?sku=ORBI&provider=texel")).body.offers[0].verification).toBeNull();
      expect(seen()).toHaveLength(before);
      expect(manifestPaths((await get("/.well-known/x402")).body)).toEqual(["/api/v1/verifications", "/api/v1/verifications/:id"]);
    });
  });

  it("handles no verdicts yet", async () => {
    await run(ON, (path) => (path.includes("config") ? Response.json(verifierConfig) : list()), async (get) => {
      expect((await get("/api/v1/verifications")).body).toMatchObject({ enabled: true, summary: null, verdicts: [] });
      expect((await get("/api/v1/gpu/offers?sku=AION")).body.offers[0].verification).toBeNull();
    });
  });

  it("keeps offers working when Attesta fails, hangs or answers for another registry", async () => {
    const hang: Attesta = (_path, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const wrong: Attesta = () => Response.json({ chain_id: 4663, registry: NODE, count: 1, verdicts: [verdict("match", 1)] });
    const broken: Attesta[] = [() => new Response("oops", { status: 500 }), hang, wrong];
    await Promise.all(
      broken.map((attesta) =>
        run(ON, attesta, async (get) => {
          const started = Date.now();
          const offers = await get("/api/v1/gpu/offers?sku=AION");
          expect(offers.status).toBe(200);
          expect(offers.body.offers[0]).toMatchObject({ id: "h100-sxm", verification: null });
          expect(Date.now() - started).toBeLessThan(2_000);
          expect(await get("/api/v1/verifications")).toEqual({ status: 200, body: { enabled: true, verdicts: [], error: "attesta unavailable" } });
          expect((await get("/api/v1/verifications/job_1")).body).toEqual({ enabled: true, verdict: null, error: "attesta unavailable" });
        }),
      ),
    );
  }, 15_000);

  it("gives the routes and the MCP tools this SDK's client, not the copy bundled in the MCP package", () => {
    expect(loadConfig({ ATTESTA_VERIFIER_ENABLED: "true" }).mcpEnv.attesta).toBe(attestaVerifier);
    expect(loadConfig({}).mcpEnv.attesta).toBeUndefined();
  });

  it("rejects a malformed vendor address only when enabled", () => {
    expect(() => loadConfig({ ATTESTA_VERIFIER_ENABLED: "true", ATTESTA_PROVIDER_TEXEL: "texel" })).toThrow(ConfigError);
    expect(() => loadConfig({ ATTESTA_PROVIDER_TEXEL: "texel" })).not.toThrow();
  });
});
