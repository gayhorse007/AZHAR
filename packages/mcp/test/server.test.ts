import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeFunctionData, encodeFunctionResult } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { SpendError, assertSpendAllowed, createServer, readEnv, SERVER_INSTRUCTIONS } from "../src/server.js";
import { ADDRESSES, createAttestaVerifier, creditVaultAbi } from "@azhar/sdk";

const VAULT = "0x00000000000000000000000000000000000000aa";
const USER = "0x00000000000000000000000000000000000000bb";

async function connect(env = {}) {
  const server = createServer(env);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("mcp server", () => {
  it("registers the ten tools and instructions", async () => {
    const client = await connect({ vault: VAULT });
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(
      [
        "check_texel_instance",
        "get_credit_quote",
        "launch_latens_gpu",
        "launch_texel_gpu",
        "list_credits",
        "list_gpu_offers",
        "prepare_mint",
        "prepare_redeem_compute",
        "prepare_redeem_usdg",
        "seed_pol",
      ].sort(),
    );
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS).toMatch(/pro-rata/);
    expect(SERVER_INSTRUCTIONS).toMatch(/user's own wallet/);
    expect(SERVER_INSTRUCTIONS).toMatch(/pays the GPU vendor itself/);
    expect(SERVER_INSTRUCTIONS).toMatch(/confirm=true/);
  });

  it("adds the read-only Attesta tools only when ATTESTA_VERIFIER_ENABLED is exactly true", async () => {
    for (const value of [undefined, "", "false", "1", "TRUE"]) expect(readEnv({ ATTESTA_VERIFIER_ENABLED: value }).attesta).toBeUndefined();
    const on = readEnv({ ATTESTA_VERIFIER_ENABLED: "true" });
    expect(on.attesta).toBeDefined();
    const urls: string[] = [];
    const attesta = createAttestaVerifier({
      fetchImpl: async (url) => {
        urls.push(url);
        return Response.json({ chain_id: 4663, registry: "0xB2c9002fC057d5A7499b7402dB18DB44440b73C0", count: 0, verdicts: [] });
      },
    });
    const client = await connect({ ...on, attesta });
    const tools = (await client.listTools()).tools;
    expect(tools).toHaveLength(12);
    for (const name of ["check_gpu_verdict", "list_gpu_verdicts"]) {
      expect(tools.find((t) => t.name === name)!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    const res = await client.callTool({ name: "list_gpu_verdicts", arguments: { gpu: "h100" } });
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toMatchObject({ summary: null, verdicts: [] });
    expect(urls).toEqual(["https://api.attestagpu.xyz/v1/verdicts?limit=20&gpu=H100"]);
    expect((await client.callTool({ name: "check_gpu_verdict", arguments: { id: "../config" } })).isError).toBe(true);
    expect(urls).toHaveLength(1);
  });

  it("returns unsigned seedPol without a key", { timeout: 20_000 }, async () => {
    // Unreachable local RPC: the tool must still return the unsigned tx without network access.
    const client2 = await connect({ vault: VAULT, rpcUrl: "http://127.0.0.1:9" });
    const ok = await client2.callTool({ name: "seed_pol", arguments: { sku: "AION" } });
    const body = JSON.parse((ok.content as { text: string }[])[0]!.text);
    expect(body.mode).toBe("unsigned");
    expect(body.transactions[0].to.toLowerCase()).toBe(VAULT);
  });

  it("refuses to launch a GPU without a key or confirmation", async () => {
    const client = await connect({ vault: VAULT });
    const res = await client.callTool({
      name: "launch_texel_gpu",
      arguments: { gpu: "h100-sxm", minutes: 10, sshPublicKey: "ssh-ed25519 AAAA x", maxUsdg: "1" },
    });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]!.text).toMatch(/AGENT_PRIVATE_KEY/);
    const keyed = await connect({ vault: VAULT, privateKey: generatePrivateKey() });
    const res2 = await keyed.callTool({
      name: "launch_texel_gpu",
      arguments: { gpu: "h100-sxm", minutes: 10, sshPublicKey: "ssh-ed25519 AAAA x", maxUsdg: "1" },
    });
    expect((res2.content as { text: string }[])[0]!.text).toMatch(/confirm=true/);
  });

  it("enforces the spend cap", () => {
    const env = { privateKey: generatePrivateKey(), maxSpendUsdg: "10" };
    expect(() => assertSpendAllowed(env, 10_000_000n, true)).not.toThrow();
    expect(() => assertSpendAllowed(env, 10_000_001n, true)).toThrow(SpendError);
    expect(() => assertSpendAllowed(env, 1n, false)).toThrow(/confirm/);
    expect(() => assertSpendAllowed({ privateKey: generatePrivateKey() }, 25_000_001n, true)).toThrow(/cap/);
  });

  it("applies the spend cap to redemptions paid to someone else", async () => {
    // Minimal vault RPC: a redemption quoted at 100 USDG, above the 25 USDG default cap.
    const methods: string[] = [];
    const rpc = createHttpServer((req, res) => {
      let raw = "";
      req.on("data", (d) => (raw += d));
      req.on("end", () => {
        const { id, method, params } = JSON.parse(raw);
        methods.push(method);
        let body: object = { error: { code: -32000, message: "unsupported" } };
        if (method === "eth_call" && params[0].to.toLowerCase() === VAULT) {
          const { functionName } = decodeFunctionData({ abi: creditVaultAbi, data: params[0].data });
          const result = { previewRedeem: [100_000_000n, 0n], credit: USER, pool: [USER, 3000, 0, 0, 0n, 0n] }[functionName as "credit"];
          body = { result: encodeFunctionResult({ abi: creditVaultAbi, functionName, result } as never) };
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
      });
    });
    await new Promise<void>((r) => rpc.listen(0, "127.0.0.1", r));
    try {
      const privateKey = generatePrivateKey();
      const client = await connect({ vault: VAULT, privateKey, rpcUrl: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}` });
      const redeem = async (recipient: string, confirm?: boolean) => {
        const r = await client.callTool({ name: "prepare_redeem_usdg", arguments: { sku: "AION", credits: "40", recipient, confirm } });
        return (r.content as { text: string }[])[0]!.text;
      };
      expect(JSON.parse(await redeem(USER)).mode).toBe("unsigned");
      methods.length = 0;
      expect(await redeem(USER, true)).toMatch(/exceeds the spend cap/);
      expect(new Set(methods)).toEqual(new Set(["eth_call"]));
      // To the agent's own wallet nothing is spent: it gets past the cap, to sending (which this RPC refuses).
      expect(await redeem(privateKeyToAccount(privateKey).address, true)).not.toMatch(/spend cap/);
      expect(methods.some((m) => m !== "eth_call")).toBe(true);
    } finally {
      rpc.closeAllConnections();
      rpc.close();
    }
  });

  it("never returns the RPC URL in errors", { timeout: 20_000 }, async () => {
    const client = await connect({ vault: VAULT, rpcUrl: "http://127.0.0.1:9/provider-key" });
    for (const [name, args] of [["get_credit_quote", { sku: "AION", side: "mint", amount: "1" }], ["seed_pol", { sku: "AION" }]] as const) {
      const text = ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text;
      expect(text).toMatch(/failed|error/i);
      expect(text).not.toContain("provider-key");
    }
  });

  it("reads env safely", () => {
    const env = readEnv({ CREDIT_VAULT: "nope", AGENT_PRIVATE_KEY: "0x12" } as NodeJS.ProcessEnv);
    expect(env.vault).toBeUndefined();
    expect(env.privateKey).toBeUndefined();
    expect(readEnv({ CREDIT_VAULT: USER } as NodeJS.ProcessEnv).vault).toBe(USER);
    expect(readEnv({} as NodeJS.ProcessEnv).vault).toBe(ADDRESSES.creditVault);
  });
});
