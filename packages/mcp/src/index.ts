#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, readEnv } from "./server.js";

async function main() {
  const env = readEnv();
  const server = createServer(env);
  await server.connect(new StdioServerTransport());
  // stdout carries the protocol; status goes to stderr and never includes keys or instance ids.
  process.stderr.write(
    `azhar-mcp ready (vault: ${env.vault ?? "unset"}, signing: ${env.privateKey ? "enabled" : "disabled"})\n`,
  );
}

main().catch((e) => {
  process.stderr.write(`azhar-mcp failed: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
