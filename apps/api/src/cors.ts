import type { IncomingMessage, ServerResponse } from "node:http";

/** Request headers browsers may send: JSON, x402 payment signatures (v2 and v1), LATENS wallet, MCP and its auth. */
export const ALLOWED_REQUEST_HEADERS = [
  "content-type",
  "accept",
  "authorization",
  "payment-signature",
  "x-payment",
  "x-latens-wallet",
  "mcp-protocol-version",
  "mcp-session-id",
  "last-event-id",
];

/** Response headers browser code may read: x402 challenges and receipts (v2 and v1), MCP session id. */
export const EXPOSED_RESPONSE_HEADERS = [
  "PAYMENT-REQUIRED",
  "PAYMENT-RESPONSE",
  "X-PAYMENT-REQUIRED",
  "X-PAYMENT-RESPONSE",
  "Mcp-Session-Id",
];

const ALLOWED_METHODS = "GET, POST, OPTIONS";

/**
 * Applies the CORS policy. Returns true when the request has been fully answered (a preflight, or a browser
 * request from an origin that is not allowed); the caller must then stop.
 *
 * Requests without an Origin header (curl, agents, server-to-server) are not browser requests and pass through.
 */
export function applyCors(req: IncomingMessage, res: ServerResponse, allowed: Set<string>): boolean {
  const origin = req.headers.origin;
  res.setHeader("Vary", "Origin");
  if (!origin) {
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return true;
    }
    return false;
  }

  if (!allowed.has(origin)) {
    res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Origin not allowed" }));
    return true;
  }

  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Expose-Headers", EXPOSED_RESPONSE_HEADERS.join(", "));

  if (req.method === "OPTIONS") {
    const requested = String(req.headers["access-control-request-headers"] ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    const refused = requested.filter((h) => !ALLOWED_REQUEST_HEADERS.includes(h));
    if (refused.length > 0) {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: `Header not allowed: ${refused.join(", ")}` }));
      return true;
    }
    res.writeHead(204, {
      "Access-Control-Allow-Methods": ALLOWED_METHODS,
      "Access-Control-Allow-Headers": ALLOWED_REQUEST_HEADERS.join(", "),
      "Access-Control-Max-Age": "600",
    });
    res.end();
    return true;
  }
  return false;
}
