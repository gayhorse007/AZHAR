# azhar-mcp

MCP server for [AZHAR](https://github.com/gayhorse007/AZHAR): USDG-backed GPU compute credits (AION, KYRO, ORBI, LUMA)
on Robinhood Chain (chain id 4663). Agents can quote, mint and redeem credits, list GPU offers, and rent a Texel GPU
with x402.

By default every tool is read-only or returns **unsigned transactions** for your own wallet to sign. Nothing is sent
unless all three hold: the server was started with `AGENT_PRIVATE_KEY`, the tool call passes `confirm: true`, and the
amount is within `AGENT_MAX_SPEND_USDG`.

## Run

These commands need the package on npm. It is not published yet: until then, build it from the repo
(`pnpm install`, `pnpm --filter @azhar/sdk build`, `pnpm --filter azhar-mcp build`) and run
`node packages/mcp/dist/index.js`.

```sh
npx -y azhar-mcp            # stdio server
npx -y azhar-mcp --help     # usage (printed to stderr; stdout is the MCP protocol)
```

Requires Node.js 20 or newer.

## Client config

```json
{
  "mcpServers": {
    "azhar": { "command": "npx", "args": ["-y", "azhar-mcp"] }
  }
}
```

To let the agent send transactions itself, add an `env` block with `AGENT_PRIVATE_KEY` and `AGENT_MAX_SPEND_USDG`.
Use a dedicated wallet holding only what the agent may spend. The key stays on your machine and is never logged.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `RH_RPC_URL` | `https://rpc.mainnet.chain.robinhood.com` | Robinhood Chain RPC |
| `CREDIT_VAULT` | `0xD5F976509AcB64369BC42Fbc23Cde0965D045458` | CreditVault address |
| `AGENT_PRIVATE_KEY` | unset | Enables sending. Unset: unsigned transactions only. |
| `AGENT_MAX_SPEND_USDG` | `25` | Per-call spend cap when sending is enabled |
| `ATTESTA_VERIFIER_ENABLED` | `false` | Exactly `true` adds two read-only tools, `check_gpu_verdict` and `list_gpu_verdicts` (Attesta onchain verdicts) |

## Tools

`list_credits`, `get_credit_quote`, `list_gpu_offers`, `prepare_mint`, `prepare_redeem_usdg`,
`prepare_redeem_compute`, `launch_texel_gpu`, `check_texel_instance`, `launch_latens_gpu`, `seed_pol`.

`launch_texel_gpu` checks Texel's x402 offer (network `eip155:4663`, asset USDG, `payTo` Texel Credits, amount within
your cap) before it signs. Redemptions always pay USDG to the sending wallet; that wallet then pays the GPU vendor.

## License

MIT
