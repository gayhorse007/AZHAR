import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readBody, sendJson } from "./http.js";

export const TEXEL_PREFIX = "/api/texel/";
const BODY_LIMIT = 64 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;

/** Request headers forwarded to Texel. Everything else (cookies, auth, client IPs) is dropped. */
const TEXEL_FORWARD_REQUEST = ["content-type", "accept", "payment-signature", "x-payment"];
/** Response headers passed back. Set-Cookie and hop-by-hop headers are dropped. */
const FORWARD_RESPONSE = [
  "content-type",
  "payment-required",
  "payment-response",
  "x-payment-required",
  "x-payment-response",
  "retry-after",
];

/** Letters, digits and URL-safe punctuation only; no `..` segments. */
const SAFE_PATH = /^[A-Za-z0-9._~\-/%]*$/;

/**
 * The path must stay under the upstream's /api/v1. Checked after decoding, because the upstream may decode
 * `%2f` and `%2e` itself: an encoded `..%2f` would otherwise escape the prefix there.
 */
export function isSafePath(path: string): boolean {
  if (!path || !SAFE_PATH.test(path)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (/[\\\0]/.test(decoded) || decoded.startsWith("/")) return false;
  return decoded.split("/").every((s) => s !== ".." && s !== ".");
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface UpstreamSpec {
  /** Route prefix on this API, e.g. `/api/texel/`. */
  prefix: string;
  /** Fixed upstream base, e.g. `https://texel.run/api/v1`. */
  upstream: string;
  /** Vendor name for error messages. */
  name: string;
  /** Request headers forwarded upstream (lowercase). */
  forwardRequest: readonly string[];
}

/**
 * Stateless proxy: `<prefix><path>?<query>` -> `<upstream>/<path>?<query>`. The upstream host is fixed, so this
 * is not an open proxy. Nothing about the request (headers, body, instance ids) is logged or kept.
 */
export async function proxyUpstream(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  spec: UpstreamSpec,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "POST") throw new HttpError(405, "Method not allowed");

  const path = url.pathname.slice(spec.prefix.length);
  if (!isSafePath(path)) throw new HttpError(400, `Invalid ${spec.name} path`);

  const headers = new Headers();
  for (const name of spec.forwardRequest) {
    const v = req.headers[name];
    if (typeof v === "string") headers.set(name, v);
  }

  let body: Buffer | undefined;
  if (method === "POST") {
    body = await readBody(req, BODY_LIMIT);
    const type = headers.get("content-type") ?? "";
    if (body.length > 0 && !type.toLowerCase().startsWith("application/json")) {
      throw new HttpError(415, "Only application/json bodies are forwarded");
    }
  }

  await relay(res, `${spec.upstream}/${path}${url.search}`, { method, headers, body }, spec.name, fetchImpl);
}

/** Request headers `POST /api/v1/gpu/rent` forwards to Texel (x402 v2 and v1 payment headers). */
export const TEXEL_PAYMENT_HEADERS = TEXEL_FORWARD_REQUEST;

/**
 * Sends one request to a fixed upstream URL and streams the answer back with only the allow-listed response
 * headers (x402 challenge and receipt included). Nothing is logged or kept.
 */
export async function relay(
  res: ServerResponse,
  target: string,
  init: { method: string; headers: Headers; body?: Buffer | undefined },
  name: string,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  let upstreamRes: Response;
  try {
    upstreamRes = await fetchImpl(target, {
      method: init.method,
      headers: init.headers,
      body: init.body && init.body.length > 0 ? new Uint8Array(init.body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    sendJson(res, 502, { error: `${name} is unreachable` });
    return;
  }

  const out: Record<string, string> = {};
  for (const name of FORWARD_RESPONSE) {
    const v = upstreamRes.headers.get(name);
    if (v !== null) out[name] = v;
  }
  const data = Buffer.from(await upstreamRes.arrayBuffer());
  out["content-length"] = String(data.length);
  out["cache-control"] = "no-store";
  res.writeHead(upstreamRes.status, out);
  res.end(data);
}

/** `/api/texel/*` -> Texel's public API. */
export function proxyTexel(req: IncomingMessage, res: ServerResponse, url: URL, upstream: string, fetchImpl?: FetchLike) {
  return proxyUpstream(req, res, url, { prefix: TEXEL_PREFIX, upstream, name: "Texel", forwardRequest: TEXEL_FORWARD_REQUEST }, fetchImpl);
}

export const LATENS_PREFIX = "/api/latens/";
/** X-Latens-Wallet names the paying wallet (public); X-Payment carries the quote id and payment tx hash. */
const LATENS_FORWARD_REQUEST = ["content-type", "accept", "x-payment", "x-latens-wallet"];

/** `/api/latens/*` -> LATENS agent API (`https://latens.trade/api/v1/agent`). */
export function proxyLatens(req: IncomingMessage, res: ServerResponse, url: URL, upstream: string, fetchImpl?: FetchLike) {
  return proxyUpstream(req, res, url, { prefix: LATENS_PREFIX, upstream, name: "LATENS", forwardRequest: LATENS_FORWARD_REQUEST }, fetchImpl);
}
