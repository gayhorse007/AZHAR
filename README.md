# AZHAR

USDG-backed GPU compute credits on Robinhood Chain (chain id 4663).

| Credit | GPU | FLOPX id (onchain) | Texel SKUs | LATENS models |
|---|---|---|---|---|
| AION | NVIDIA H100 | `H100_SXM` | `h100-sxm`, `h100-pcie`, `h100-nvl` | `H100 SXM`, `H100 PCIe`, `H100 NVL` |
| KYRO | NVIDIA H200 | `H200` | `h200-sxm`, `h200-nvl` | `H200` |
| ORBI | NVIDIA A100 | `A100_SXM` | `a100-sxm`, `a100-pcie` | `A100`, `A100 SXM`, `A100 PCIe` |
| LUMA | NVIDIA L40S | `L40S` | `l40s` | `L40S` |

Each credit is a **pro-rata claim on its SKU's USDG reserve**, not a fixed number of GPU-hours. Redeeming `amount` credits pays `amount * reserve[sku] / supply[sku]` USDG minus the fee, so GPU price swings can never make the vault insolvent. What floats is how many GPU-hours a credit buys.

The protocol issues credits, runs the primary market (mint and redeem at the vault) and pays redemptions in USDG. It never leases, buys, resells or provisions GPUs. To turn credits into GPU time, a user redeems to their **own wallet** and that wallet pays the vendor: Texel first via x402, LATENS as backup. There is no database, indexer or keeper, and no server ever holds user keys. Everything runs as contracts plus client-side code, with one optional stateless relay (`apps/api`) for browsers and remote agents.

Owner: `zyan`. **The contracts are deployed on Robinhood Chain mainnet and are unaudited.** See [SECURITY.md](SECURITY.md).

## Quick start for agents

**1. Discover.** One GET returns the chain, contracts, payment schemes, every agent endpoint and the MCP URL:

```sh
curl -s https://api.azhar.trade/.well-known/x402
```

**2. Local MCP over stdio (one line).** Read-only by default: tools return unsigned transactions for your own wallet.

```json
{ "mcpServers": { "azhar": { "command": "node", "args": ["/path/to/AZHAR/packages/mcp/dist/index.js"] } } }
```

Build it from this repo first: `pnpm install`, `pnpm --filter @azhar/sdk build`, `pnpm --filter azhar-mcp build`. The
`azhar-mcp` package is not on npm yet, so do not run `npx azhar-mcp`: until it is published, that name is not ours.

**3. Remote MCP over HTTP.** The hosted server speaks stateless Streamable HTTP at `/mcp` (POST only) and requires a
bearer token from the operator:

```json
{ "mcpServers": { "azhar": { "url": "https://api.azhar.trade/mcp",
  "headers": { "Authorization": "Bearer <MCP_AUTH_TOKEN>" } } } }
```

Signing never happens on the hosted server. Locally it happens only when `AGENT_PRIVATE_KEY` is set, the tool call
passes `confirm: true`, and the amount is within `AGENT_MAX_SPEND_USDG` (default 25).

## Agent integrations

[`integrations/`](integrations/README.md) holds machine-readable discovery files and framework adapters: `llms.txt`,
MCP Registry `server.json`, Smithery config, an ElizaOS plugin and Virtuals GAME tools, with the human submission
steps for each registry.

## Layout

```
contracts/        Foundry: CreditVault, ComputeCredit, tests, deploy scripts
packages/sdk/     TypeScript SDK (viem, @x402/fetch, @x402/evm)
packages/mcp/     stdio MCP server for AI agents, published as `azhar-mcp` (SDK bundled in with esbuild)
apps/web/         Next.js static web app (wagmi + Tailwind), no server routes
apps/api/         optional stateless API: /health, Texel and LATENS CORS proxies, x402 agent API (/.well-known/x402,
                  /api/v1/*: reads, quotes, unsigned tx builders, x402 GPU rent), MCP over Streamable HTTP (Railway)
```

## Contracts

- `ComputeCredit.sol`: an 18-decimal ERC-20, deployed four times by the vault's constructor. Only the vault can mint or burn (`NotVault()`). No owner, pause or upgrades.
- `CreditVault.sol`: holds per-SKU USDG reserves and runs mint, `redeemUsdg` and `redeemToVendor`. It accumulates fees for protocol-owned liquidity (POL), lets anyone seed Uniswap v3 POL with `seedPol` and collect its fees with `collectPolFees`, keeps a vendor label allowlist, and has admin controls behind `Ownable2Step`. There is no admin withdrawal path.

Key rules:

- **Mint:** `fee = ceil(usdgIn * feeBps / 1e4)`. While supply is 0 (or only dead shares remain), shares are priced at the bootstrap price: fresh FLOPX v1, else the last stored bootstrap price, else the owner-set fallback rate, else `NoBootstrapPrice()`. Afterwards `shares = net * (supply + 1e3) / (reserve + 1)`. The first mint sends `1e3` dead shares to `0xdead`.
- **Redeem:** `gross = shares * (reserve + 1) / (supply + 1e3)`. The fee rounds up and the payout is `gross - fee`. Redemptions are never blocked by pause or by the oracle.
- **`redeemToVendor`:** same math, but the USDG always goes to `msg.sender`. `vendor` must be allowlisted and is only an onchain accounting label (emitted in `RedeemedToVendor`). The caller's wallet must then pay Texel or LATENS itself, because both credit the wallet that pays.
- **`seedPol`:** permissionless once `polAccrued >= threshold`. Half of the accrued USDG becomes reserve backing for fee-free vault-minted credits at the current ratio. Those credits are paired with the other half in a full-range position (by default) in the credit/USDG pool, which is created and initialized at the backing price if missing. Seeding reverts if an existing pool's price is more than `maxPoolDeviationBps` (default 1%) from backing. Unused USDG goes back to `polAccrued`; unused credits are burned and their backing returns to `polAccrued`. The position NFT can never leave the vault.
- **`collectPolFees`:** USDG fees go to `polAccrued`. Credit fees are burned and their backing stays in the reserve, so it accrues to holders.
- **Mispriced empty pools:** if a pool was initialized at the wrong price and has no in-range liquidity, `seedPol` moves it to the backing price with a zero-cost swap before adding liquidity (it reverts if the swap would cost anything).
- **No renounce:** `renounceOwnership` is disabled; use the two-step transfer.

Defaults: fee 25 bps (max 200), `maxOracleAge` 2 hours, pool fee 500 with ticks `[-887270, 887270]`, POL threshold 100 USDG.

### Not in the verified spec, left configurable

- **CreditVault address:** deployed on Robinhood Chain mainnet at `0xD5F976509AcB64369BC42Fbc23Cde0965D045458` (see Deployment below). The SDK, MCP server and web app default to it; override with `vault` (SDK), `CREDIT_VAULT` (MCP) or `NEXT_PUBLIC_CREDIT_VAULT` (web).
- **LATENS `accepts` field names:** the verified spec names the two payment options (`evm-transfer`, `latens-escrow-lock`) but not the keys inside each option. The SDK reads the recipient from `payTo` or `recipient`, and **refuses to pay** unless it equals the live `treasury_settlement_address` from `GET /api/v1/agent/status`. The amount always comes from `quote.paymentAmountRaw` and is capped by `maxSpendUsd`. The `latens-escrow-lock` path is exposed only as an ABI (`latensEscrowAbi`), not as an automated flow.
- **Texel instance response shape:** beyond `ssh` and `creditsLastSeconds`, the instance JSON is passed through untyped. `formatSshCommand` accepts either a string or `{ user, host, port }`.
- **Texel `extend`:** sent as an x402-paid POST, with the same 402 verification as launch.
- **Browser CORS (checked 2026-12-20):** `https://texel.run/api/v1/gpus` sends no `Access-Control-Allow-Origin` header, so browsers block the web app's direct Texel calls. Step 1 (`redeemToVendor`) works in the web app; step 2 (x402 to Texel) must run outside the browser via the SDK (`redeemForTexel`) or the MCP server (`launch_texel_gpu`), unless Texel allows the app's origin. The optional `apps/api` service fixes this with a stateless proxy: set `NEXT_PUBLIC_API_URL` on the web app and Texel calls go through `/api/texel/...` (see `DEPLOY.md`, "Hosting: Vercel + Railway"). LATENS has the same problem (checked 2026-12-21: its preflight answers without `Access-Control-Allow-Origin`); with `NEXT_PUBLIC_API_URL` set its calls go through `/api/latens/...`, and while proxied the SDK only pays the pinned `ADDRESSES.latensTreasury`. Without the API the web app disables the LATENS option.

## Build and test

Requirements: Node 20+, pnpm 10, Foundry.

```bash
pnpm install
cd contracts && forge build && forge test -vv
RH_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --match-path 'test/fork/*' -vv
forge snapshot
cd .. && pnpm -r typecheck && pnpm -r test && pnpm --filter @azhar/web build
```

After changing the contracts, regenerate the SDK ABIs:

```bash
cd contracts && forge build && cd .. && node scripts/gen-abi.mjs
```

Windows note: if the repository path is very long, esbuild-based tools (vitest) can fail to start with `ENOENT`. Move the repo to a shorter path, or set `ESBUILD_BINARY_PATH` to a copy of `esbuild.exe` that sits at a short path.

## Deploy (mainnet deployment done; addresses under Deployment)

```bash
cp .env.example .env   # fill OWNER (multisig) and PRIVATE_KEY
set -a && . ./.env && set +a
cd contracts
# Simulation only (writes deployments/4663.dry-run.json, git-ignored):
forge script script/Deploy.s.sol --rpc-url $RH_RPC_URL --sender <deployer>
# Broadcast:
forge script script/Deploy.s.sol --rpc-url $RH_RPC_URL --broadcast --private-key $PRIVATE_KEY
# Optional, right before launch:
forge script script/CreatePools.s.sol --rpc-url $RH_RPC_URL --broadcast --private-key $PRIVATE_KEY
```

`Deploy.s.sol` deploys the vault (and with it the four credits). It sets the FLOPX ids, the fallback rates (FLOPX readings from 2026-12-20: 3.75, 5.006, 1.49 and 1.15 USD per hour) and the Texel and LATENS vendor labels. It then starts a two-step ownership transfer to `OWNER`, which must call `acceptOwnership()`.

Verify on Blockscout:

```bash
forge verify-contract <VAULT> src/CreditVault.sol:CreditVault \
  --chain-id 4663 --verifier blockscout \
  --verifier-url https://robinhoodchain.blockscout.com/api/ \
  --constructor-args $(cast abi-encode "constructor(address,address,address,address,address)" $USDG $FLOPX_ORACLE $UNISWAP_V3_FACTORY $UNISWAP_V3_NPM <DEPLOYER>)

forge verify-contract <AION> src/ComputeCredit.sol:ComputeCredit \
  --chain-id 4663 --verifier blockscout \
  --verifier-url https://robinhoodchain.blockscout.com/api/ \
  --constructor-args $(cast abi-encode "constructor(string,string,address)" "AION H100 Compute Credit" "AION" <VAULT>)
# Repeat for KYRO ("KYRO H200 Compute Credit"), ORBI ("ORBI A100 Compute Credit"), LUMA ("LUMA L40S Compute Credit").
```

## SDK

```ts
import { getVaultState, quoteMint, buildApproveUsdg, buildMint, withSlippage, launchTexelGpu, generateSshKeypair } from "@azhar/sdk";

const cfg = { vault: "0x…" };
const q = await quoteMint("AION", 100_000_000n, cfg); // 100 USDG; compares vault vs Uniswap v3 QuoterV2
const txs = [buildApproveUsdg(100_000_000n, cfg), buildMint({ sku: "AION", usdgIn: 100_000_000n, minSharesOut: withSlippage(q.vault.shares, 50), to: me }, cfg)];
```

`redeemForTexel` / `launchTexelGpu` check `accepts[0]` before signing: `network === "eip155:4663"`, `asset === USDG`, `payTo === TEXEL_CREDITS` and `amount <= maxUsdg`. They then sign with `@x402/evm` (`exact`, EIP-3009) and retry with `PAYMENT-SIGNATURE`. Private keys, SSH private keys and Texel instance ids are never logged or sent anywhere except the vendor endpoints that need them.

## MCP server

`packages/mcp` is the npm package `azhar-mcp` (bin `azhar-mcp`). Its build bundles `@azhar/sdk` into
`dist/index.js` and `dist/server.js` with esbuild, so the published package has no workspace dependency;
`azhar-mcp --help` prints usage to stderr. To publish, run `pnpm publish` from `packages/mcp` (pnpm rewrites the
`workspace:` dev dependency). Config, once published:

```json
{
  "mcpServers": {
    "azhar": {
      "command": "npx",
      "args": ["-y", "azhar-mcp"],
      "env": { "RH_RPC_URL": "https://rpc.mainnet.chain.robinhood.com" }
    }
  }
}
```

From a checkout, use `"command": "node", "args": ["packages/mcp/dist/index.js"]`. `CREDIT_VAULT` defaults to the
mainnet vault.

The tools are `list_credits`, `get_credit_quote`, `list_gpu_offers`, `prepare_mint`, `prepare_redeem_usdg`, `prepare_redeem_compute`, `launch_texel_gpu`, `check_texel_instance`, `launch_latens_gpu` and `seed_pol`. By default they return unsigned transactions. The server signs locally only when `AGENT_PRIVATE_KEY` is set, the call passes `confirm: true`, and the amount is within `AGENT_MAX_SPEND_USDG` (default 25).

## Web app

`apps/web` is a static export (`output: "export"`) with six pages: Dashboard, Mint / Redeem, Redeem for GPU, Liquidity / POL, Activity, and Docs. It reads the chain through the connected wallet's RPC or the public RPC, and every write is signed by the user's wallet. Set `NEXT_PUBLIC_CREDIT_VAULT` before `next build`.

The Activity page and the dashboard strip show decoded `CreditVault` events (mints, redemptions, GPU spends, POL) and refresh every 25 seconds. The Activity page opens with a scoreboard of all-time totals, counted from the vault's deployment block and returned as `scoreboard` with the same feed. A static export has no server routes, so the cached `GET /api/transactions` route lives in `apps/api`; without `NEXT_PUBLIC_API_URL` the page reads the public RPC directly. Both use `createActivityFeed` from the SDK.

Live site: https://www.azhar.trade (Vercel), with the API at https://api.azhar.trade (Railway). Mirror: https://gayhorse007.github.io/AZHAR/ (GitHub Pages, deployed by `.github/workflows/pages.yml` on every push that touches the web app or SDK). For a sub-path host set `PAGES_BASE_PATH` (for example `/AZHAR`) at build time. `scripts/flatten-segments.mjs` runs after `next build` so plain static hosts serve the prefetch files that in-app navigation requests.

## Deployment

Robinhood Chain mainnet (4663), block 26673967. Full record: `contracts/deployments/4663.json`. How it was deployed: `DEPLOY.md`.

| Contract | Address |
| --- | --- |
| CreditVault | `0xD5F976509AcB64369BC42Fbc23Cde0965D045458` |
| AION (H100) | `0xEcDbFc1A3FeD7b904415A4486512464EE31cd1a6` |
| KYRO (H200) | `0x8134Fe7d4e65ad7846a65A942A9CC3002C011DFf` |
| ORBI (A100) | `0xf214130719f7Cc416eaA6b561498e197A0925cFc` |
| LUMA (L40S) | `0xB056721002fBd8594Cea7daDAB154284bba2859D` |

Owner: `0x68080cDadFd3D3EC6A6aF0662dC14A6121FDD7e5`. The contracts are unaudited; see `SECURITY.md`.

Source is verified on Sourcify (`exact_match` for all five): `https://repo.sourcify.dev/4663/0xD5F976509AcB64369BC42Fbc23Cde0965D045458`. Blockscout's verification API sat behind a Cloudflare bot check during deployment, so verification was submitted to Sourcify instead.
