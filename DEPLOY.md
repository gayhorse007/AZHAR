# Deploying to Robinhood Chain mainnet (chain id 4663)

This guide deploys `CreditVault` and its four credit tokens (AION, KYRO, ORBI, LUMA), verifies them on Blockscout,
hands ownership to your owner wallet, and points the web app, SDK and MCP server at the new vault.

> **Before you start:** the contracts are unaudited (see `SECURITY.md`) and will hold real USDG. A deployment
> cannot be undone or edited: a fix means deploying a new vault. Consider a small soft launch first.

Commands are PowerShell, run from the repo root unless a step says otherwise.

---

## 1. Prerequisites

| Need | How to check |
| --- | --- |
| Foundry (`forge`, `cast`) | `forge --version` (built and tested with 1.11.0) |
| Node 20+ and pnpm 10 | `node -v`, `pnpm -v` (only for the web app, SDK and MCP steps) |
| The repo with its submodule | `git submodule update --init --recursive` |
| Contract dependencies | `pnpm install` (OpenZeppelin is installed from npm into `contracts/node_modules`) |

If Foundry is installed but not on your `PATH` in this shell:

```powershell
$env:Path += ";$HOME\.foundry\bin"
```

## 2. Decide on two wallets

- **Deployer:** signs the deployment. It pays gas and is the owner only for the few setup calls inside the
  deploy script. Fund it with a little ETH on Robinhood Chain. The last simulation used about 7.9M gas
  (roughly 0.0003 ETH); keep a buffer, for example 0.002 ETH.
- **Owner:** the long-term admin (fees, oracle settings, vendors, pause). Ideally a hardware wallet or a multisig.
  It needs a little ETH too, for one `acceptOwnership()` call.

They can be the same address. In that case the script skips the ownership transfer and step 7 is not needed.

The deployer needs ETH **on Robinhood Chain**, not on Ethereum mainnet. Bridge it with the chain's official bridge
and check the balance:

```powershell
cast balance 0xYourDeployerAddress --rpc-url https://rpc.mainnet.chain.robinhood.com --ether
```

## 3. Put the deployer key in an encrypted Foundry keystore

Never put a private key in `.env`, in the repo, or on the command line. Import it once into Foundry's keystore.
It asks for the key and a password in your terminal and stores the key encrypted under `~\.foundry\keystores`:

```powershell
cast wallet import deployer --interactive
```

Check it:

```powershell
cast wallet list
cast wallet address --account deployer
```

(With a Ledger, run the forge commands with `--ledger` in place of `--account deployer`.)

## 4. Pre-flight checks

Run the full test suite, including the fork tests against live mainnet:

```powershell
cd contracts
forge build
forge test
$env:RH_RPC_URL = "https://rpc.mainnet.chain.robinhood.com"
forge test --match-path "test/fork/*" -vv
cd ..
```

All tests should pass and none of the fork tests should be skipped.

Confirm the live dependencies the vault is wired to (all from `.env.example`, verified 2026-12-20):

```powershell
$rpc = "https://rpc.mainnet.chain.robinhood.com"
cast chain-id --rpc-url $rpc                                                        # 4663
cast call 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168 "decimals()(uint8)" --rpc-url $rpc   # USDG: 6
cast code 0xc2d1cacea37a0bc7f25e3396f69608f52cab50d5 --rpc-url $rpc | Measure-Object -Character  # FLOPX v1 has code
```

## 5. Dry run (simulates against live mainnet, sends nothing)

```powershell
.\scripts\deploy-mainnet.ps1 -Owner 0xYourOwnerAddress -DryRun
```

The script:

1. loads the verified addresses from `.env.example`,
2. prints the deployer address, its ETH balance, the owner and the chain id,
3. runs `forge script script/Deploy.s.sol` without `--broadcast`.

You will be asked for the keystore password. Check that:

- the chain id is **4663**,
- the deployer balance covers the "Estimated amount required" line,
- the output ends with `SIMULATION COMPLETE`,
- `contracts/deployments/4663.dry-run.json` shows the right `deployer` and `pendingOwner`.

The dry-run file is ignored by git. Delete it when you are done.

## 6. Deploy for real

```powershell
.\scripts\deploy-mainnet.ps1 -Owner 0xYourOwnerAddress
```

This broadcasts the transactions and verifies the source on Blockscout. In order, the deployment:

1. deploys `CreditVault`, which deploys the four `ComputeCredit` tokens in its constructor (the deployer is the
   temporary owner),
2. sets the FLOPX feed ids: AION → `H100_SXM`, KYRO → `H200`, ORBI → `A100_SXM`, LUMA → `L40S`,
3. sets the fallback rates (USD per GPU-hour, used only if FLOPX is stale or failing at a SKU's first mint):
   3.75 / 5.006 / 1.49 / 1.15,
4. allowlists the vendors Texel Credits (`0x0F9C…45f0`) and LATENS Escrow (`0x4a1E…6a81`),
5. starts the two-step ownership transfer to `-Owner`,
6. writes every address to `contracts/deployments/4663.json`.

If verification fails (Blockscout can lag), the contracts are still deployed. Retry verification alone from
`contracts/`, using the address from `4663.json`:

```powershell
cd contracts
$vault = (Get-Content deployments/4663.json | ConvertFrom-Json).CreditVault
$ctorArgs = cast abi-encode "constructor(address,address,address,address,address)" `
  0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168 0xc2d1cacea37a0bc7f25e3396f69608f52cab50d5 `
  0x1f7d7550b1b028f7571e69a784071f0205fd2efa 0x73991a25c818bf1f1128deaab1492d45638de0d3 `
  (Get-Content deployments/4663.json | ConvertFrom-Json).deployer
forge verify-contract $vault src/CreditVault.sol:CreditVault --chain 4663 `
  --verifier blockscout --verifier-url https://robinhoodchain.blockscout.com/api/ `
  --constructor-args $ctorArgs --watch
cd ..
```

The credit tokens are created by the vault, so Blockscout usually matches them automatically once the vault is
verified. If not, verify each with `src/ComputeCredit.sol:ComputeCredit` and constructor
`(string name, string symbol, address vault)`.

## 7. Accept ownership from the owner wallet

Until this is done, the deployer is still the owner and the owner wallet is only `pendingOwner`.

```powershell
$rpc = "https://rpc.mainnet.chain.robinhood.com"
$vault = (Get-Content contracts/deployments/4663.json | ConvertFrom-Json).CreditVault
cast wallet import owner --interactive     # skip if the owner is a Ledger or a multisig
cast send $vault "acceptOwnership()" --account owner --rpc-url $rpc
```

From a multisig (for example a Safe), submit a transaction to the vault address calling `acceptOwnership()` with no
arguments.

`renounceOwnership()` is disabled on purpose; to change owners later, use `transferOwnership` + `acceptOwnership`.

## 8. Check the live deployment

```powershell
$rpc = "https://rpc.mainnet.chain.robinhood.com"
$d = Get-Content contracts/deployments/4663.json | ConvertFrom-Json
cast call $d.CreditVault "owner()(address)" --rpc-url $rpc              # your owner
cast call $d.CreditVault "pendingOwner()(address)" --rpc-url $rpc       # 0x000...000
cast call $d.CreditVault "feeBps()(uint16)" --rpc-url $rpc              # 25
cast call $d.CreditVault "isVendor(address)(bool)" 0x0F9Ca8534Fe3E2282d3E483861319381219445f0 --rpc-url $rpc  # true
cast call $d.CreditVault "isVendor(address)(bool)" 0x4a1E1fa45ad73CFD51850cEE668C80FdD68E6a81 --rpc-url $rpc  # true
cast call $d.CreditVault "paused()(bool)" --rpc-url $rpc                # false
# Sku: 0 AION, 1 KYRO, 2 ORBI, 3 LUMA -> (price 6 dec, updatedAt, fresh)
0..3 | ForEach-Object { cast call $d.CreditVault "referencePrice(uint8)(uint256,uint256,bool)" $_ --rpc-url $rpc }
cast call $d.AION "symbol()(string)" --rpc-url $rpc                     # AION
```

All four reference prices should be non-zero and `fresh = true`.

## 9. Pools (optional)

You do not need to create the Uniswap pools up front. The first `seedPol` for a SKU creates and initializes the
pool at the backing price, and it can also re-price an empty pool that someone initialized at a wrong price.
To create them anyway right before launch:

```powershell
cd contracts
forge script script/CreatePools.s.sol --rpc-url https://rpc.mainnet.chain.robinhood.com --account deployer --broadcast
cd ..
```

Liquidity only arrives when accrued fees for a SKU reach its seeding threshold (default 100 USDG) and someone calls
`seedPol`.

## 10. Soft launch: first mint and redeem

From any wallet holding USDG on Robinhood Chain, mint a small amount of one credit. The first mint of each SKU
locks 1,000 base units (1e-15 of a credit) to `0xdead`, which is negligible.

```powershell
$rpc = "https://rpc.mainnet.chain.robinhood.com"
$d = Get-Content contracts/deployments/4663.json | ConvertFrom-Json
$me = cast wallet address --account owner
cast send $d.USDG "approve(address,uint256)" $d.CreditVault 10000000 --account owner --rpc-url $rpc         # 10 USDG
cast call $d.CreditVault "previewMint(uint8,uint256)(uint256,uint256)" 0 10000000 --rpc-url $rpc          # expected credits, fee
cast send $d.CreditVault "mint(uint8,uint256,uint256,address)" 0 10000000 0 $me --account owner --rpc-url $rpc
cast call $d.AION "balanceOf(address)(uint256)" $me --rpc-url $rpc
```

For anything larger than a test, pass a real `minSharesOut` (for example 99% of `previewMint`) instead of `0`.
Then redeem part of it back with `redeemUsdg(uint8 sku, uint256 shares, uint256 minUsdgOut, address to)`
and confirm the USDG arrives.

## 11. Point the apps at the vault

**Web app** (static; the address is public and baked into the build):

```powershell
Copy-Item apps/web/.env.example apps/web/.env.local
# edit apps/web/.env.local:  NEXT_PUBLIC_CREDIT_VAULT=<CreditVault from 4663.json>
pnpm --filter @azhar/web build
```

Host the `apps/web/out` folder on any static host. For Vercel (web) and Railway (API), see
"Hosting: Vercel + Railway" below.

**MCP server:** set `CREDIT_VAULT` in its environment (see the MCP section of `README.md`).
Leave `AGENT_PRIVATE_KEY` unset unless the agent should sign for itself, and then also set `AGENT_MAX_SPEND_USDG`.

**SDK:** pass `vault: "<CreditVault address>"` in the SDK config.

## 12. Record the deployment

Commit the public deployment record (it contains addresses only, no secrets):

```powershell
git add contracts/deployments/4663.json scripts/deploy-mainnet.ps1
git commit -m "Record Robinhood Chain mainnet deployment"
git push
```

Never commit `.env`, `.env.local`, the dry-run file, or anything from `~\.foundry\keystores`.

---

## Hosting: Vercel (web) + Railway (API)

The protocol itself stays non-custodial: the contracts hold the USDG, and every user transaction is signed by the
user's wallet in the browser. The two hosted pieces only serve code and relay requests:

| Piece | Where | Holds state? | Holds keys? |
| --- | --- | --- | --- |
| `apps/web` (static Next.js export) | Vercel | no | no |
| `apps/api` (`/health`, Texel and LATENS proxies, agent API, MCP over HTTP) | Railway | no (no database, no volume) | no, unless you explicitly enable remote signing |

Deploy the API first, so you know its URL when you configure the web app.

### A. Railway: the API

1. **Create the service.** In Railway, choose **New Project → Deploy from GitHub repo** and pick the AZHAR repo.
   Leave the root directory empty (the repo root). Railway reads `railway.toml`, which builds `Dockerfile.railway`,
   starts `node apps/api/dist/index.js` and health-checks `/health`.
2. **Set the variables** (service → **Variables**). The full list with comments is in `apps/api/.env.example`:

   | Variable | Value |
   | --- | --- |
   | `CORS_ALLOWED_ORIGINS` | Your Vercel domain and local dev, e.g. `https://azhar.vercel.app,http://localhost:3000`. Exact origins only; no wildcards. Fill in the Vercel domain after step B, then redeploy. |
   | `RH_RPC_URL` | `https://rpc.mainnet.chain.robinhood.com` |
   | `MCP_AUTH_TOKEN` | A random secret of at least 24 characters. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Without it, `/mcp` is open to anyone (it still only returns unsigned transactions). |
   | `CREDIT_VAULT` | Optional. Defaults to `0xD5F976509AcB64369BC42Fbc23Cde0965D045458`. |
   | `ATTESTA_VERIFIER_ENABLED` | Leave unset (off). See [Attesta verification](#attesta-verification-off-by-default). |

   Do **not** set `PORT`: Railway provides it. Do **not** set `AGENT_PRIVATE_KEY`; the server refuses to start with a
   key unless `ALLOW_REMOTE_SIGNING=true` and `MCP_AUTH_TOKEN` are also set, and even then only use a dedicated agent
   wallet holding small amounts.
3. **Expose it.** Service → **Settings → Networking → Generate Domain**. Note the URL, for example
   `https://azhar-api-production.up.railway.app`.
4. **Check it:**

   ```powershell
   $api = "https://azhar-api-production.up.railway.app"   # your Railway URL
   curl.exe -s "$api/health"                              # {"ok":true,"corsOrigins":[...]}
   curl.exe -s "$api/api/texel/gpus"                     # Texel's GPU list, proxied
   curl.exe -s "$api/api/latens/status"                  # LATENS status, proxied
   curl.exe -s -o NUL -w "%{http_code}`n" -H "Origin: https://evil.example" "$api/health"   # 403
   ```

   The deploy logs should show one line such as
   `azhar-api listening on 0.0.0.0:8080 | cors: ... | mcp auth: token | signing: disabled`.

**Agents over HTTP:** `GET $api/.well-known/x402` lists every agent endpoint (`/api/v1/vaults`, `/quote`, `/pol`,
`/gpu/offers`, `POST /api/v1/tx/*` for unsigned transactions, and `POST /api/v1/gpu/rent`, which relays Texel's x402
challenge). Quick check: `curl.exe -s "$api/.well-known/x402"`.

The manifest's `mcp.url` is absolute (built from `x-forwarded-proto` and `Host`), and `mcp.auth` says a bearer token
is needed when `MCP_AUTH_TOKEN` is set (the token itself is never shown). Agents without a token can run the same
tools locally with `npx -y azhar-mcp` (see "Quick start for agents" in README.md).

**Remote MCP clients** connect to `$api/mcp` (Streamable HTTP, stateless, POST only) with the header
`Authorization: Bearer <MCP_AUTH_TOKEN>`. Example client config:

```json
{ "mcpServers": { "azhar": { "url": "https://api.azhar.trade/mcp",
  "headers": { "Authorization": "Bearer <MCP_AUTH_TOKEN>" } } } }
```

### B. Vercel: the web app

1. **Import the repo.** In Vercel, choose **Add New → Project** and import the AZHAR repo.
   - **Root Directory:** either works, because Vercel reads the `vercel.json` inside the Root Directory:
     - repo root (`./`): uses `/vercel.json`, output `apps/web/out`;
     - `apps/web`: uses `apps/web/vercel.json`, output `out`. Keep **Include files outside the root directory in
       the Build Step** enabled (the default), since the build needs `packages/sdk`.
   - Both files set install `pnpm install --frozen-lockfile`, build the SDK then the site, and framework preset none
     (a static export).
   - **Framework Preset:** Other. Clear any **Build Command**, **Output Directory** or **Install Command** override
     in Settings → Build and Deployment, so the `vercel.json` values apply.
   - **Node.js version** (Settings → Build and Deployment): 22.x.

   If a build fails with `No Output Directory named "out" found`, the Root Directory and the output folder do not
   match: check the Root Directory setting and remove any Output Directory override.
2. **Environment variables** (Production, and Preview if you use previews). All are public and baked into the build;
   see `apps/web/.env.example`:

   | Variable | Value |
   | --- | --- |
   | `NEXT_PUBLIC_API_URL` | Your Railway URL from A.3, no trailing slash. |
   | `NEXT_PUBLIC_RH_RPC_URL` | `https://rpc.mainnet.chain.robinhood.com` |
   | `NEXT_PUBLIC_CREDIT_VAULT` | Optional. Defaults to the mainnet vault. |
   | `NEXT_PUBLIC_AZHAR_TOKEN` | Optional. $AZHAR token address shown in the footer. Defaults to `AZHAR_TOKEN` in `apps/web/lib/config.ts`. |
   | `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | Optional. A WalletConnect Cloud project id ([cloud.reown.com](https://cloud.reown.com)); add your site origin to the project's allowed domains. Unset hides the WalletConnect option; browser wallets and Coinbase Wallet still work. |
   | `NEXT_PUBLIC_ATTESTA_VERIFIER_ENABLED` | Leave unset (off). See [Attesta verification](#attesta-verification-off-by-default). |

   Do **not** set `PAGES_BASE_PATH` on Vercel; it is only for the GitHub Pages sub-path build.
3. **Deploy**, then note the production domain (e.g. `https://azhar.vercel.app`).
4. **Allow the domain on the API:** add it to `CORS_ALLOWED_ORIGINS` on Railway and redeploy the API. Preview
   deployments get their own domains; add any you want to test, since the API only accepts exact origins.
5. **Check it:** open the site, go to **Redeem for GPU**, choose Texel. The GPU table should load. In the browser
   developer tools, requests should go to `<NEXT_PUBLIC_API_URL>/api/texel/gpus`, not to `texel.run`.

### Notes

- Changing a `NEXT_PUBLIC_*` variable requires a new Vercel build, since the values are compiled into the site.
- GitHub Pages keeps working: `.github/workflows/pages.yml` builds with `PAGES_BASE_PATH=/AZHAR` and no API URL. To
  use the proxy there too, add `NEXT_PUBLIC_API_URL` to that workflow's build step and the Pages origin
  (`https://<user>.github.io`) to `CORS_ALLOWED_ORIGINS`.
- The proxy forwards only `content-type`, `accept` and the x402 payment headers to Texel, drops cookies and
  `Set-Cookie`, caps bodies at 64 KB, and logs only the method, route group, status and time. x402 payment
  requirements are still checked in the browser (network, USDG, `payTo` = Texel Credits, amount cap) before the
  wallet signs, so the proxy cannot redirect a payment.
- The API has no rate limiting. Railway's own limits apply; put it behind a CDN or WAF if it attracts abuse.

## Operations after launch

| Action | Who | Call |
| --- | --- | --- |
| Pause new mints and seeding (redemptions keep working) | owner | `pause()` / `unpause()` |
| Change the mint/redeem fee (max 2%) | owner | `setFeeBps(uint16)` |
| Add or remove a vendor | owner | `setVendor(address,bool,string)` |
| Tune oracle staleness (max 7 days) | owner | `setMaxOracleAge(uint256)` |
| Add accrued fees to liquidity | anyone | `seedPol(uint8 sku)` |
| Collect liquidity trading fees | anyone | `collectPolFees(uint8 sku)` |

## Troubleshooting

- **`OWNER unset`**: pass `-Owner 0x…` to the script.
- **Insufficient funds**: the deployer needs ETH on Robinhood Chain (step 2).
- **Keystore password prompt fails**: run in an interactive PowerShell window, not a background job.
- **`NoBootstrapPrice` on the first mint**: FLOPX is stale and no fallback is set for that SKU. The deploy script
  sets fallbacks, so this only happens if they were cleared.
- **`PoolPriceDeviation` on `seedPol`**: the pool has liquidity and its price is more than 1% from backing. Wait
  for arbitrage, or have the owner raise `maxPoolDeviationBps` (max 10%).
- **Path too long errors on Windows**: clone the repo into a short folder such as `C:\src\azhar`.

## Attesta verification (off by default)

Read-only GPU rental verdicts from Attesta's `AttestaRegistry` (`0xB2c9002fC057d5A7499b7402dB18DB44440b73C0`). While off,
AZHAR never contacts Attesta: `/api/v1/verifications` answers 503, offers are unchanged, the MCP tools are not registered
and Activity shows no pills. Attesta's GPU marketplace is not used at all.

Neither of the values below exists yet, so leave both blank. Until they do, "Unverified" and `verification: null` are correct.

| Variable | Where | Value |
| --- | --- | --- |
| `NEXT_PUBLIC_ATTESTA_MARKET_ID` | Vercel | The id returned by `registerMarketplace(key)` on the registry. Ids start at 1, in order of registration. |
| `ATTESTA_PROVIDER_TEXEL`, `ATTESTA_PROVIDER_LATENS` | Railway | The agent address each vendor registers its node with, under AZHAR's marketplace id. Get it from the vendor and check it with `nodeOf(nodeIdx)`. |

Order of steps (from Attesta, 2026-12-23):

1. Register the marketplace. It takes a 3,000,000 ATTESTA deposit, approved to the fees contract
   (`0x3F46c7Ab4bf94312e0b6223a1764c36078AcDE6A`) first, and refundable on deregistering after 30 days with no open job.
2. Top up ATTESTA credit. Plan for 2,000 ATTESTA per job; the subsidy vault is empty.
3. Texel and LATENS register their nodes under that id.
4. Fill in the variables, set `ATTESTA_VERIFIER_ENABLED=true` on Railway and
   `NEXT_PUBLIC_ATTESTA_VERIFIER_ENABLED=true` on Vercel, and redeploy both.

**Not built:** AZHAR only reads verdicts. Something must also call `registerJob` for each rental, signed by the marketplace
key and paid from the ATTESTA credit. The API holds no keys by design, so that needs a separate service and a decision.

Job ids: `jobId` is the bytes32 `orderRef` in the vault's `RedeemedToVendor` event, **used as is**. It is already
`keccak256(utf8(label))`; hashing it again gives a key that never matches. Use segment 0, the redeeming wallet as buyer, and
`validated: false` (there are no active validators). Only H100 (AION) and H200 (KYRO) can be verified.
