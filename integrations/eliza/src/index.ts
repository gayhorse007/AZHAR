/**
 * AZHAR plugin for ElizaOS: read actions and unsigned-transaction builders over the AZHAR HTTP agent API.
 *
 * Read-only by design: it never holds a key and never signs or sends anything. Builder actions return
 * `{ chainId, to, data, value, steps[] }` for the user's own wallet to sign.
 *
 * Settings (runtime.getSetting or process.env):
 *   AZHAR_API_URL  default https://azharapi-production.up.railway.app
 *
 * The types below mirror the parts of @elizaos/core's Plugin and Action interfaces this plugin uses, so the file
 * compiles without the package installed; in an Eliza project the objects are passed to the real runtime unchanged.
 */

export const DEFAULT_API_URL = "https://azharapi-production.up.railway.app";
export const SKUS = ["AION", "KYRO", "ORBI", "LUMA"] as const;
export type Sku = (typeof SKUS)[number];

// ------------------------------------------------------------------ minimal @elizaos/core shapes

interface Memory {
  content: { text?: string; [key: string]: unknown };
}
interface Runtime {
  getSetting(key: string): string | boolean | number | null | undefined;
}
interface Content {
  text: string;
  data?: unknown;
}
type HandlerCallback = (response: Content) => Promise<unknown> | unknown;
interface ActionResult {
  success: boolean;
  text?: string;
  data?: Record<string, unknown>;
  error?: string;
}
export interface Action {
  name: string;
  similes: string[];
  description: string;
  examples: { name: string; content: Content }[][];
  validate: (runtime: Runtime, message: Memory) => Promise<boolean>;
  handler: (
    runtime: Runtime,
    message: Memory,
    state?: unknown,
    options?: Record<string, unknown>,
    callback?: HandlerCallback,
  ) => Promise<ActionResult>;
}
export interface Plugin {
  name: string;
  description: string;
  actions: Action[];
}

// ------------------------------------------------------------------ HTTP client

function apiUrl(runtime: Runtime): string {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
  const v = runtime.getSetting("AZHAR_API_URL") ?? env?.AZHAR_API_URL;
  return String(v || DEFAULT_API_URL).replace(/\/+$/, "");
}

async function call(base: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { accept: "application/json" } : { "content-type": "application/json", accept: "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) throw new Error(`AZHAR API ${res.status}: ${data.message ?? data.error ?? res.statusText}`);
  return data;
}

// ------------------------------------------------------------------ parameter extraction

const ADDRESS = /0x[0-9a-fA-F]{40}/;

/** Options from the planner win; otherwise pull the SKU, amount and address out of the message text. */
function params(message: Memory, options: Record<string, unknown> = {}) {
  const text = message.content.text ?? "";
  const upper = text.toUpperCase();
  const sku = (typeof options.sku === "string" ? options.sku.toUpperCase() : SKUS.find((s) => upper.includes(s))) as Sku | undefined;
  const amount = typeof options.amount === "string" || typeof options.amount === "number" ? String(options.amount) : text.match(/\b\d+(?:\.\d+)?\b/)?.[0];
  const recipient = typeof options.recipient === "string" ? options.recipient : text.match(ADDRESS)?.[0];
  return { sku, amount, recipient, text };
}

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined || value === "") throw new Error(`Missing ${what}.`);
  return value;
}

function action(spec: {
  name: string;
  similes: string[];
  description: string;
  example: string;
  run: (base: string, p: ReturnType<typeof params>) => Promise<{ text: string; data: unknown }>;
}): Action {
  return {
    name: spec.name,
    similes: spec.similes,
    description: spec.description,
    examples: [[{ name: "{{user1}}", content: { text: spec.example } }, { name: "{{agent}}", content: { text: "", data: { action: spec.name } } }]],
    validate: async () => true,
    handler: async (runtime, message, _state, options, callback) => {
      try {
        const out = await spec.run(apiUrl(runtime), params(message, options));
        await callback?.({ text: out.text, data: out.data });
        return { success: true, text: out.text, data: { result: out.data } };
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        await callback?.({ text: `AZHAR: ${error}` });
        return { success: false, error };
      }
    },
  };
}

const UNSIGNED = "Unsigned transaction(s) for your own wallet; sign and send `steps` in order. Nothing was sent.";

// ------------------------------------------------------------------ actions

export const azharActions: Action[] = [
  action({
    name: "AZHAR_LIST_CREDITS",
    similes: ["AZHAR_VAULTS", "GPU_CREDITS", "LIST_GPU_CREDITS"],
    description: "List AZHAR's four GPU compute credits (AION H100, KYRO H200, ORBI A100, LUMA L40S) with live supply, reserve and backing.",
    example: "What GPU credits does AZHAR have?",
    run: async (base) => {
      const data = (await call(base, "/api/v1/vaults")) as { vaults: { sku: string; gpu: string; supply: string; backingPerCredit: string }[] };
      const lines = data.vaults.map((v) => `${v.sku} (${v.gpu}): supply ${v.supply}, backing ${Number(v.backingPerCredit) / 1e6} USDG per credit`);
      return { text: lines.join("\n"), data };
    },
  }),
  action({
    name: "AZHAR_GET_QUOTE",
    similes: ["AZHAR_QUOTE", "QUOTE_GPU_CREDIT"],
    description: "Quote minting (USDG in) or redeeming (credits in) an AZHAR credit. Needs a SKU and an amount; say 'redeem' to quote a redemption.",
    example: "Quote minting AION with 100 USDG",
    run: async (base, p) => {
      const act = /\bredeem/i.test(p.text) ? "redeem" : /\b(swap|buy|sell)\b/i.test(p.text) ? "swap" : "mint";
      const q = new URLSearchParams({ action: act, sku: need(p.sku, "SKU (AION, KYRO, ORBI or LUMA)"), amount: need(p.amount, "amount") });
      if (act === "swap") q.set("direction", /\bsell\b/i.test(p.text) ? "sell" : "buy");
      const data = await call(base, `/api/v1/quote?${q}`);
      return { text: `AZHAR ${act} quote for ${p.amount} ${act === "mint" ? "USDG" : p.sku}:\n${JSON.stringify(data)}`, data };
    },
  }),
  action({
    name: "AZHAR_LIST_GPU_OFFERS",
    similes: ["AZHAR_GPU_OFFERS", "GPU_PRICES", "RENT_GPU_OPTIONS"],
    description: "List live GPU rental offers (Texel or LATENS) that an AZHAR credit can pay for. Needs a SKU; mention LATENS for that vendor.",
    example: "Show GPU offers for KYRO",
    run: async (base, p) => {
      const provider = /latens/i.test(p.text) ? "latens" : "texel";
      const data = (await call(base, `/api/v1/gpu/offers?${new URLSearchParams({ provider, sku: need(p.sku, "SKU") })}`)) as {
        offers: { name: string; pricePerHourUsd?: number; available: boolean }[];
      };
      const lines = data.offers.slice(0, 10).map((o) => `${o.name}: ${o.pricePerHourUsd !== undefined ? `$${o.pricePerHourUsd.toFixed(2)}/h` : "see data"}${o.available ? "" : " (closed)"}`);
      return { text: lines.length ? lines.join("\n") : `No ${provider} offers for ${p.sku} right now.`, data };
    },
  }),
  action({
    name: "AZHAR_PREPARE_MINT",
    similes: ["AZHAR_MINT", "MINT_GPU_CREDIT"],
    description: "Build unsigned USDG approval + mint transactions for an AZHAR credit. Needs SKU, USDG amount and recipient address. Does not send.",
    example: "Prepare a mint of AION with 50 USDG to 0x0000000000000000000000000000000000000001",
    run: async (base, p) => {
      const data = await call(base, "/api/v1/tx/mint", { sku: need(p.sku, "SKU"), usdgIn: need(p.amount, "USDG amount"), recipient: need(p.recipient, "recipient address") });
      return { text: UNSIGNED, data };
    },
  }),
  action({
    name: "AZHAR_PREPARE_REDEEM",
    similes: ["AZHAR_REDEEM", "REDEEM_GPU_CREDIT"],
    description: "Build an unsigned redemption of AZHAR credits for USDG, paid to the sending wallet. Needs SKU, credit amount and recipient address. Does not send.",
    example: "Prepare a redeem of 2 LUMA to 0x0000000000000000000000000000000000000001",
    run: async (base, p) => {
      const data = await call(base, "/api/v1/tx/redeem", { sku: need(p.sku, "SKU"), credits: need(p.amount, "credit amount"), recipient: need(p.recipient, "recipient address") });
      return { text: UNSIGNED, data };
    },
  }),
  action({
    name: "AZHAR_PREPARE_SWAP",
    similes: ["AZHAR_SWAP", "SWAP_GPU_CREDIT"],
    description: "Build an unsigned Uniswap v3 swap of USDG for an AZHAR credit ('buy') or back ('sell'). Needs SKU, amount and recipient. Does not send.",
    example: "Prepare a swap to buy ORBI with 20 USDG to 0x0000000000000000000000000000000000000001",
    run: async (base, p) => {
      const data = await call(base, "/api/v1/tx/swap", {
        sku: need(p.sku, "SKU"),
        direction: /\bsell\b/i.test(p.text) ? "sell" : "buy",
        amountIn: need(p.amount, "amount"),
        recipient: need(p.recipient, "recipient address"),
      });
      return { text: UNSIGNED, data };
    },
  }),
];

export const azharPlugin: Plugin = {
  name: "azhar",
  description: "AZHAR GPU compute credits on Robinhood Chain: live vaults, quotes, GPU offers and unsigned transaction builders. Never signs.",
  actions: azharActions,
};

export default azharPlugin;
