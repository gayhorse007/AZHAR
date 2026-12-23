import { x402Client, x402HTTPClient, type PaymentRequired, type PaymentRequirements } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import type { Address, Hex } from "viem";
import {
  ADDRESSES,
  TEXEL_API,
  TEXEL_MAX_MINUTES,
  TEXEL_MIN_MINUTES,
  X402_NETWORK,
  getSku,
} from "./constants.js";
import type { SdkConfig } from "./client.js";
import { buildRedeemToVendor, orderRef as makeOrderRef } from "./tx.js";
import { base64Decode, sameAddress, type FetchLike, type TxExecutor } from "./util.js";
import type { SkuInput } from "./vault.js";

let texelApiBase: string = TEXEL_API;

/**
 * Route Texel calls through another base URL, e.g. a stateless proxy that adds CORS headers
 * (`https://api.example.com/api/texel`). Payment requirements are still verified here, in the client, so a
 * proxy cannot redirect the payment: `payTo` must be Texel Credits and the amount must be within `maxUsdg`.
 * Call with no argument to go back to Texel directly.
 */
export function setTexelApiBase(base?: string): void {
  if (!base) {
    texelApiBase = TEXEL_API;
    return;
  }
  const u = new URL(base);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Texel API base must be an http(s) URL");
  texelApiBase = base.replace(/\/+$/, "");
}

export function getTexelApiBase(): string {
  return texelApiBase;
}

/** Minimal EIP-712 signer accepted by @x402/evm (a viem LocalAccount satisfies it). */
export interface X402Signer {
  readonly address: Address;
  signTypedData(message: {
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    primaryType: string;
    message: Record<string, unknown>;
  }): Promise<Hex>;
}

export interface TexelGpu {
  id: string;
  name: string;
  vramGb: number;
  /** Listed rate in Texel credits per hour (1 credit = $1). x402 rentals pay this less 30%. */
  rateCreditsPerHour: number;
  open: boolean;
}

/** GET https://texel.run/api/v1/gpus (no key). */
export async function listTexelGpus(fetchImpl: FetchLike = fetch): Promise<TexelGpu[]> {
  const res = await fetchImpl(`${texelApiBase}/gpus`);
  if (!res.ok) throw new Error(`Texel /gpus failed: HTTP ${res.status}`);
  const body = (await res.json()) as {
    open?: string[];
    data?: { id: string; name: string; vramGb: number; rateCreditsPerHour: number }[];
  };
  const open = new Set(body.open ?? []);
  return (body.data ?? []).map((g) => ({ ...g, open: open.has(g.id) }));
}

/** Texel GPUs for one credit SKU. */
export async function listTexelGpusForSku(sku: SkuInput, fetchImpl: FetchLike = fetch): Promise<TexelGpu[]> {
  const ids = new Set(getSku(sku).texelSkus);
  return (await listTexelGpus(fetchImpl)).filter((g) => ids.has(g.id));
}

/** Texel's x402 rate: the listed rate less 30%, in USDG base units per hour. */
export function texelX402RatePerHour(rateCreditsPerHour: number): bigint {
  return BigInt(Math.round(rateCreditsPerHour * 0.7 * 1_000_000));
}

export class PaymentCheckError extends Error {}

/**
 * Verify Texel's 402 offer before signing: exact scheme on eip155:4663, USDG asset, Texel Credits recipient,
 * and an amount no greater than `maxUsdg`.
 */
export function verifyTexelRequirements(req: PaymentRequirements | undefined, maxUsdg: bigint): PaymentRequirements {
  if (!req) throw new PaymentCheckError("Texel 402 has no payment options");
  if (req.scheme !== "exact") throw new PaymentCheckError(`Unexpected scheme ${req.scheme}`);
  if (req.network !== X402_NETWORK) throw new PaymentCheckError(`Unexpected network ${req.network}`);
  if (!sameAddress(req.asset, ADDRESSES.usdg)) throw new PaymentCheckError(`Unexpected asset ${req.asset}`);
  if (!sameAddress(req.payTo, ADDRESSES.texelCredits)) throw new PaymentCheckError(`Unexpected payTo ${req.payTo}`);
  const amount = BigInt(req.amount);
  if (amount <= 0n) throw new PaymentCheckError("Non-positive amount");
  if (amount > maxUsdg) throw new PaymentCheckError(`Texel asks ${amount} USDG units, above the cap of ${maxUsdg}`);
  return req;
}

export function decodePaymentRequired(header: string | null): PaymentRequired {
  if (!header) throw new PaymentCheckError("Missing PAYMENT-REQUIRED header");
  return JSON.parse(base64Decode(header)) as PaymentRequired;
}

export interface TexelLaunchRequest {
  /** Texel SKU id, e.g. "h100-sxm". */
  gpu: string;
  /** 10..1440, default 10. */
  minutes?: number;
  /** SSH public key (e.g. "ssh-ed25519 AAAA..."). Never pass a private key. */
  sshKey: string;
}

/** Instance JSON as returned by Texel. Keep `id` private: it acts as a read capability. */
export interface TexelInstance {
  id?: string;
  ssh?: unknown;
  creditsLastSeconds?: number;
  [key: string]: unknown;
}

function validateLaunch(req: TexelLaunchRequest): Required<TexelLaunchRequest> {
  const minutes = req.minutes ?? TEXEL_MIN_MINUTES;
  if (!Number.isInteger(minutes) || minutes < TEXEL_MIN_MINUTES || minutes > TEXEL_MAX_MINUTES) {
    throw new Error(`minutes must be an integer in ${TEXEL_MIN_MINUTES}..${TEXEL_MAX_MINUTES}`);
  }
  if (!/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+/.test(req.sshKey.trim())) {
    throw new Error("sshKey must be an OpenSSH public key");
  }
  if (req.sshKey.includes("PRIVATE KEY")) throw new Error("Refusing to send a private key");
  return { gpu: req.gpu, minutes, sshKey: req.sshKey.trim() };
}

/**
 * POST a JSON body to a Texel endpoint that answers 402 with x402 v2 requirements, verify them, sign with
 * EIP-3009 via @x402/evm and retry with PAYMENT-SIGNATURE.
 */
async function paidPost(
  url: string,
  body: unknown,
  signer: X402Signer,
  maxUsdg: bigint,
  fetchImpl: FetchLike,
): Promise<{ status: number; json: unknown; paid: bigint }> {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const first = await fetchImpl(url, init);
  if (first.status !== 402) {
    return { status: first.status, json: await safeJson(first), paid: 0n };
  }
  const paymentRequired = decodePaymentRequired(first.headers.get("PAYMENT-REQUIRED"));
  const accepted = verifyTexelRequirements(paymentRequired.accepts?.[0], maxUsdg);

  const client = new x402Client((_v, reqs) => reqs[0]!);
  registerExactEvmScheme(client, {
    signer,
    networks: [X402_NETWORK],
    // Defense in depth: only the verified requirement is ever eligible for signing.
    policies: [
      (_v, reqs) =>
        reqs.filter(
          (r) =>
            r.network === accepted.network &&
            sameAddress(r.asset, accepted.asset) &&
            sameAddress(r.payTo, accepted.payTo) &&
            BigInt(r.amount) <= maxUsdg,
        ),
    ],
  });
  // Replace the library's default $1 cap with a USDG-only cap equal to our verified maxUsdg.
  client.setSpendControls({
    maxAmountPerPayment: false,
    allowedAssets: [{ network: X402_NETWORK, asset: ADDRESSES.usdg, maxAmountPerPayment: maxUsdg.toString() }],
  });
  const http = new x402HTTPClient(client);
  const payload = await http.createPaymentPayload({ ...paymentRequired, accepts: [accepted] });
  const headers = http.encodePaymentSignatureHeader(payload);

  const second = await fetchImpl(url, { ...init, headers: { ...init.headers, ...headers } });
  return { status: second.status, json: await safeJson(second), paid: BigInt(accepted.amount) };
}

async function safeJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export interface LaunchTexelOptions {
  signer: X402Signer;
  request: TexelLaunchRequest;
  /** Hard cap on what the wallet will sign, in USDG base units. */
  maxUsdg: bigint;
  fetchImpl?: FetchLike;
}

export interface TexelLaunchResult {
  status: number;
  instance: TexelInstance | null;
  /** USDG base units authorized via x402 (0 if no payment was made). */
  paid: bigint;
  error?: string;
}

/** Launch a Texel GPU paying with x402 from the signer's wallet. */
export async function launchTexelGpu(opts: LaunchTexelOptions): Promise<TexelLaunchResult> {
  const req = validateLaunch(opts.request);
  const { status, json, paid } = await paidPost(
    `${texelApiBase}/instances`,
    req,
    opts.signer,
    opts.maxUsdg,
    opts.fetchImpl ?? fetch,
  );
  if (status === 503) return { status, instance: null, paid: 0n, error: "Texel has no capacity; no funds moved" };
  if (status === 409) return { status, instance: null, paid: 0n, error: "This wallet already has an active instance" };
  // A payment was already authorized if Texel asked for one: report it, so callers do not simply pay again.
  if (status < 200 || status >= 300) return { status, instance: null, paid, error: JSON.stringify(json) };
  return { status, instance: json as TexelInstance, paid };
}

export interface RedeemForTexelOptions extends LaunchTexelOptions {
  sku: SkuInput;
  /** Credits to redeem (18 decimals). */
  shares: bigint;
  minUsdgOut: bigint;
  executor: TxExecutor;
  config?: SdkConfig;
  /** Client-side label hashed into the onchain order reference. Do not use the Texel instance id. */
  orderLabel?: string;
}

/**
 * Two steps: (1) `redeemToVendor` sends USDG from the vault to the caller's wallet, labelled Texel;
 * (2) the same wallet pays Texel via x402. The vault never pays Texel directly.
 */
export async function redeemForTexel(
  opts: RedeemForTexelOptions,
): Promise<TexelLaunchResult & { redeemTx: Hex }> {
  validateLaunch(opts.request);
  const ref = makeOrderRef(opts.orderLabel ?? `texel:${opts.request.gpu}:${Date.now()}`);
  const redeem = buildRedeemToVendor(
    { sku: opts.sku, shares: opts.shares, minUsdgOut: opts.minUsdgOut, vendor: ADDRESSES.texelCredits, orderRef: ref },
    opts.config,
  );
  const redeemTx = await opts.executor.sendTx(redeem);
  await opts.executor.waitForTx(redeemTx);
  const result = await launchTexelGpu(opts);
  return { ...result, redeemTx };
}

/** GET /api/v1/instances/{id} (no key). Keep the id private. */
export async function getTexelInstance(id: string, fetchImpl: FetchLike = fetch): Promise<TexelInstance> {
  const res = await fetchImpl(`${texelApiBase}/instances/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`Texel instance lookup failed: HTTP ${res.status}`);
  return (await res.json()) as TexelInstance;
}

/** POST /api/v1/instances/{id}/minutes from the same wallet (x402 if Texel asks for payment). */
export async function extendTexelInstance(
  id: string,
  minutes: number,
  signer: X402Signer,
  maxUsdg: bigint,
  fetchImpl: FetchLike = fetch,
): Promise<{ status: number; json: unknown; paid: bigint }> {
  if (!Number.isInteger(minutes) || minutes <= 0) throw new Error("minutes must be a positive integer");
  return paidPost(`${texelApiBase}/instances/${encodeURIComponent(id)}/minutes`, { minutes }, signer, maxUsdg, fetchImpl);
}

/** POST /api/v1/instances/{id}/terminate. Unused prepaid minutes return to the wallet's Texel credits. */
export async function terminateTexelInstance(id: string, fetchImpl: FetchLike = fetch): Promise<{ status: number; json: unknown }> {
  const res = await fetchImpl(`${texelApiBase}/instances/${encodeURIComponent(id)}/terminate`, { method: "POST" });
  return { status: res.status, json: await safeJson(res) };
}

const SSH_USER = "[A-Za-z_][A-Za-z0-9_.-]*";
const SSH_HOST = "(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\\[[0-9A-Fa-f:.]+\\])";
const SSH_COMMAND = new RegExp(`^(?:ssh )?(?:-p (\\d{1,5}) )?(${SSH_USER}@${SSH_HOST})(?: -p (\\d{1,5}))?$`);

function safeSsh(text: string): string | null {
  const m = SSH_COMMAND.exec(text.trim().replace(/ +/g, " "));
  if (!m) return null;
  const port = m[1] ?? m[3];
  return `ssh ${m[2]}${port ? ` -p ${port}` : ""}`;
}

/**
 * `ssh` command from Texel's `ssh` field (string or { user, host, port }). People and agents paste this into a shell,
 * so only `ssh user@host [-p port]` is accepted; anything else (options, shell characters) returns null.
 */
export function formatSshCommand(ssh: unknown): string | null {
  if (!ssh) return null;
  if (typeof ssh === "string") return safeSsh(ssh);
  if (typeof ssh === "object") {
    const s = ssh as { user?: unknown; host?: unknown; port?: unknown; command?: unknown };
    if (typeof s.command === "string") return safeSsh(s.command);
    if (typeof s.user === "string" && typeof s.host === "string") {
      return safeSsh(`${s.user}@${s.host}${s.port !== undefined ? ` -p ${String(s.port)}` : ""}`);
    }
  }
  return null;
}
