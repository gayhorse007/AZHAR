import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readBody, sendJson } from "./http.js";

export const TEXEL_PREFIX = "/api/texel/";
const BODY_LIMIT = 64 * 1024;
const UPSTREAM_TIMEOUT_MS = 30_000;

/** Request headers forwarded to Texel. Everything else (cookies, auth, client IPs) is dropped. */
const FORWARD_REQUEST = ["content-type", "accept", "payment-signature", "x-payment"];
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

/**
 * Stateless proxy: `/api/texel/<path>?<query>` -> `<upstream>/<path>?<query>`. The upstream host is fixed, so this
 * is not an open proxy. Nothing about the request (headers, body, instance ids) is logged or kept.
 */
export async function proxyTexel(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  upstream: string,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "POST") throw new HttpError(405, "Method not allowed");

  const path = url.pathname.slice(TEXEL_PREFIX.length);
  if (!isSafePath(path)) throw new HttpError(400, "Invalid Texel path");

  const headers = new Headers();
  for (const name of FORWARD_REQUEST) {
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

  let upstreamRes: Response;
  try {
    upstreamRes = await fetchImpl(`${upstream}/${path}${url.search}`, {
      method,
      headers,
      body: body && body.length > 0 ? new Uint8Array(body) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    sendJson(res, 502, { error: "Texel is unreachable" });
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
