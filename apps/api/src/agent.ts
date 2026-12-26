import type { IncomingMessage, ServerResponse } from "node:http";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import {
  ADDRESSES,
  ATTESTA_REGISTRY,
  AttestaError,
  CHAIN_ID,
  SKUS,
  TEXEL_MAX_MINUTES,
  TEXEL_MIN_MINUTES,
  X402_NETWORK,
  attestaGpu,
  attestaTxUrl,
  buildApproveCredit,
  buildApproveUsdg,
  buildCollectPolFees,
  buildMint,
  buildRedeemToVendor,
  buildRedeemUsdg,
  buildSeedPol,
  buildSwap,
  getSku,
  getVaultState,
  isAttestaVerdictId,
  listLatensOffersForSku,
  listTexelGpusForSku,
  newOrderRef,
  quoteMint,
  quoteRedeem,
  robinhoodChain,
  summarizeProviderTrust,
  texelX402RatePerHour,
  withSlippage,
  type AttestaTrustSummary,
  type AttestaVerifier,
  type SdkConfig,
  type SkuSymbol,
  type UnsignedTx,
  type VaultState,
} from "@azhar/sdk";
import type { AttestaProviders } from "./config.js";
import { HttpError, readBody, sendJson } from "./http.js";
import { TEXEL_PAYMENT_HEADERS, relay, type FetchLike } from "./texel.js";

/**
 * Agent HTTP layer: the same reads, quotes and transactions a person gets in the web app, as JSON.
 * Non-custodial: transaction endpoints return unsigned calldata for the agent's own wallet; nothing is signed here.
 * The only paid route, POST /api/v1/gpu/rent, relays Texel's own x402 challenge: the agent pays Texel Credits
 * directly and this API never holds or receives funds.
 */

export const AGENT_PREFIX = "/api/v1/";
export const DISCOVERY_PATHS = new Set(["/.well-known/x402", "/api/x402"]);
const BODY_LIMIT = 16 * 1024;
const ZERO = "0x0000000000000000000000000000000000000000";
const NO_SUPPLY = "No credits in circulation yet — mint first.";
const EXCEEDS_SUPPLY = "Amount is larger than the credits in circulation.";

/** SDK calls the agent routes use. Tests replace them; production uses the SDK against RH_RPC_URL. */
export interface AgentDeps {
  sdk: SdkConfig;
  getVaultState: typeof getVaultState;
  quoteMint: typeof quoteMint;
  quoteRedeem: typeof quoteRedeem;
  listTexelGpusForSku: typeof listTexelGpusForSku;
  listLatensOffersForSku: typeof listLatensOffersForSku;
}

export function defaultAgentDeps(sdk: SdkConfig): AgentDeps {
  return { sdk, getVaultState, quoteMint, quoteRedeem, listTexelGpusForSku, listLatensOffersForSku };
}

/** JSON-safe copy: bigints become decimal strings (base units). */
export function plain(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.setHeader("cache-control", "no-store");
  sendJson(res, status, plain(body));
}

function sku(value: unknown): SkuSymbol {
  const s = typeof value === "string" ? value.toUpperCase() : "";
  const found = SKUS.find((k) => k.symbol === s);
  if (!found) throw new HttpError(400, `sku must be one of ${SKUS.map((k) => k.symbol).join(", ")}`);
  return found.symbol;
}

function amount(value: unknown, decimals: number, field: string): bigint {
  const s = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d+(\.\d+)?$/.test(s)) throw new HttpError(400, `${field} must be a positive decimal string`);
  const fraction = s.split(".")[1] ?? "";
  if (fraction.length > decimals) throw new HttpError(400, `${field} has more than ${decimals} decimals`);
  const v = parseUnits(s, decimals);
  if (v === 0n) throw new HttpError(400, `${field} must be greater than 0`);
  return v;
}

function address(value: unknown, field: string): Address {
  if (typeof value !== "string" || !isAddress(value) || value === ZERO) throw new HttpError(400, `${field} must be an address`);
  return value as Address;
}

function slippage(value: unknown): number {
  if (value === undefined || value === null || value === "") return 50;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1000) throw new HttpError(400, "slippageBps must be an integer in 0..1000");
  return n;
}

function noSupply(st: VaultState): boolean {
  return st.supply === 0n || st.reserve === 0n;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!type.startsWith("application/json")) throw new HttpError(415, "Send application/json");
  const raw = await readBody(req, BODY_LIMIT);
  try {
    const v = JSON.parse(raw.toString("utf8") || "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Body must be a JSON object");
  }
}

function txJson(tx: UnsignedTx) {
  return { chainId: tx.chainId, to: tx.to, data: tx.data, value: tx.value, description: tx.description };
}

/** `{ chainId, to, data, value, approvalTx? }` plus context. Steps are sent in order: approval first. */
function txResponse(main: UnsignedTx, approval: UnsignedTx | undefined, extra: Record<string, unknown>) {
  return {
    ...txJson(main),
    ...(approval ? { approvalTx: txJson(approval) } : {}),
    steps: [...(approval ? [txJson(approval)] : []), txJson(main)],
    ...extra,
  };
}

function vaultJson(st: VaultState, symbol: SkuSymbol) {
  const info = getSku(symbol);
  return {
    sku: symbol,
    gpu: info.gpu,
    credit: st.credit,
    decimals: { usdg: 6, credit: 18 },
    supply: st.supply,
    reserve: st.reserve,
    backingPerCredit: st.backingPerCredit,
    feeBps: st.feeBps,
    mintsPaused: st.paused,
    reference: st.reference,
    impliedHoursPerCredit: st.impliedHours,
    pol: {
      accrued: st.polAccrued,
      threshold: st.polThreshold,
      deployed: st.polDeployed,
      readyToSeed: st.polAccrued > 0n && st.polAccrued >= st.polThreshold,
    },
    uniswap: {
      pool: st.pool === ZERO ? null : st.pool,
      fee: st.poolFee,
      positionTokenId: st.polTokenId,
      tickLower: st.tickLower,
      tickUpper: st.tickUpper,
      live: st.uniswap,
    },
  };
}

async function allStates(deps: AgentDeps): Promise<VaultState[]> {
  return Promise.all(SKUS.map((s) => deps.getVaultState(s.symbol, deps.sdk)));
}

// ---------------------------------------------------------------- discovery

/**
 * Public origin of this request: `x-forwarded-proto` (set by Railway and most proxies) or http, plus the Host header.
 * Both are validated so a forged header cannot inject anything but a hostname. Null when Host is missing or invalid.
 */
export function publicOrigin(req: Pick<IncomingMessage, "headers">): string | null {
  const host = req.headers.host?.trim().toLowerCase();
  if (!host || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/.test(host)) {
    return null;
  }
  const fwd = req.headers["x-forwarded-proto"];
  const proto = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim().toLowerCase();
  return `${proto === "https" || proto === "http" ? proto : "http"}://${host}`;
}

export interface ManifestOptions {
  /** Public origin for absolute URLs; null keeps them relative. */
  origin?: string | null;
  /** True when /mcp requires a bearer token. Only this flag is published, never the token. */
  mcpAuthRequired?: boolean;
  /** True lists the Attesta verification routes. */
  verifications?: boolean;
}

export function manifest(credits: Record<string, Address> | null, opts: ManifestOptions = {}) {
  const mcpUrl = opts.origin ? `${opts.origin}/mcp` : "/mcp";
  return {
    x402Version: 2,
    name: "AZHAR",
    description:
      "USDG-backed GPU compute credits on Robinhood Chain. Reads and quotes are free; transaction endpoints return " +
      "unsigned calldata for your own wallet. AZHAR charges no API fee and never takes custody.",
    chain: { name: robinhoodChain.name, chainId: CHAIN_ID, network: X402_NETWORK, rpc: robinhoodChain.rpcUrls.default.http[0] },
    contracts: {
      creditVault: ADDRESSES.creditVault ?? null,
      usdg: ADDRESSES.usdg,
      credits,
      uniswapV3Factory: ADDRESSES.uniswapV3Factory,
      nonfungiblePositionManager: ADDRESSES.nonfungiblePositionManager,
      swapRouter02: ADDRESSES.swapRouter02,
      quoterV2: ADDRESSES.quoterV2,
      texelCredits: ADDRESSES.texelCredits,
      latensEscrow: ADDRESSES.latensEscrow,
    },
    skus: SKUS.map((s) => ({ symbol: s.symbol, gpu: s.gpu, index: s.index })),
    payments: [
      {
        route: "POST /api/v1/gpu/rent",
        protocol: "x402",
        scheme: "exact",
        network: X402_NETWORK,
        asset: ADDRESSES.usdg,
        assetSymbol: "USDG",
        payTo: ADDRESSES.texelCredits,
        note: "Texel's own challenge, relayed unchanged. Verify payTo and amount before signing.",
        headers: { challenge: "PAYMENT-REQUIRED", payment: "PAYMENT-SIGNATURE", receipt: "PAYMENT-RESPONSE" },
      },
      {
        route: "POST /api/latens/execute",
        protocol: "latens-evm-transfer",
        asset: ADDRESSES.usdg,
        note: "402 body carries a quote; pay with a USDG transfer to LATENS's treasury, then retry with X-Payment.",
      },
    ],
    endpoints: [
      { method: "GET", path: "/api/v1/vaults", description: "Live state of every credit vault" },
      { method: "GET", path: "/api/v1/quote", query: "action=mint|redeem|swap&sku=AION&amount=100[&direction=buy|sell]" },
      { method: "GET", path: "/api/v1/pol", description: "Protocol-owned liquidity and Uniswap v3 positions" },
      { method: "GET", path: "/api/transactions", query: "[action=mint|redeem|gpu_spend|pol][&limit=50]", description: "Recent decoded vault activity, newest first, with all-time totals in `scoreboard`" },
      { method: "GET", path: "/api/v1/gpu/offers", query: "provider=texel|latens&sku=AION" },
      ...(opts.verifications
        ? [
            { method: "GET", path: "/api/v1/verifications", query: "[provider=texel|latens|0x...][&gpu=H100][&limit=20]", description: "Recent GPU rental verdicts from Attesta's onchain verifier" },
            { method: "GET", path: "/api/v1/verifications/:id", description: "One Attesta verdict by job id or 0x job key" },
          ]
        : []),
      { method: "POST", path: "/api/v1/tx/mint", body: "{ sku, usdgIn, recipient, slippageBps? }" },
      { method: "POST", path: "/api/v1/tx/redeem", body: "{ sku, credits, recipient, slippageBps?, vendor?: texel|latens }" },
      { method: "POST", path: "/api/v1/tx/swap", body: "{ sku, direction: buy|sell, amountIn, recipient, slippageBps? }" },
      { method: "POST", path: "/api/v1/tx/pol", body: "{ sku, action: seed|collect }" },
      { method: "POST", path: "/api/v1/gpu/rent", body: "{ gpu, minutes, sshKey }", paid: "x402 (Texel)" },
      { method: "GET|POST", path: "/api/texel/*", description: "Texel API proxy (adds CORS)" },
      { method: "GET|POST", path: "/api/latens/*", description: "LATENS agent API proxy (adds CORS)" },
    ],
    mcp: {
      url: mcpUrl,
      transport: "streamable-http",
      method: "POST",
      ...(opts.mcpAuthRequired
        ? {
            auth: {
              type: "bearer",
              header: "Authorization",
              note: "This server requires Authorization: Bearer <token>; ask its operator for a token. Without one, run the same tools locally (see mcp.local).",
            },
          }
        : {}),
      // Not `npx azhar-mcp`: the package is unpublished, so whoever claimed that npm name could run code on agents' machines.
      local: {
        command: "node",
        args: ["packages/mcp/dist/index.js"],
        source: "https://github.com/gayhorse007/AZHAR",
        note: "Build from a checkout of source first: pnpm install, pnpm --filter @azhar/sdk build, pnpm --filter azhar-mcp build. Not on npm yet.",
      },
    },
    amounts: "Decimal strings in requests (USDG 6 decimals, credits 18). Responses give base units as strings.",
  };
}

let creditCache: { at: number; value: Record<string, Address> } | null = null;

async function creditAddresses(deps: AgentDeps): Promise<Record<string, Address> | null> {
  if (creditCache && Date.now() - creditCache.at < 10 * 60_000) return creditCache.value;
  try {
    const states = await allStates(deps);
    const value = Object.fromEntries(states.map((st, i) => [SKUS[i]!.symbol, st.credit]));
    creditCache = { at: Date.now(), value };
    return value;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- reads

async function getQuote(url: URL, deps: AgentDeps, res: ServerResponse) {
  const action = url.searchParams.get("action");
  if (action !== "mint" && action !== "redeem" && action !== "swap") throw new HttpError(400, "action must be mint, redeem or swap");
  const s = sku(url.searchParams.get("sku"));
  const st = await deps.getVaultState(s, deps.sdk);
  if (action === "mint") {
    const usdgIn = amount(url.searchParams.get("amount"), 6, "amount");
    const q = await deps.quoteMint(s, usdgIn, deps.sdk);
    return send(res, 200, { action, sku: s, mintsPaused: st.paused, quote: q });
  }
  if (action === "redeem") {
    const credits = amount(url.searchParams.get("amount"), 18, "amount");
    if (noSupply(st)) return send(res, 409, { error: "no_supply", message: NO_SUPPLY, sku: s });
    // The contract preview extrapolates past the reserve, but such a redemption always reverts.
    if (credits > st.supply) return send(res, 409, { error: "exceeds_supply", message: EXCEEDS_SUPPLY, sku: s, supply: st.supply });
    const q = await deps.quoteRedeem(s, credits, deps.sdk);
    return send(res, 200, { action, sku: s, quote: q });
  }
  if (action === "swap") {
    const direction = url.searchParams.get("direction") ?? "buy";
    if (direction === "buy") {
      const q = await deps.quoteMint(s, amount(url.searchParams.get("amount"), 6, "amount"), deps.sdk);
      if (!q.uniswap) return send(res, 409, { error: "no_pool", message: "Pool not created yet", sku: s });
      return send(res, 200, { action, direction, sku: s, amountIn: q.usdgIn, amountOut: q.uniswap.shares, fee: q.uniswap.fee });
    }
    if (direction === "sell") {
      const q = await deps.quoteRedeem(s, amount(url.searchParams.get("amount"), 18, "amount"), deps.sdk);
      if (!q.uniswap) return send(res, 409, { error: "no_pool", message: "Pool not created yet", sku: s });
      return send(res, 200, { action, direction, sku: s, amountIn: q.shares, amountOut: q.uniswap.usdgOut, fee: q.uniswap.fee });
    }
  }
  throw new HttpError(400, "direction must be buy or sell");
}

/** One offer shape for both vendors. Prices are USD per GPU-hour (Texel: the x402 rate, after its 30% discount). */
export interface GpuOffer {
  provider: "texel" | "latens";
  id: string;
  name: string;
  gpuModel: string;
  gpuCount: number;
  vramGb: number | null;
  available: boolean;
  pricePerHourUsd: number;
  region?: string | null;
  source?: string | null;
  /** Only while the Attesta verifier is enabled: the vendor's record for this GPU, or null when there is none. */
  verification?: OfferVerification | null;
}

export interface OfferVerification {
  source: "attesta";
  registry: Address;
  summary: AttestaTrustSummary;
}

function latensOffers(raw: unknown): GpuOffer[] {
  const groups = Array.isArray(raw) ? raw : [];
  const out: GpuOffer[] = [];
  for (const g of groups) {
    const list = (g as { offers?: { data?: unknown[] } }).offers?.data;
    if (!Array.isArray(list)) continue;
    for (const o of list as Record<string, unknown>[]) {
      if (typeof o.id !== "string") continue;
      const price = Number(o.hourly_price_usd);
      if (!Number.isFinite(price)) continue;
      out.push({
        provider: "latens",
        id: o.id,
        name: String(o.gpu_raw_name ?? o.gpu_model ?? o.id),
        gpuModel: String(o.gpu_model ?? ""),
        gpuCount: Number(o.gpu_count ?? 1) || 1,
        vramGb: typeof o.vram_per_gpu_gb === "number" ? o.vram_per_gpu_gb : null,
        available: o.availability_status === "available",
        pricePerHourUsd: price,
        region: typeof o.region === "string" ? o.region : null,
        source: typeof o.provider === "string" ? o.provider : null,
      });
    }
  }
  return out.sort((a, b) => a.pricePerHourUsd - b.pricePerHourUsd);
}

async function vendorOffers(provider: "texel" | "latens", s: SkuSymbol, deps: AgentDeps): Promise<GpuOffer[]> {
  if (provider === "texel") {
    const gpus = await deps.listTexelGpusForSku(s);
    return gpus.map((g) => ({
      provider: "texel",
      id: g.id,
      name: g.name,
      gpuModel: g.name,
      gpuCount: 1,
      vramGb: g.vramGb,
      available: g.open,
      pricePerHourUsd: Number(formatUnits(texelX402RatePerHour(g.rateCreditsPerHour), 6)),
    }));
  }
  return latensOffers(await deps.listLatensOffersForSku(s, { limit: 10, available_only: true }));
}

/** Attesta access for the routes below; undefined while ATTESTA_VERIFIER_ENABLED is not "true". */
export interface AttestaContext {
  verifier: AttestaVerifier;
  providers: AttestaProviders;
}

/** How long a ready offer list waits for Attesta. A slower answer still fills the cache for the next request. */
const VERIFICATION_GRACE_MS = 250;

/**
 * The vendor's Attesta record on this credit's GPU. Null when the vendor has no configured node address or no verdict:
 * verdicts about other providers are never shown as if they were about this vendor.
 */
async function vendorVerification(attesta: AttestaContext, vendor: "texel" | "latens", s: SkuSymbol): Promise<OfferVerification | null> {
  const provider = attesta.providers[vendor];
  const gpu = attestaGpu(s);
  if (!provider || !gpu) return null;
  const verdicts = await attesta.verifier.listAttestaVerdicts({ provider, limit: 100 });
  const summary = summarizeProviderTrust(verdicts.filter((v) => v.gpu === gpu));
  return summary && { source: "attesta", registry: ATTESTA_REGISTRY, summary };
}

async function getOffers(url: URL, deps: AgentDeps, res: ServerResponse, attesta?: AttestaContext) {
  const s = sku(url.searchParams.get("sku"));
  const provider = url.searchParams.get("provider") ?? "texel";
  if (provider !== "texel" && provider !== "latens") throw new HttpError(400, "provider must be texel or latens");
  const rent = provider === "texel" ? "POST /api/v1/gpu/rent" : "POST /api/latens/execute";
  const pending = vendorOffers(provider, s, deps);
  if (!attesta) return send(res, 200, { provider, sku: s, rent, offers: await pending });

  const grace = pending.then(() => new Promise<null>((r) => setTimeout(r, VERIFICATION_GRACE_MS, null)));
  const [offers, checked] = await Promise.allSettled([pending, Promise.race([vendorVerification(attesta, provider, s), grace])]);
  if (offers.status === "rejected") throw offers.reason;
  const verification = checked.status === "fulfilled" ? checked.value : null;
  return send(res, 200, { provider, sku: s, rent, offers: offers.value.map((o) => ({ ...o, verification })) });
}

// ---------------------------------------------------------------- Attesta verifications (off by default)

const UNAVAILABLE = "attesta unavailable";

async function getVerifications(url: URL, attesta: AttestaContext, res: ServerResponse) {
  const name = url.searchParams.get("provider") || undefined;
  const provider = name === "texel" || name === "latens" ? attesta.providers[name] : name;
  if (name && (!provider || !isAddress(provider))) {
    throw new HttpError(400, "provider must be the 0x address of an Attesta node agent (or a vendor this server has one configured for)");
  }
  const gpu = url.searchParams.get("gpu") || undefined;
  if (gpu && !/^[A-Za-z0-9]{1,20}$/.test(gpu)) throw new HttpError(400, "gpu must be an Attesta product, e.g. H100");
  const limit = Number(url.searchParams.get("limit") || 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, "limit must be an integer in 1..100");

  const [list, config] = await Promise.allSettled([
    attesta.verifier.listAttestaVerdicts({ provider: provider as Address | undefined, gpu, limit }),
    attesta.verifier.getAttestaVerifierConfig(),
  ]);
  if (list.status === "rejected") {
    if (list.reason instanceof AttestaError && list.reason.status) throw new HttpError(400, list.reason.message);
    return send(res, 200, { enabled: true, verdicts: [], error: UNAVAILABLE });
  }
  return send(res, 200, {
    enabled: true,
    source: "attesta",
    chainId: CHAIN_ID,
    registry: ATTESTA_REGISTRY,
    summary: summarizeProviderTrust(list.value),
    verifier: config.status === "fulfilled" ? config.value : null,
    verdicts: list.value.map((v) => ({ ...v, explorerUrl: attestaTxUrl(v.tx_hash) })),
  });
}

async function getVerification(id: string, attesta: AttestaContext, res: ServerResponse) {
  if (!isAttestaVerdictId(id)) throw new HttpError(400, "id must be an Attesta job id (job_...) or a 0x job key");
  try {
    const verdict = await attesta.verifier.getAttestaVerdict(id);
    const { provider, buyer } = verdict.reports;
    const links = {
      registered: verdict.registered_tx,
      providerCommit: provider.commit_tx,
      providerReveal: provider.reveal_tx,
      buyerCommit: buyer.commit_tx,
      buyerReveal: buyer.reveal_tx,
      finalized: verdict.result?.tx_hash ?? null,
    };
    return send(res, 200, {
      enabled: true,
      source: "attesta",
      registry: ATTESTA_REGISTRY,
      verdict,
      explorer: Object.fromEntries(Object.entries(links).map(([k, tx]) => [k, tx && attestaTxUrl(tx)])),
    });
  } catch (e) {
    if (e instanceof AttestaError && e.status) return send(res, e.status, { enabled: true, verdict: null, error: e.message });
    return send(res, 200, { enabled: true, verdict: null, error: UNAVAILABLE });
  }
}

// ---------------------------------------------------------------- transaction builders

async function txMint(body: Record<string, unknown>, deps: AgentDeps, res: ServerResponse) {
  const s = sku(body.sku);
  const usdgIn = amount(body.usdgIn, 6, "usdgIn");
  const to = address(body.recipient, "recipient");
  const bps = slippage(body.slippageBps);
  const st = await deps.getVaultState(s, deps.sdk);
  if (st.paused) return send(res, 409, { error: "mints_paused", message: "Mints are paused for this credit", sku: s });
  const q = await deps.quoteMint(s, usdgIn, deps.sdk);
  const minSharesOut = withSlippage(q.vault.shares, bps);
  const main = buildMint({ sku: s, usdgIn, minSharesOut, to }, deps.sdk);
  return send(res, 200, txResponse(main, buildApproveUsdg(usdgIn, deps.sdk), { sku: s, quote: q, minSharesOut, slippageBps: bps }));
}

async function txRedeem(body: Record<string, unknown>, deps: AgentDeps, res: ServerResponse) {
  const s = sku(body.sku);
  const shares = amount(body.credits, 18, "credits");
  const to = address(body.recipient, "recipient");
  const bps = slippage(body.slippageBps);
  const st = await deps.getVaultState(s, deps.sdk);
  if (noSupply(st)) return send(res, 409, { error: "no_supply", message: NO_SUPPLY, sku: s });
  if (shares > st.supply) return send(res, 409, { error: "exceeds_supply", message: EXCEEDS_SUPPLY, sku: s, supply: st.supply });
  const q = await deps.quoteRedeem(s, shares, deps.sdk);
  const minUsdgOut = withSlippage(q.vault.usdgOut, bps);
  const vendor = body.vendor;
  let main: UnsignedTx;
  if (vendor === undefined || vendor === null) {
    main = buildRedeemUsdg({ sku: s, shares, minUsdgOut, to }, deps.sdk);
  } else if (vendor === "texel" || vendor === "latens") {
    // USDG still goes to the caller's wallet (msg.sender); the vendor is only an onchain label.
    main = buildRedeemToVendor(
      {
        sku: s,
        shares,
        minUsdgOut,
        vendor: vendor === "texel" ? ADDRESSES.texelCredits : ADDRESSES.latensEscrow,
        orderRef: newOrderRef(`${vendor}:agent`),
      },
      deps.sdk,
    );
  } else {
    throw new HttpError(400, "vendor must be texel or latens");
  }
  return send(res, 200, txResponse(main, undefined, { sku: s, quote: q, minUsdgOut, slippageBps: bps }));
}

async function txSwap(body: Record<string, unknown>, deps: AgentDeps, res: ServerResponse) {
  const s = sku(body.sku);
  const direction = body.direction;
  const to = address(body.recipient, "recipient");
  const bps = slippage(body.slippageBps);
  const st = await deps.getVaultState(s, deps.sdk);
  if (direction === "buy") {
    const amountIn = amount(body.amountIn, 6, "amountIn");
    const q = await deps.quoteMint(s, amountIn, deps.sdk);
    if (!q.uniswap) return send(res, 409, { error: "no_pool", message: "Pool not created yet", sku: s });
    const minOut = withSlippage(q.uniswap.shares, bps);
    const main = buildSwap({ tokenIn: ADDRESSES.usdg, tokenOut: st.credit, fee: q.uniswap.fee, amountIn, amountOutMinimum: minOut, recipient: to });
    const approval = buildApproveUsdg(amountIn, { spender: ADDRESSES.swapRouter02 });
    return send(res, 200, txResponse(main, approval, { sku: s, direction, expectedOut: q.uniswap.shares, minOut, slippageBps: bps }));
  }
  if (direction === "sell") {
    const amountIn = amount(body.amountIn, 18, "amountIn");
    const q = await deps.quoteRedeem(s, amountIn, deps.sdk);
    if (!q.uniswap) return send(res, 409, { error: "no_pool", message: "Pool not created yet", sku: s });
    const minOut = withSlippage(q.uniswap.usdgOut, bps);
    const main = buildSwap({ tokenIn: st.credit, tokenOut: ADDRESSES.usdg, fee: q.uniswap.fee, amountIn, amountOutMinimum: minOut, recipient: to });
    const approval = buildApproveCredit({ credit: st.credit, spender: ADDRESSES.swapRouter02, amount: amountIn });
    return send(res, 200, txResponse(main, approval, { sku: s, direction, expectedOut: q.uniswap.usdgOut, minOut, slippageBps: bps }));
  }
  throw new HttpError(400, "direction must be buy or sell");
}

async function txPol(body: Record<string, unknown>, deps: AgentDeps, res: ServerResponse) {
  const s = sku(body.sku);
  const st = await deps.getVaultState(s, deps.sdk);
  if (body.action === "seed") {
    const ready = st.polAccrued > 0n && st.polAccrued >= st.polThreshold;
    if (!ready || st.paused) {
      return send(res, 409, { error: "not_ready", message: "POL fees are below the threshold or seeding is paused", sku: s, accrued: st.polAccrued, threshold: st.polThreshold });
    }
    return send(res, 200, txResponse(buildSeedPol({ sku: s }, deps.sdk), undefined, { sku: s, action: "seed" }));
  }
  if (body.action === "collect") {
    if (st.polTokenId === 0n) return send(res, 409, { error: "no_position", message: "No POL position yet", sku: s });
    return send(res, 200, txResponse(buildCollectPolFees({ sku: s }, deps.sdk), undefined, { sku: s, action: "collect" }));
  }
  throw new HttpError(400, "action must be seed or collect");
}

// ---------------------------------------------------------------- x402 GPU rent (Texel)

const SSH_PUBLIC_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+( [^\n]*)?$/;

async function gpuRent(req: IncomingMessage, res: ServerResponse, texelUpstream: string, fetchImpl?: FetchLike) {
  const body = await readJson(req);
  const gpu = typeof body.gpu === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(body.gpu) ? body.gpu : null;
  if (!gpu) throw new HttpError(400, "gpu must be a Texel SKU id, e.g. h100-sxm (see /api/v1/gpu/offers)");
  const minutes = body.minutes === undefined ? TEXEL_MIN_MINUTES : Number(body.minutes);
  if (!Number.isInteger(minutes) || minutes < TEXEL_MIN_MINUTES || minutes > TEXEL_MAX_MINUTES) {
    throw new HttpError(400, `minutes must be an integer in ${TEXEL_MIN_MINUTES}..${TEXEL_MAX_MINUTES}`);
  }
  const sshKey = typeof body.sshKey === "string" ? body.sshKey.trim() : "";
  if (sshKey.includes("PRIVATE KEY")) throw new HttpError(400, "That is a private key. Send only the public key.");
  if (!SSH_PUBLIC_KEY.test(sshKey)) throw new HttpError(400, "sshKey must be an OpenSSH public key");

  const headers = new Headers({ "content-type": "application/json", accept: "application/json" });
  for (const name of TEXEL_PAYMENT_HEADERS) {
    if (name === "content-type" || name === "accept") continue;
    const v = req.headers[name];
    if (typeof v === "string") headers.set(name, v);
  }
  // Texel answers 402 + PAYMENT-REQUIRED (payTo Texel Credits) first, then the instance once PAYMENT-SIGNATURE is valid.
  await relay(res, `${texelUpstream}/instances`, { method: "POST", headers, body: Buffer.from(JSON.stringify({ gpu, minutes, sshKey })) }, "Texel", fetchImpl);
}

// ---------------------------------------------------------------- router

export async function handleAgent(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: AgentDeps,
  texelUpstream: string,
  fetchImpl?: FetchLike,
  opts: { mcpAuthRequired?: boolean; attesta?: AttestaContext } = {},
): Promise<void> {
  const method = req.method ?? "GET";
  const path = url.pathname;

  if (DISCOVERY_PATHS.has(path)) {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed");
    return send(res, 200, manifest(await creditAddresses(deps), { origin: publicOrigin(req), mcpAuthRequired: opts.mcpAuthRequired, verifications: Boolean(opts.attesta) }));
  }

  const route = path.slice(AGENT_PREFIX.length).replace(/\/+$/, "");
  if (method === "GET") {
    if (route === "vaults") {
      const states = await allStates(deps);
      return send(res, 200, { chainId: CHAIN_ID, vaults: states.map((st, i) => vaultJson(st, SKUS[i]!.symbol)) });
    }
    if (route === "pol") {
      const states = await allStates(deps);
      return send(res, 200, {
        chainId: CHAIN_ID,
        pools: states.map((st, i) => {
          const v = vaultJson(st, SKUS[i]!.symbol);
          return { sku: v.sku, pol: v.pol, uniswap: v.uniswap };
        }),
      });
    }
    if (route === "quote") return getQuote(url, deps, res);
    if (route === "gpu/offers") return getOffers(url, deps, res, opts.attesta);
    if (route === "verifications" || route.startsWith("verifications/")) {
      if (!opts.attesta) return send(res, 503, { enabled: false, error: "Attesta verifier is disabled" });
      return route === "verifications" ? getVerifications(url, opts.attesta, res) : getVerification(route.slice("verifications/".length), opts.attesta, res);
    }
    if (route.startsWith("tx/") || route === "gpu/rent") throw new HttpError(405, "Use POST");
    throw new HttpError(404, "Not found");
  }
  if (method === "POST") {
    if (route === "gpu/rent") return gpuRent(req, res, texelUpstream, fetchImpl);
    const handlers: Record<string, (b: Record<string, unknown>, d: AgentDeps, r: ServerResponse) => Promise<void>> = {
      "tx/mint": txMint,
      "tx/redeem": txRedeem,
      "tx/swap": txSwap,
      "tx/pol": txPol,
    };
    const h = handlers[route];
    if (!h) throw new HttpError(404, "Not found");
    return h(await readJson(req), deps, res);
  }
  throw new HttpError(405, "Method not allowed");
}
