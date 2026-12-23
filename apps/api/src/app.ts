import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ApiConfig } from "./config.js";
import { applyCors } from "./cors.js";
import { HttpError, sendJson } from "./http.js";
import { createPublicClient, http, type PublicClient } from "viem";
import { createActivityFeed, createAttestaVerifier, robinhoodChain, type ActivityFeed } from "@azhar/sdk";
import { ACTIVITY_PATH, createActivityHandler } from "./activity.js";
import { AGENT_PREFIX, DISCOVERY_PATHS, defaultAgentDeps, handleAgent, type AgentDeps } from "./agent.js";
import { handleMcp } from "./mcp.js";
import { createRateLimiter } from "./ratelimit.js";
import { LATENS_PREFIX, TEXEL_PREFIX, proxyLatens, proxyTexel, type FetchLike } from "./texel.js";

export interface AppOptions {
  /** Upstream fetch for the Texel and LATENS proxies (tests inject a stub). */
  fetchImpl?: FetchLike;
  /** SDK calls behind /api/v1 (tests inject stubs). Default: the SDK against RH_RPC_URL. */
  agentDeps?: AgentDeps;
  /** Source of /api/transactions (tests inject a stub). Default: the SDK feed against RH_RPC_URL. */
  activityFeed?: ActivityFeed;
  /** Requests per minute per client on uncached routes. Default 120. */
  rateLimit?: number;
  /** Access log sink; receives only method, route group, status and duration. */
  log?: (line: string) => void;
}

/**
 * llms.txt is maintained once, in apps/web/public (the web build copies it to the site root). Same relative path
 * from src/ (tests) and dist/ (production; Dockerfile.railway copies apps/web/public). Read once, on first request.
 */
const LLMS_TXT_URL = new URL("../../web/public/llms.txt", import.meta.url);
let llmsTxt: string | null | undefined;
function readLlmsTxt(): string | null {
  if (llmsTxt === undefined) {
    try {
      llmsTxt = readFileSync(LLMS_TXT_URL, "utf8");
    } catch {
      llmsTxt = null;
    }
  }
  return llmsTxt;
}

/** Route group for logs: never the full path, which can carry Texel instance ids. */
function routeGroup(pathname: string): string {
  if (pathname === "/health") return "/health";
  if (pathname === "/mcp") return "/mcp";
  if (pathname === "/llms.txt") return "/llms.txt";
  if (pathname === ACTIVITY_PATH) return ACTIVITY_PATH;
  if (DISCOVERY_PATHS.has(pathname)) return "/.well-known/x402";
  // Agent routes carry no secrets in the path, but keep logs to fixed groups anyway.
  if (pathname.startsWith(AGENT_PREFIX)) return pathname.startsWith("/api/v1/tx/") ? "/api/v1/tx/*" : pathname.startsWith("/api/v1/gpu/") ? "/api/v1/gpu/*" : "/api/v1/*";
  if (pathname.startsWith(TEXEL_PREFIX)) return "/api/texel/*";
  if (pathname.startsWith(LATENS_PREFIX)) return "/api/latens/*";
  return "other";
}

export function createApp(config: ApiConfig, opts: AppOptions = {}): Server {
  const log = opts.log ?? ((line: string) => process.stdout.write(line + "\n"));
  const agentDeps =
    opts.agentDeps ??
    defaultAgentDeps({
      vault: config.mcpEnv.vault,
      publicClient: createPublicClient({ chain: robinhoodChain, transport: http(config.mcpEnv.rpcUrl) }) as PublicClient,
    });

  // Undefined unless ATTESTA_VERIFIER_ENABLED=true: every Attesta feature hangs off this one value.
  const attesta = config.mcpEnv.attesta && {
    verifier: opts.fetchImpl ? createAttestaVerifier({ fetchImpl: opts.fetchImpl }) : config.mcpEnv.attesta,
    providers: config.attestaProviders,
  };
  const overLimit = createRateLimiter(opts.rateLimit ?? 120);
  const handleActivity = createActivityHandler(
    opts.activityFeed ??
      createActivityFeed({
        vault: config.mcpEnv.vault,
        // Batched: the first read needs one block per event for its timestamp.
        publicClient: createPublicClient({
          chain: robinhoodChain,
          transport: http(config.mcpEnv.rpcUrl, { batch: { batchSize: 50 }, timeout: 15_000, retryCount: 1 }),
        }) as PublicClient,
      }),
  );

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Nothing here is a page: proxied vendor responses must never run as one on this origin.
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; sandbox");
    res.setHeader("Strict-Transport-Security", "max-age=63072000");
    if (applyCors(req, res, config.allowedOrigins)) return;

    if (url.pathname === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
      // Origins are public by nature (any site can probe them); listing them makes CORS setup checkable.
      sendJson(res, 200, { ok: true, corsOrigins: [...config.allowedOrigins] });
      return;
    }
    if (url.pathname === "/llms.txt") {
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
      const text = readLlmsTxt();
      if (text === null) throw new HttpError(404, "Not found");
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" });
      res.end(req.method === "HEAD" ? undefined : text);
      return;
    }
    if (url.pathname === ACTIVITY_PATH) {
      await handleActivity(req, res, url);
      return;
    }
    // Everything below calls the chain or a vendor on each request.
    const wait = overLimit(req);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      throw new HttpError(429, "Too many requests");
    }
    if (DISCOVERY_PATHS.has(url.pathname) || url.pathname.startsWith(AGENT_PREFIX)) {
      await handleAgent(req, res, url, agentDeps, config.texelUpstream, opts.fetchImpl, { mcpAuthRequired: Boolean(config.mcpAuthToken), attesta });
      return;
    }
    if (url.pathname === "/mcp") {
      await handleMcp(req, res, config.mcpEnv, config.mcpAuthToken);
      return;
    }
    if (url.pathname.startsWith(TEXEL_PREFIX)) {
      await proxyTexel(req, res, url, config.texelUpstream, opts.fetchImpl);
      return;
    }
    if (url.pathname.startsWith(LATENS_PREFIX)) {
      await proxyLatens(req, res, url, config.latensUpstream, opts.fetchImpl);
      return;
    }
    throw new HttpError(404, "Not found");
  }

  return createHttpServer((req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? "/", "http://localhost");
    res.on("finish", () => log(`${req.method} ${routeGroup(url.pathname)} ${res.statusCode} ${Date.now() - started}ms`));
    handle(req, res, url).catch((err: unknown) => {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      // No request details in logs: they can carry payment signatures or instance ids.
      log(`error ${routeGroup(url.pathname)}: ${err instanceof Error ? err.name : "unknown"}`);
      if (!res.headersSent) sendJson(res, 500, { error: "Internal error" });
      else res.destroy();
    });
  });
}
