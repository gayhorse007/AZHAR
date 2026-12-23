# Security

**Status: unaudited.** Neither `CreditVault` nor `ComputeCredit` has been audited. Do not deposit funds you cannot afford to lose. The contracts are deployed on Robinhood Chain mainnet (addresses in README.md) and remain unaudited.

Report vulnerabilities privately to `zyan`. Please do not open public issues for security bugs.

## Trust model

- **Owner (multisig intended).** Can change the fee (capped at 2%), the oracle staleness limit (1 second to 7 days), fallback bootstrap rates, FLOPX ids, the vendor label allowlist, the POL pool config (only before the first seed for that SKU) and the max pool deviation for seeding (capped at 10%). The owner can also pause new mints and POL seeding. The owner **cannot** withdraw reserves or POL, mint credits, block redemptions, block transfers, or upgrade anything. Ownership moves in two steps (`Ownable2Step`).
- **No custodial backend.** There is no keeper, indexer or database. Every protocol action is a direct contract call signed by a user's wallet, the SDK or an MCP client. The optional `apps/api` service is a stateless relay: it proxies Texel and LATENS (adding CORS headers), serves recent vault events decoded from the chain (`/api/transactions`, cached in memory for 10 seconds), serves read-only agent endpoints (`/api/v1/*`, discovery at `/.well-known/x402`) whose transaction builders return unsigned calldata only, and serves MCP tools that return unsigned transactions. `POST /api/v1/gpu/rent` relays Texel's own x402 challenge unchanged; the agent pays Texel Credits directly, never the API. It stores nothing and holds no keys. It refuses to start with `AGENT_PRIVATE_KEY` unless `ALLOW_REMOTE_SIGNING=true` and `MCP_AUTH_TOKEN` are also set. Its operator can see proxied Texel traffic and could serve wrong data, but cannot move funds: x402 requirements (`payTo`, asset, network, amount cap) are verified in the client before the wallet signs.
- **Vendors are offchain.** Texel and LATENS provision GPUs offchain. The vault only pays USDG to the redeemer. The redeemer's own wallet then pays the vendor.

## Invariants

These are enforced by the code and checked by `contracts/test/invariant/` (random sequences of mint, redeem, vendor redeem, fee changes, oracle changes and failures, donations, inflation attempts, POL seeding, fee collection, pause toggles and time travel).

1. `sum over SKUs of (reserve[sku] + polAccrued[sku]) <= usdg.balanceOf(vault)` after every call.
2. For every SKU with `supply > DEAD_SHARES`, redeeming all circulating supply pays at most `reserve[sku]`.
3. Each `ComputeCredit` total supply equals vault mints minus vault burns. Only the vault can mint or burn.
4. Every credit held in a vault POL position is fully backed by `reserve[sku]`. POL credits are minted fee-free at the current backing ratio against USDG moved from `polAccrued` into `reserve`.
5. A stale, reverting or malformed oracle never blocks redemptions and never changes existing backing ratios. The oracle is read only when a SKU has no circulating supply (bootstrap pricing).

Direct USDG donations to the vault are ignored by the accounting, so they cannot move a backing ratio. First-mint inflation attacks are also blunted by `DEAD_SHARES` minted to `0xdead` and by virtual shares/assets.

## Rounding

All rounding favors the vault and therefore the remaining holders. Fees round up, minted shares round down, and redemption payouts round down.

## Service hardening

- **API.** Uncached routes allow 120 requests per minute per client (`X-Real-IP`, set by Railway's edge), counted in memory. Every response carries a sandboxing `Content-Security-Policy`, so a proxied vendor response cannot run as a page on the API's origin.
- **Site.** `vercel.json` forbids framing (clickjacking protection for wallet prompts) and sets `nosniff`, a referrer policy and a permissions policy. GitHub Pages cannot send these headers, so the mirror does not have them.
- **MCP signing.** `AGENT_MAX_SPEND_USDG` applies per call, not in total. It covers mints, vendor payments and redemptions paid to any address other than the agent's own wallet. Errors never include the RPC URL.
- **Vendor data.** SSH details are shown only as `ssh user@host [-p port]`, since people and agents paste them into a shell. Jupyter links must be https.

## Known limitations

- **WalletConnect's AppKit pins an old `zod`** (3.22.4) with a published memory-exhaustion advisory. It validates messages inside the visitor's own browser. The latest AppKit still pins it, and forcing a new major version could break the wallet dialog.

- **Unaudited contracts.** See above.
- **FLOPX is a single-updater oracle** (v1 at `0xc2d1cacea37a0bc7f25e3396f69608f52cab50d5`, source-verified, not audited). It is used **only** for the bootstrap price when a SKU has no circulating supply. A wrong reading at bootstrap mis-prices only that first mint for the minter. Holders are never affected because later mints and all redemptions use the reserve ratio. If the oracle is stale (older than `maxOracleAge`, default 2 hours) or reverts, the vault uses the last stored bootstrap price, then the owner-set fallback rate. `FlopxOracleV2` is not used.
- **Vendor provisioning is offchain and not guaranteed.** `redeemToVendor` is an onchain accounting label. It pays USDG to the caller, not to the vendor. If Texel returns 503 no funds move, but the redeemer has already turned credits into USDG in their own wallet. LATENS quotes expire, and an escrow lock can be refunded with `claimExpiredLockRefund` only by following LATENS's rules. Neither vendor is controlled by this protocol.
- **Texel instance ids are read capabilities.** The SDK, MCP server and web app keep them on the client and never log or send them anywhere else.
- **POL seeding is permissionless.** `seedPol` refuses to add liquidity when an initialized pool's price is more than `maxPoolDeviationBps` (default 1%) from the vault's backing price. If the pool has **no in-range liquidity** (for example someone front-ran pool creation at a wrong price), `seedPol` first moves the price to backing with a swap that must cost nothing. Its `uniswapV3SwapCallback` only accepts the pool being realigned and reverts with `PoolNotEmpty` if any token would be owed. A mispriced pool **with** liquidity is left to normal arbitrage. POL position NFTs can never be withdrawn.
- **Ownership cannot be renounced.** `renounceOwnership` reverts, so an accidental renounce cannot freeze settings or a pause forever. Hand ownership over with the two-step transfer instead.
- **Uniswap pricing can diverge from backing.** Secondary-market prices are set by traders. The vault's mint and redeem prices are the only ones the protocol guarantees.
- **Dust-supply edge case.** If a SKU's supply falls to a few wei above `DEAD_SHARES` with almost no reserve, the next mint is priced at that tiny ratio. This is economically fair to the new minter (they own almost all of the supply) but gives an unusual per-credit price until supply grows. At exactly `DEAD_SHARES` the vault falls back to bootstrap pricing.
- **USDG is a proxy token.** Its issuer can upgrade it, freeze accounts or pause transfers, and any of these would affect the vault. The vault checks that each mint deposit arrives in full and reverts otherwise.
- **Fee-on-transfer or rebasing collateral is not supported.**
