import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { generatePrivateKey } from "viem/accounts";
import { SpendError, assertSpendAllowed, createServer, readEnv, SERVER_INSTRUCTIONS } from "../src/server.js";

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

  it("returns unsigned seedPol without a key", { timeout: 20_000 }, async () => {
    const client = await connect({});
    const res = await client.callTool({ name: "seed_pol", arguments: { sku: "AION" } });
    expect(res.isError).toBe(true); // vault not configured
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

  it("reads env safely", () => {
    const env = readEnv({ CREDIT_VAULT: "nope", AGENT_PRIVATE_KEY: "0x12" } as NodeJS.ProcessEnv);
    expect(env.vault).toBeUndefined();
    expect(env.privateKey).toBeUndefined();
    expect(readEnv({ CREDIT_VAULT: USER } as NodeJS.ProcessEnv).vault).toBe(USER);
  });
});
