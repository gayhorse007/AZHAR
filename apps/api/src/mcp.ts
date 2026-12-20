import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer, type ServerEnv } from "@azhar/mcp/server";
import { HttpError, readBody, sendJson } from "./http.js";

const BODY_LIMIT = 1024 * 1024;

function tokenMatches(header: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  if (!m) return false;
  const a = Buffer.from(m[1]!);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Stateless Streamable HTTP: a fresh MCP server and transport per request, JSON responses, no sessions.
 * Same tools as the stdio server; without a key they only return unsigned transactions.
 */
export async function handleMcp(
  req: IncomingMessage,
  res: ServerResponse,
  env: ServerEnv,
  authToken: string | undefined,
): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    throw new HttpError(405, "Method not allowed: this MCP endpoint is stateless and accepts POST only");
  }
  if (authToken && !tokenMatches(req.headers.authorization, authToken)) {
    res.setHeader("WWW-Authenticate", "Bearer");
    throw new HttpError(401, "Unauthorized");
  }

  const raw = await readBody(req, BODY_LIMIT);
  let body: unknown;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null });
    return;
  }

  const server = createServer(env);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
