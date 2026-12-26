import { encodeFunctionData, type Address, type Hex } from "viem";
import { erc20Abi } from "./abi/external.js";
import { ADDRESSES, CHAIN_ID, LATENS_BASE, getSku } from "./constants.js";
import type { SdkConfig } from "./client.js";
import { buildRedeemToVendor, orderRef as makeOrderRef, type UnsignedTx } from "./tx.js";
import { base64Encode, sameAddress, type FetchLike, type TxExecutor } from "./util.js";
import type { SkuInput } from "./vault.js";

const LATENS_AGENT_API = `${LATENS_BASE}/api/v1/agent`;
let latensApiBase: string = LATENS_AGENT_API;

/**
 * Route LATENS agent calls (offers, status, execute) through another base URL, e.g. a stateless proxy that adds the
 * CORS headers LATENS lacks (`https://api.example.com/api/latens`). While proxied, the treasury the proxy reports
 * must equal the pinned `ADDRESSES.latensTreasury`, so a proxy cannot redirect the USDG transfer.
 * Call with no argument to go back to LATENS directly.
 */
export function setLatensApiBase(base?: string): void {
  if (!base) {
    latensApiBase = LATENS_AGENT_API;
    return;
  }
  const u = new URL(base);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("LATENS API base must be an http(s) URL");
  latensApiBase = base.replace(/\/+$/, "");
}

export function getLatensApiBase(): string {
  return latensApiBase;
}

export interface LatensOfferQuery {
  model: string;
  /** 1..100 */
  limit?: number;
  offset?: number;
  provider?: string;
  region?: string;
  available_only?: boolean;
}

/** GET https://latens.trade/api/v1/agent/offers. Only documented parameters are sent (unknown ones return 400). */
export async function listLatensOffers(query: LatensOfferQuery, fetchImpl: FetchLike = fetch): Promise<unknown> {
  const params = new URLSearchParams({ model: query.model });
  const limit = query.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("limit must be 1..100");
  params.set("limit", String(limit));
  params.set("offset", String(query.offset ?? 0));
  if (query.provider) params.set("provider", query.provider);
  if (query.region) params.set("region", query.region);
  if (query.available_only !== undefined) params.set("available_only", String(query.available_only));
  const res = await fetchImpl(`${latensApiBase}/offers?${params.toString()}`);
  if (!res.ok) throw new Error(`LATENS offers failed: HTTP ${res.status}`);
  return res.json();
}

/**
 * Offers for every LATENS model name mapped to a SKU. LATENS matches model names loosely, so rows that a SKU cannot
 * use are dropped: other chips (a search for H200 also returns GH200), multi-GPU machines (`execute` orders exactly
 * one GPU) and repeats of an offer already listed under another model name.
 */
export async function listLatensOffersForSku(
  sku: SkuInput,
  opts: Omit<LatensOfferQuery, "model"> = {},
  fetchImpl: FetchLike = fetch,
): Promise<{ model: string; offers: unknown }[]> {
  const { gpu, latensModels } = getSku(sku);
  const lists = await Promise.all(latensModels.map((model) => listLatensOffers({ ...opts, model }, fetchImpl)));
  const chip = new RegExp(`(?<![a-z0-9])${gpu.replace(/^NVIDIA\s+/, "")}`, "i");
  const seen = new Set<unknown>();
  return latensModels.map((model, i) => {
    const offers = lists[i] as { data?: unknown } | null;
    if (!Array.isArray(offers?.data)) return { model, offers };
    const data = (offers.data as Record<string, unknown>[]).filter((o) => {
      if (seen.has(o.id) || Number(o.gpu_count ?? 1) !== 1 || !chip.test(String(o.gpu_model ?? ""))) return false;
      seen.add(o.id);
      return true;
    });
    return { model, offers: { ...offers, count: data.length, data } };
  });
}

export async function getLatensStatus(fetchImpl: FetchLike = fetch): Promise<{
  read_only?: boolean;
  treasury_settlement_address?: string;
  [k: string]: unknown;
}> {
  const res = await fetchImpl(`${latensApiBase}/status`);
  if (!res.ok) throw new Error(`LATENS status failed: HTTP ${res.status}`);
  return res.json() as Promise<{ read_only?: boolean; treasury_settlement_address?: string }>;
}

export interface LatensExecuteRequest {
  offerId?: string;
  gpuModel: string;
  gpuCount: 1;
  durationHours: number;
  diskGb?: number;
  dockerImage?: string;
  paymentAsset: "USDG";
  sshPublicKey: string;
  maxSpendUsd: number;
}

export interface LatensQuote {
  id: string;
  rentalCode?: string;
  totalUsd: number | string;
  paymentAmountRaw: string;
  escrowContract?: string;
  escrowLeaseId?: string;
  quoteExpiresAt?: string | number;
}

export interface LatensPaymentPlan {
  quote: LatensQuote;
  method: "evm-transfer";
  recipient: Address;
  amount: bigint;
  tx: UnsignedTx;
}

export class LatensCheckError extends Error {}

/**
 * Build the `evm-transfer` payment from a live LATENS 402 body. Recipient and amount always come from the quote.
 *
 * The exact key names inside each `accepts` option were not part of the verified spec, so this reads the
 * recipient from `payTo` or `recipient`, and refuses to pay unless it matches LATENS's live
 * `treasury_settlement_address` (pass it from `getLatensStatus`). The amount is `quote.paymentAmountRaw`.
 */
export function planLatensTransfer(
  body: unknown,
  opts: { maxSpendUsd: number; treasury: string },
): LatensPaymentPlan {
  const b = body as { quote?: LatensQuote; accepts?: Record<string, unknown>[] };
  const quote = b.quote;
  if (!quote || !quote.id || !quote.paymentAmountRaw) throw new LatensCheckError("402 body has no quote");
  const option = (b.accepts ?? []).find((a) => Object.values(a).some((v) => v === "evm-transfer"));
  if (!option) throw new LatensCheckError("No evm-transfer payment option offered");

  const recipient = (option.payTo ?? option.recipient) as string | undefined;
  if (!recipient || !/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
    throw new LatensCheckError("evm-transfer option has no recipient address");
  }
  if (!sameAddress(recipient, opts.treasury)) {
    throw new LatensCheckError(`Recipient ${recipient} is not the LATENS treasury settlement address`);
  }
  const asset = option.asset as string | undefined;
  if (asset !== undefined && !sameAddress(asset, ADDRESSES.usdg) && asset !== "USDG") {
    throw new LatensCheckError(`Unexpected asset ${asset}`);
  }
  const network = option.network as string | undefined;
  if (network !== undefined && network !== `eip155:${CHAIN_ID}` && network !== String(CHAIN_ID)) {
    throw new LatensCheckError(`Unexpected network ${network}`);
  }
  const amount = BigInt(quote.paymentAmountRaw);
  const capRaw = BigInt(Math.floor(opts.maxSpendUsd * 1_000_000));
  if (amount <= 0n || amount > capRaw) throw new LatensCheckError(`Quote ${amount} exceeds the cap ${capRaw}`);
  if (Number(quote.totalUsd) > opts.maxSpendUsd) throw new LatensCheckError("Quote total exceeds maxSpendUsd");
  if (quote.quoteExpiresAt !== undefined) {
    const exp = typeof quote.quoteExpiresAt === "number" ? quote.quoteExpiresAt * 1000 : Date.parse(quote.quoteExpiresAt);
    if (Number.isFinite(exp) && exp < Date.now()) throw new LatensCheckError("Quote expired");
  }

  return {
    quote,
    method: "evm-transfer",
    recipient: recipient as Address,
    amount,
    tx: {
      chainId: CHAIN_ID,
      to: ADDRESSES.usdg,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient as Address, amount] }),
      value: 0n,
      description: `Pay LATENS quote ${quote.id}: ${amount} USDG base units to ${recipient}`,
    },
  };
}

export interface RedeemForLatensOptions {
  wallet: Address;
  request: LatensExecuteRequest;
  executor: TxExecutor;
  /** Optional step 1: redeem credits to the wallet first. */
  redeem?: { sku: SkuInput; shares: bigint; minUsdgOut: bigint; config?: SdkConfig };
  fetchImpl?: FetchLike;
}

/**
 * (1) optionally `redeemToVendor` (USDG to the wallet, labelled LATENS); (2) request a quote; (3) pay the quoted
 * recipient with a plain USDG transfer from the wallet; (4) retry with X-Payment.
 */
export async function redeemForLatens(opts: RedeemForLatensOptions): Promise<{
  status: number;
  result: unknown;
  redeemTx?: Hex;
  paymentTx?: Hex;
  plan?: LatensPaymentPlan;
}> {
  const f = opts.fetchImpl ?? fetch;
  if (opts.request.sshPublicKey.includes("PRIVATE KEY")) throw new Error("Refusing to send a private key");
  const status = await getLatensStatus(f);
  if (status.read_only) throw new Error("LATENS is read-only right now");
  if (!status.treasury_settlement_address) throw new Error("LATENS status has no treasury_settlement_address");
  if (latensApiBase !== LATENS_AGENT_API && !sameAddress(status.treasury_settlement_address, ADDRESSES.latensTreasury)) {
    throw new Error("Proxied LATENS status reports an unexpected treasury; refusing to pay");
  }

  let redeemTx: Hex | undefined;
  if (opts.redeem) {
    const ref = makeOrderRef(`latens:${opts.request.gpuModel}:${Date.now()}`);
    redeemTx = await opts.executor.sendTx(
      buildRedeemToVendor(
        { ...opts.redeem, vendor: ADDRESSES.latensEscrow, orderRef: ref },
        opts.redeem.config,
      ),
    );
    await opts.executor.waitForTx(redeemTx);
  }

  const url = `${latensApiBase}/execute`;
  const headers = { "content-type": "application/json", "X-Latens-Wallet": opts.wallet };
  const body = JSON.stringify(opts.request);
  const first = await f(url, { method: "POST", headers, body });
  if (first.status !== 402) return { status: first.status, result: await first.json().catch(() => null), redeemTx };

  const plan = planLatensTransfer(await first.json(), {
    maxSpendUsd: opts.request.maxSpendUsd,
    treasury: status.treasury_settlement_address,
  });
  const paymentTx = await opts.executor.sendTx(plan.tx);
  await opts.executor.waitForTx(paymentTx);

  const xPayment = base64Encode(JSON.stringify({ quoteId: plan.quote.id, txHash: paymentTx }));
  const second = await f(url, { method: "POST", headers: { ...headers, "X-Payment": xPayment }, body });
  return { status: second.status, result: await second.json().catch(() => null), redeemTx, paymentTx, plan };
}
