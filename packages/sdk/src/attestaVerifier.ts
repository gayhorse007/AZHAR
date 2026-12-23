import { encodeAbiParameters, isAddress, keccak256, type Address, type Hex } from "viem";
import { CHAIN_ID, robinhoodChain, type SkuSymbol } from "./constants.js";

/**
 * Read-only client for Attesta's onchain verifier on Robinhood Chain. No key, no transactions, no marketplace calls.
 * Types follow Attesta's docs/api.md and the live responses of https://api.attestagpu.xyz.
 *
 * Off by default: callers check `isAttestaVerifierEnabled()` first. Nothing here runs on import.
 */

export const ATTESTA_API = "https://api.attestagpu.xyz";
export const ATTESTA_REGISTRY: Address = "0xB2c9002fC057d5A7499b7402dB18DB44440b73C0";

const TIMEOUT_MS = 4_000;
const TTL_MS = 60_000;
/** Failures are remembered briefly, so an outage does not add a timeout to every request. */
const FAILURE_TTL_MS = 15_000;
const MAX_ENTRIES = 500;

export type AttestaVerdictCode = "match" | "mismatch" | "insufficient_evidence";

export interface AttestaVerdictResult {
  /** "Match", "Mismatch" or "Insufficient Evidence". */
  verdict: string;
  code: AttestaVerdictCode | null;
  deciding_field: string | null;
  /** Result per compared field: "match", "mismatch" or "insufficient". */
  fields: Record<string, string>;
  independent_validators: number;
  flags: string[];
  /** Finalizing transaction. */
  tx_hash: Hex;
  block: number;
}

/** A finalized verdict from the list. Attesta gives its block, but no time and no provider address. */
export interface AttestaVerdict extends AttestaVerdictResult {
  job_key: Hex;
  market_id: number;
  node_index: number;
  gpu: string | null;
  gpu_count: number;
}

export interface AttestaReportStatus {
  committed: boolean;
  commit_tx: Hex | null;
  revealed: boolean;
  reveal_tx: Hex | null;
}

/** One rental on the verifier; `result` is null until its verdict is finalized. */
export interface AttestaVerdictDetail {
  job_key: Hex;
  chain_id: number;
  registry: Address;
  market_id: number;
  marketplace_job_id: Hex | null;
  node_index: number;
  buyer: Address;
  status: string;
  gpu: string | null;
  gpu_count: number;
  policy_version: number;
  validated: boolean;
  registered_tx: Hex | null;
  closed_at: string | null;
  reports: { provider: AttestaReportStatus; buyer: AttestaReportStatus };
  result: AttestaVerdictResult | null;
}

/** Amounts are decimal strings in whole ATTESTA. */
export interface AttestaVerifierConfig {
  chain_id: number;
  contracts: { registry: Address; fees: Address; subsidy: Address; validators: Address };
  seats: { panel_size: number; genesis_seats: number; open_seats: number; open_seats_free: number; active_validators: number; independent_active: number };
  fees_attesta: { base_fee: string; live_add_on: string; dispute_fee: string; marketplace_deposit: string; burn_bps: number };
  subsidy: {
    rate_bps: number;
    new_marketplace_bps: number;
    split_of_base_fee_attesta: { subsidy_pays: string; marketplace_pays: string };
    vault_balance_attesta: string;
    market_cap_attesta: string;
    global_cap_attesta: string;
  };
  registry: { marketplaces: number; policy_version: number; commit_window_s: number; reveal_window_s: number };
}

export interface AttestaTrustSummary {
  totalVerdicts: number;
  matches: number;
  mismatches: number;
  /** matches / totalVerdicts, so verdicts with insufficient evidence lower it. */
  matchRate: number;
  /** Registry job key of the newest verdict. */
  latestVerdictId: Hex;
  latestVerdictBlock: number;
  /** ISO time, or null: Attesta's list gives a block, not a time. */
  latestVerdictAt: string | null;
}

export interface AttestaListQuery {
  /** Node agent address on the registry. Attesta does not accept marketplace names. */
  provider?: Address;
  /** Attesta product, e.g. H100. */
  gpu?: string;
  /** 1 to 100. */
  limit?: number;
}

/** `status` is Attesta's 4xx answer for a request it rejected; undefined when it could not be read. */
export class AttestaError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface AttestaVerifier {
  listAttestaVerdicts(query?: AttestaListQuery): Promise<AttestaVerdict[]>;
  getAttestaVerdict(id: string): Promise<AttestaVerdictDetail>;
  getAttestaVerifierConfig(): Promise<AttestaVerifierConfig>;
}

type Env = Record<string, string | undefined>;

/** True only when ATTESTA_VERIFIER_ENABLED is exactly "true". */
export function isAttestaVerifierEnabled(env: Env = process.env): boolean {
  return env.ATTESTA_VERIFIER_ENABLED === "true";
}

/** An Attesta job id (`job_...`) or a registry job key (0x + 64 hex digits). */
export function isAttestaVerdictId(id: string): boolean {
  return /^(0x[0-9a-fA-F]{64}|job_[A-Za-z0-9_-]{1,100})$/.test(id);
}

/** Attesta's product for a credit; null for A100 and L40S, which it cannot verify onchain (its answer of 2026-12-23). */
export function attestaGpu(sku: SkuSymbol): "H100" | "H200" | null {
  return sku === "AION" ? "H100" : sku === "KYRO" ? "H200" : null;
}

/**
 * The registry's `jobKeyOf(marketId, jobId, segment)`. For an AZHAR rental, `jobId` is the bytes32 `orderRef` from the
 * vault event as is: it is already keccak256 of the order label, so it must not be hashed again.
 */
export function attestaJobKey(marketId: number, jobId: Hex, segment = 0): Hex {
  return keccak256(encodeAbiParameters([{ type: "uint32" }, { type: "bytes32" }, { type: "uint8" }], [marketId, jobId, segment]));
}

export function attestaTxUrl(hash: Hex): string {
  return `${robinhoodChain.blockExplorers!.default.url}/tx/${hash}`;
}
export const ATTESTA_REGISTRY_URL = `${robinhoodChain.blockExplorers!.default.url}/address/${ATTESTA_REGISTRY}`;

/** Counts for a list of verdicts, newest first; null when there are none. */
export function summarizeProviderTrust(verdicts: AttestaVerdict[]): AttestaTrustSummary | null {
  const latest = verdicts[0];
  if (!latest) return null;
  const count = (code: AttestaVerdictCode) => verdicts.filter((v) => v.code === code).length;
  const matches = count("match");
  return {
    totalVerdicts: verdicts.length,
    matches,
    mismatches: count("mismatch"),
    matchRate: matches / verdicts.length,
    latestVerdictId: latest.job_key,
    latestVerdictBlock: latest.block,
    latestVerdictAt: null,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isHash = (v: unknown): v is Hex => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const isHashOrNull = (v: unknown) => v === null || isHash(v);

function isResult(v: unknown): v is AttestaVerdictResult {
  return (
    isObject(v) &&
    typeof v.verdict === "string" &&
    (v.code === null || v.code === "match" || v.code === "mismatch" || v.code === "insufficient_evidence") &&
    isObject(v.fields) &&
    isHash(v.tx_hash) &&
    typeof v.block === "number"
  );
}

function isReport(v: unknown): v is AttestaReportStatus {
  return isObject(v) && typeof v.committed === "boolean" && typeof v.revealed === "boolean" && isHashOrNull(v.commit_tx) && isHashOrNull(v.reveal_tx);
}

function isDetail(v: Record<string, unknown>): boolean {
  return (
    isHash(v.job_key) &&
    typeof v.status === "string" &&
    typeof v.buyer === "string" &&
    isAddress(v.buyer, { strict: false }) &&
    isHashOrNull(v.registered_tx) &&
    isObject(v.reports) &&
    isReport(v.reports.provider) &&
    isReport(v.reports.buyer) &&
    (v.result === null || isResult(v.result))
  );
}

function isRegistry(v: unknown): boolean {
  return typeof v === "string" && v.toLowerCase() === ATTESTA_REGISTRY.toLowerCase();
}

export function createAttestaVerifier(opts: { fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>; now?: () => number } = {}): AttestaVerifier {
  const now = opts.now ?? Date.now;
  const cache = new Map<string, { until: number; value: Promise<Record<string, unknown>> }>();

  async function load(path: string): Promise<Record<string, unknown>> {
    let res: Response;
    let body: unknown;
    try {
      res = await (opts.fetchImpl ?? fetch)(`${ATTESTA_API}${path}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await res.json();
    } catch {
      throw new AttestaError("attesta unavailable");
    }
    if (!res.ok) {
      const message = isObject(body) && isObject(body.error) && typeof body.error.message === "string" ? body.error.message : "";
      if ((res.status === 400 || res.status === 404) && message) throw new AttestaError(message.slice(0, 200), res.status);
      throw new AttestaError("attesta unavailable");
    }
    // Only this chain's known registry counts, whatever the API says.
    const registry = isObject(body) ? (isObject(body.contracts) ? body.contracts.registry : body.registry) : undefined;
    if (!isObject(body) || body.chain_id !== CHAIN_ID || !isRegistry(registry)) throw new AttestaError("attesta unavailable");
    return body;
  }

  /** Concurrent and repeated requests share one call. */
  function get(path: string): Promise<Record<string, unknown>> {
    const hit = cache.get(path);
    if (hit && now() < hit.until) return hit.value;
    cache.delete(path);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    const entry = { until: now() + TTL_MS, value: load(path) };
    cache.set(path, entry);
    entry.value.catch(() => {
      entry.until = now() + FAILURE_TTL_MS;
    });
    return entry.value;
  }

  return {
    async listAttestaVerdicts({ provider, gpu, limit } = {}) {
      const query = new URLSearchParams();
      if (limit !== undefined) query.set("limit", String(limit));
      if (provider) query.set("provider", provider.toLowerCase());
      if (gpu) query.set("gpu", gpu.toUpperCase());
      const body = await get(`/v1/verdicts${query.size ? `?${query}` : ""}`);
      if (!Array.isArray(body.verdicts)) throw new AttestaError("attesta unavailable");
      return body.verdicts.filter((v): v is AttestaVerdict => isResult(v) && isHash((v as AttestaVerdict).job_key));
    },
    async getAttestaVerdict(id) {
      if (!isAttestaVerdictId(id)) throw new AttestaError("id must be an Attesta job id (job_...) or a 0x job key", 400);
      const body = await get(`/v1/verdicts/${id}`);
      if (!isDetail(body)) throw new AttestaError("attesta unavailable");
      return body as unknown as AttestaVerdictDetail;
    },
    async getAttestaVerifierConfig() {
      const body = await get("/v1/verifier/config");
      if (!isObject(body.seats) || !isObject(body.fees_attesta) || !isObject(body.subsidy)) throw new AttestaError("attesta unavailable");
      return body as unknown as AttestaVerifierConfig;
    },
  };
}

/** Default client; everything that uses it shares one cache. */
export const attestaVerifier = createAttestaVerifier();
export const { listAttestaVerdicts, getAttestaVerdict, getAttestaVerifierConfig } = attestaVerifier;
