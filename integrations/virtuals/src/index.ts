/**
 * AZHAR tools for Virtuals GAME agents (@virtuals-protocol/game), built from ../azhar-game-tools.json.
 *
 * Read-only: every function is one HTTP call to the AZHAR agent API. Builders return unsigned transactions
 * ({ chainId, to, data, value, steps[] }) for the user's own wallet; nothing is signed or sent here.
 *
 * Usage in a GAME project:
 *   import * as game from "@virtuals-protocol/game";
 *   import { createAzharWorker } from "./integrations/virtuals/src/index.js";
 *   const worker = createAzharWorker(game);              // add to new GameAgent(apiKey, { workers: [worker], ... })
 *
 * Without the SDK, call the tools directly: await callAzharTool("azhar_list_credits", {}).
 */
import manifest from "../azhar-game-tools.json" with { type: "json" };

export interface ToolArg {
  name: string;
  description: string;
  type?: string;
  optional?: boolean;
}
export interface ToolSpec {
  name: string;
  description: string;
  args: ToolArg[];
  http: { method: "GET" | "POST"; path: string; query?: string[]; body?: string[] };
}

export const AZHAR_TOOLS = manifest.functions as ToolSpec[];
export const DEFAULT_API_URL = manifest.apiBaseUrl;

type Args = Record<string, string | number | undefined>;

/** Calls one AZHAR tool by name. Throws with the API's error message on a non-2xx answer. */
export async function callAzharTool(name: string, args: Args, apiUrl: string = DEFAULT_API_URL): Promise<unknown> {
  const tool = AZHAR_TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unknown AZHAR tool ${name}`);
  for (const a of tool.args) {
    if (!a.optional && (args[a.name] === undefined || args[a.name] === "")) throw new Error(`Missing argument ${a.name}`);
  }
  const base = apiUrl.replace(/\/+$/, "");
  let url = `${base}${tool.http.path}`;
  const init: RequestInit = { method: tool.http.method, headers: { accept: "application/json" } };
  if (tool.http.method === "GET") {
    const q = new URLSearchParams();
    for (const k of tool.http.query ?? []) if (args[k] !== undefined && args[k] !== "") q.set(k, String(args[k]));
    if ([...q].length) url += `?${q}`;
  } else {
    const body: Record<string, string | number> = {};
    for (const k of tool.http.body ?? []) {
      const v = args[k];
      if (v === undefined || v === "") continue;
      body[k] = k === "slippageBps" ? Number(v) : v;
    }
    init.headers = { "content-type": "application/json", accept: "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) throw new Error(`AZHAR API ${res.status}: ${data.message ?? data.error ?? res.statusText}`);
  return data;
}

// ------------------------------------------------------------------ GAME SDK wiring

/** The parts of @virtuals-protocol/game used here; pass the imported module (`import * as game from ...`). */
export interface GameSdk {
  GameFunction: new (opts: {
    name: string;
    description: string;
    args: readonly { name: string; description: string; type?: string; optional?: boolean }[];
    executable: (args: Partial<Record<string, string>>, logger: (msg: string) => void) => Promise<unknown>;
  }) => unknown;
  GameWorker: new (opts: { id: string; name: string; description: string; functions: unknown[] }) => unknown;
  ExecutableGameFunctionResponse: new (status: never, feedback: string) => unknown;
  ExecutableGameFunctionStatus: { Done: unknown; Failed: unknown };
}

export function createAzharFunctions(game: GameSdk, apiUrl: string = DEFAULT_API_URL): unknown[] {
  const respond = (ok: boolean, feedback: string) =>
    new game.ExecutableGameFunctionResponse((ok ? game.ExecutableGameFunctionStatus.Done : game.ExecutableGameFunctionStatus.Failed) as never, feedback);
  return AZHAR_TOOLS.map(
    (tool) =>
      new game.GameFunction({
        name: tool.name,
        description: tool.description,
        args: tool.args,
        executable: async (args, logger) => {
          try {
            const data = await callAzharTool(tool.name, args, apiUrl);
            logger(`${tool.name} ok`);
            return respond(true, JSON.stringify(data));
          } catch (e) {
            return respond(false, e instanceof Error ? e.message : String(e));
          }
        },
      }),
  );
}

export function createAzharWorker(game: GameSdk, apiUrl: string = DEFAULT_API_URL): unknown {
  return new game.GameWorker({ ...manifest.worker, functions: createAzharFunctions(game, apiUrl) });
}
