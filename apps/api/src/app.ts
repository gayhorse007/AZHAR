import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ApiConfig } from "./config.js";
import { applyCors } from "./cors.js";
import { HttpError, sendJson } from "./http.js";
import { handleMcp } from "./mcp.js";
import { LATENS_PREFIX, TEXEL_PREFIX, proxyLatens, proxyTexel, type FetchLike } from "./texel.js";

export interface AppOptions {
  /** Upstream fetch for the Texel and LATENS proxies (tests inject a stub). */
  fetchImpl?: FetchLike;
  /** Access log sink; receives only method, route group, status and duration. */
  log?: (line: string) => void;
}

/** Route group for logs: never the full path, which can carry Texel instance ids. */
function routeGroup(pathname: string): string {
  if (pathname === "/health") return "/health";
  if (pathname === "/mcp") return "/mcp";
  if (pathname.startsWith(TEXEL_PREFIX)) return "/api/texel/*";
  if (pathname.startsWith(LATENS_PREFIX)) return "/api/latens/*";
  return "other";
}

export function createApp(config: ApiConfig, opts: AppOptions = {}): Server {
  const log = opts.log ?? ((line: string) => process.stdout.write(line + "\n"));

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (applyCors(req, res, config.allowedOrigins)) return;

    if (url.pathname === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
      // Origins are public by nature (any site can probe them); listing them makes CORS setup checkable.
      sendJson(res, 200, { ok: true, corsOrigins: [...config.allowedOrigins] });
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
