import { isAddress, type Address } from "viem";
import { attestaVerifier } from "@azhar/sdk";
import { readEnv, type ServerEnv } from "@azhar/mcp/server";

export const TEXEL_UPSTREAM = "https://texel.run/api/v1";
export const LATENS_UPSTREAM = "https://latens.trade/api/v1/agent";
const MIN_TOKEN_LENGTH = 24;

export type AttestaProviders = { texel?: Address; latens?: Address };

export interface ApiConfig {
  host: string;
  port: number;
  /** Exact origins allowed to call this API from a browser. Empty: browsers are refused. */
  allowedOrigins: Set<string>;
  /** Bearer token required on POST /mcp when set. */
  mcpAuthToken: string | undefined;
  /** True only when ALLOW_REMOTE_SIGNING=true, MCP_AUTH_TOKEN and AGENT_PRIVATE_KEY are all set. */
  remoteSigning: boolean;
  texelUpstream: string;
  latensUpstream: string;
  /** Attesta node agent address of each GPU vendor. Empty unless configured: Attesta knows addresses, not names. */
  attestaProviders: AttestaProviders;
  /** Environment handed to the MCP tools. Has no private key unless remote signing is enabled. */
  mcpEnv: ServerEnv;
}

export class ConfigError extends Error {}

function optionalAddress(env: NodeJS.ProcessEnv, name: string): Address | undefined {
  const value = env[name]?.trim();
  if (!value) return undefined;
  if (!isAddress(value)) throw new ConfigError(`${name} is not an address`);
  return value;
}

/** Parses `https://a.com, http://localhost:3000` into exact origins. Wildcards are rejected. */
export function parseOrigins(value: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const raw of (value ?? "").split(",")) {
    const item = raw.trim();
    if (!item) continue;
    if (item.includes("*")) throw new ConfigError(`CORS_ALLOWED_ORIGINS must list exact origins, got "${item}"`);
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      throw new ConfigError(`CORS_ALLOWED_ORIGINS has an invalid origin: "${item}"`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new ConfigError(`CORS_ALLOWED_ORIGINS origins must be http(s): "${item}"`);
    }
    out.add(url.origin);
  }
  return out;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const port = Number(env.PORT || 8080);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ConfigError(`Invalid PORT: ${env.PORT}`);

  const mcpAuthToken = env.MCP_AUTH_TOKEN?.trim() || undefined;
  if (mcpAuthToken && mcpAuthToken.length < MIN_TOKEN_LENGTH) {
    throw new ConfigError(`MCP_AUTH_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters`);
  }

  // A key on a public server can be spent by anyone who reaches /mcp, so it needs two explicit opt-ins.
  const keyPresent = Boolean(env.AGENT_PRIVATE_KEY?.trim());
  const allowRemoteSigning = env.ALLOW_REMOTE_SIGNING === "true";
  if (keyPresent && !(allowRemoteSigning && mcpAuthToken)) {
    throw new ConfigError(
      "AGENT_PRIVATE_KEY is set, but remote signing needs both ALLOW_REMOTE_SIGNING=true and MCP_AUTH_TOKEN. " +
        "Unset AGENT_PRIVATE_KEY to serve unsigned transactions only.",
    );
  }

  const mcpEnv = readEnv(env);
  // The MCP package bundles its own SDK copy, whose errors fail instanceof here. One client also means one cache.
  if (mcpEnv.attesta) mcpEnv.attesta = attestaVerifier;
  const remoteSigning = keyPresent && allowRemoteSigning && Boolean(mcpAuthToken);
  if (remoteSigning && !mcpEnv.privateKey) throw new ConfigError("AGENT_PRIVATE_KEY is not a 32-byte hex key");
  if (!remoteSigning) mcpEnv.privateKey = undefined;

  return {
    host: "0.0.0.0",
    port,
    allowedOrigins: parseOrigins(env.CORS_ALLOWED_ORIGINS),
    mcpAuthToken,
    remoteSigning,
    texelUpstream: TEXEL_UPSTREAM,
    latensUpstream: LATENS_UPSTREAM,
    attestaProviders: mcpEnv.attesta
      ? { texel: optionalAddress(env, "ATTESTA_PROVIDER_TEXEL"), latens: optionalAddress(env, "ATTESTA_PROVIDER_LATENS") }
      : {},
    mcpEnv,
  };
}
