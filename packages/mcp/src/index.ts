#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, readEnv } from "./server.js";

/** Replaced with the package version by the bundler; "dev" when run from source. */
declare const __AZHAR_MCP_VERSION__: string | undefined;
const VERSION = typeof __AZHAR_MCP_VERSION__ === "string" ? __AZHAR_MCP_VERSION__ : "dev";

const USAGE = `azhar-mcp ${VERSION}
MCP server (stdio) for AZHAR GPU compute credits on Robinhood Chain (chain 4663).

Usage:
  npx -y azhar-mcp            start the server on stdio (for MCP clients)
  npx -y azhar-mcp --help     show this help
  npx -y azhar-mcp --version  print the version

Environment (all optional):
  RH_RPC_URL             Robinhood Chain RPC (default https://rpc.mainnet.chain.robinhood.com)
  CREDIT_VAULT           CreditVault address (default: the mainnet deployment)
  AGENT_PRIVATE_KEY      enables sending; without it every tool returns unsigned transactions
  AGENT_MAX_SPEND_USDG   spend cap per call in USDG when signing is enabled (default 25)

Spending also requires confirm=true on the tool call and an amount within AGENT_MAX_SPEND_USDG.
Docs: https://github.com/gayhorse007/AZHAR
`;

async function main() {
  const args = process.argv.slice(2);
  // stdout carries the MCP protocol, so help and version go to stderr.
  if (args.includes("--help") || args.includes("-h")) {
    process.stderr.write(USAGE);
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    process.stderr.write(`${VERSION}\n`);
    return;
  }
  const env = readEnv();
  const server = createServer(env);
  await server.connect(new StdioServerTransport());
  // Status goes to stderr and never includes keys or instance ids.
  process.stderr.write(
    `azhar-mcp ${VERSION} ready (vault: ${env.vault ?? "unset"}, signing: ${env.privateKey ? "enabled" : "disabled"})\n`,
  );
}

main().catch((e) => {
  process.stderr.write(`azhar-mcp failed: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
