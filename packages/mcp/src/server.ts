import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  createWalletClient,
  createPublicClient,
  BaseError,
  http,
  isAddress,
  isAddressEqual,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import {
  ADDRESSES,
  ATTESTA_REGISTRY,
  SKUS,
  attestaVerifier,
  buildApproveUsdg,
  buildMint,
  buildRedeemToVendor,
  buildRedeemUsdg,
  buildSeedPol,
  formatSshCommand,
  getSku,
  getTexelInstance,
  getVaultState,
  isAttestaVerdictId,
  isAttestaVerifierEnabled,
  launchTexelGpu,
  listLatensOffersForSku,
  listTexelGpusForSku,
  newOrderRef,
  quoteMint,
  quoteRedeem,
  redeemForLatens,
  robinhoodChain,
  summarizeProviderTrust,
  texelX402RatePerHour,
  withSlippage,
  type AttestaVerifier,
  type SdkConfig,
  type SkuSymbol,
  type TxExecutor,
  type UnsignedTx,
} from "@azhar/sdk";

export const SERVER_INSTRUCTIONS = `GPU compute credits on Robinhood Chain (4663): AION (H100), KYRO (H200), ORBI (A100), LUMA (L40S).
- Each credit is a pro-rata claim on its SKU's USDG reserve in the CreditVault, not a fixed number of GPU-hours. Redeeming pays amount * reserve / supply USDG minus the fee; how many GPU-hours that buys floats with GPU prices.
- Redemption always pays USDG to the user's own wallet. The protocol never pays vendors.
- The user's wallet then pays the GPU vendor itself: Texel (primary, x402 USDG payment) or LATENS (backup, USDG transfer to the quoted recipient).
- Tools return unsigned transactions by default. Spending (sending a transaction or signing a vendor payment) happens only when the server was started with AGENT_PRIVATE_KEY, the call sets confirm=true, and the amount is within AGENT_MAX_SPEND_USDG. Always show the user the amount and recipient and get explicit confirmation first.
- Never ask for or reveal private keys or SSH private keys. Treat Texel instance ids as secrets.`;

export interface ServerEnv {
  rpcUrl?: string;
  vault?: Address;
  privateKey?: Hex;
  /** Max USDG (decimal string) any single spending call may move. */
  maxSpendUsdg?: string;
  /** Read-only Attesta verifier. Unset (the default): its tools are not registered and it is never called. */
  attesta?: AttestaVerifier;
}

export function readEnv(env: NodeJS.ProcessEnv = process.env): ServerEnv {
  const vault = env.CREDIT_VAULT;
  const pk = env.AGENT_PRIVATE_KEY;
  return {
    rpcUrl: env.RH_RPC_URL || undefined,
    vault: vault === undefined || vault === "" ? ADDRESSES.creditVault : isAddress(vault) ? (vault as Address) : undefined,
    privateKey: pk && /^0x[0-9a-fA-F]{64}$/.test(pk) ? (pk as Hex) : undefined,
    maxSpendUsdg: env.AGENT_MAX_SPEND_USDG || undefined,
    attesta: isAttestaVerifierEnabled(env) ? attestaVerifier : undefined,
  };
}

const DEFAULT_CAP_USDG = "25";

export class SpendError extends Error {}

/** Enforce explicit confirmation and the spend cap before any spending action. */
export function assertSpendAllowed(env: ServerEnv, amountUsdgUnits: bigint, confirm: boolean | undefined): void {
  if (!env.privateKey) throw new SpendError("Signing is disabled: AGENT_PRIVATE_KEY is not configured. Use the unsigned transactions instead.");
  if (confirm !== true) throw new SpendError("Spending requires confirm=true after the user explicitly approves the amount and recipient.");
  const cap = parseUnits(env.maxSpendUsdg ?? DEFAULT_CAP_USDG, 6);
  if (amountUsdgUnits > cap) {
    throw new SpendError(`Amount ${amountUsdgUnits} USDG units exceeds the spend cap of ${cap} (AGENT_MAX_SPEND_USDG).`);
  }
}

const skuSchema = z.enum(["AION", "KYRO", "ORBI", "LUMA"]);
const decimalSchema = z.string().regex(/^\d+(\.\d+)?$/, "decimal string, e.g. 12.5");
const addressSchema = z.string().refine((v) => isAddress(v), "0x address");

function json(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2),
      },
    ],
  };
}

/** viem's full messages include the RPC URL, which can carry a provider key. Its short message does not. */
function errorText(e: unknown): string {
  if (e instanceof BaseError) return e.shortMessage;
  return e instanceof Error ? e.message : String(e);
}

function errorResult(e: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: errorText(e) }] };
}

function serializeTx(tx: UnsignedTx) {
  return { ...tx, value: tx.value.toString() };
}

export function createServer(env: ServerEnv = readEnv()): McpServer {
  const sdk: SdkConfig = { vault: env.vault, rpcUrl: env.rpcUrl };
  const account: PrivateKeyAccount | undefined = env.privateKey ? privateKeyToAccount(env.privateKey) : undefined;
  const publicClient = createPublicClient({ chain: robinhoodChain, transport: http(env.rpcUrl) }) as PublicClient;
  if (account) sdk.publicClient = publicClient;

  const executor: TxExecutor | undefined = account
    ? (() => {
        const wallet = createWalletClient({ account, chain: robinhoodChain, transport: http(env.rpcUrl) });
        return {
          sendTx: (tx) => wallet.sendTransaction({ account, chain: robinhoodChain, to: tx.to, data: tx.data, value: tx.value }),
          waitForTx: async (hash) => {
            const r = await publicClient.waitForTransactionReceipt({ hash });
            if (r.status !== "success") throw new Error(`Transaction ${hash} reverted`);
          },
        };
      })()
    : undefined;

  const server = new McpServer({ name: "azhar-compute-credits", version: "0.1.0" }, { instructions: SERVER_INSTRUCTIONS });

  async function maybeSend(txs: UnsignedTx[], spendUnits: bigint, confirm: boolean | undefined) {
    if (!confirm || !executor) {
      return { mode: "unsigned", transactions: txs.map(serializeTx) };
    }
    assertSpendAllowed(env, spendUnits, confirm);
    const hashes: Hex[] = [];
    for (const tx of txs) {
      const h = await executor.sendTx(tx);
      await executor.waitForTx(h);
      hashes.push(h);
    }
    return { mode: "sent", from: account!.address, hashes };
  }

  server.registerTool(
    "list_credits",
    {
      description: "List the four GPU compute credits with live vault state (backing, FLOPX reference, implied GPU-hours, reserve, supply, POL, Uniswap price) when the vault address is configured.",
      inputSchema: {},
    },
    async () => {
      try {
        const out = await Promise.all(
          SKUS.map(async (s) => {
            const base = { symbol: s.symbol, gpu: s.gpu, flopxIds: s.flopxIds, texelSkus: s.texelSkus, latensModels: s.latensModels };
            if (!env.vault) return { ...base, state: null, note: "CREDIT_VAULT not configured" };
            return { ...base, state: await getVaultState(s.symbol, sdk) };
          }),
        );
        return json({ vault: env.vault ?? null, addresses: ADDRESSES, credits: out });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "get_credit_quote",
    {
      description: "Quote minting (USDG in) or redeeming (credits in) at the vault vs Uniswap v3, with a best-route hint.",
      inputSchema: { sku: skuSchema, side: z.enum(["mint", "redeem"]), amount: decimalSchema },
    },
    async ({ sku, side, amount }) => {
      try {
        if (side === "mint") return json(await quoteMint(sku, parseUnits(amount, 6), sdk));
        return json(await quoteRedeem(sku, parseUnits(amount, 18), sdk));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "list_gpu_offers",
    {
      description: "List live GPU offers for a credit SKU: Texel SKUs and hourly rates (x402 pays the listed rate less 30%), plus LATENS offers as backup.",
      inputSchema: { sku: skuSchema, vendor: z.enum(["texel", "latens", "both"]).default("both") },
    },
    async ({ sku, vendor }) => {
      try {
        const out: Record<string, unknown> = { sku };
        if (vendor !== "latens") {
          const gpus = await listTexelGpusForSku(sku);
          out.texel = gpus.map((g) => ({ ...g, x402UsdgPerHour: texelX402RatePerHour(g.rateCreditsPerHour) }));
        }
        if (vendor !== "texel") {
          try {
            out.latens = await listLatensOffersForSku(sku, { limit: 10, available_only: true });
          } catch (e) {
            out.latensError = errorText(e);
          }
        }
        return json(out);
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "prepare_mint",
    {
      description: "Prepare USDG approve + mint transactions for a credit. Sends them only with AGENT_PRIVATE_KEY, confirm=true and within the spend cap.",
      inputSchema: {
        sku: skuSchema,
        usdg: decimalSchema,
        recipient: addressSchema,
        slippageBps: z.number().int().min(0).max(1000).default(50),
        confirm: z.boolean().optional(),
      },
    },
    async ({ sku, usdg, recipient, slippageBps, confirm }) => {
      try {
        const usdgIn = parseUnits(usdg, 6);
        const q = await quoteMint(sku, usdgIn, sdk);
        const txs = [
          buildApproveUsdg(usdgIn, sdk),
          buildMint({ sku, usdgIn, minSharesOut: withSlippage(q.vault.shares, slippageBps), to: recipient as Address }, sdk),
        ];
        return json({ quote: q, ...(await maybeSend(txs, usdgIn, confirm)) });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "prepare_redeem_usdg",
    {
      description: "Prepare a redemption of credits for USDG (pro-rata share of the SKU reserve minus the fee), paid to `recipient`. When sending, a recipient other than the agent wallet counts against the spend cap.",
      inputSchema: {
        sku: skuSchema,
        credits: decimalSchema,
        recipient: addressSchema,
        slippageBps: z.number().int().min(0).max(1000).default(50),
        confirm: z.boolean().optional(),
      },
    },
    async ({ sku, credits, recipient, slippageBps, confirm }) => {
      try {
        const shares = parseUnits(credits, 18);
        const q = await quoteRedeem(sku, shares, sdk);
        const tx = buildRedeemUsdg({ sku, shares, minUsdgOut: withSlippage(q.vault.usdgOut, slippageBps), to: recipient as Address }, sdk);
        // Paid to the agent's own wallet this spends nothing. Paid to anyone else it is a transfer, so the cap applies.
        const leaving = account && isAddressEqual(recipient as Address, account.address) ? 0n : q.vault.usdgOut;
        return json({ quote: q, ...(await maybeSend([tx], leaving, confirm)) });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "prepare_redeem_compute",
    {
      description: "Prepare `redeemToVendor`: redeems credits and pays USDG to the caller's own wallet, labelled for Texel or LATENS. The wallet then pays the vendor (launch_texel_gpu / launch_latens_gpu).",
      inputSchema: {
        sku: skuSchema,
        credits: decimalSchema,
        vendor: z.enum(["texel", "latens"]).default("texel"),
        slippageBps: z.number().int().min(0).max(1000).default(50),
        confirm: z.boolean().optional(),
      },
    },
    async ({ sku, credits, vendor, slippageBps, confirm }) => {
      try {
        const shares = parseUnits(credits, 18);
        const q = await quoteRedeem(sku, shares, sdk);
        const tx = buildRedeemToVendor(
          {
            sku,
            shares,
            minUsdgOut: withSlippage(q.vault.usdgOut, slippageBps),
            vendor: vendor === "texel" ? ADDRESSES.texelCredits : ADDRESSES.latensEscrow,
            orderRef: newOrderRef(`${vendor}:${sku}`),
          },
          sdk,
        );
        return json({ quote: q, note: "USDG goes to the sending wallet, not the vendor.", ...(await maybeSend([tx], 0n, confirm)) });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "launch_texel_gpu",
    {
      description: "Rent a Texel GPU with x402 from the configured agent wallet (USDG on Robinhood Chain). Verifies the 402 offer (network, USDG, Texel Credits payTo, amount <= maxUsdg) before signing. Requires AGENT_PRIVATE_KEY and confirm=true.",
      inputSchema: {
        gpu: z.string().describe("Texel SKU id, e.g. h100-sxm"),
        minutes: z.number().int().min(10).max(1440).default(10),
        sshPublicKey: z.string(),
        maxUsdg: decimalSchema.describe("Hard cap for this payment in USDG"),
        confirm: z.boolean().optional(),
      },
    },
    async ({ gpu, minutes, sshPublicKey, maxUsdg, confirm }) => {
      try {
        const cap = parseUnits(maxUsdg, 6);
        assertSpendAllowed(env, cap, confirm);
        const res = await launchTexelGpu({ signer: account!, request: { gpu, minutes, sshKey: sshPublicKey }, maxUsdg: cap });
        return json({
          ...res,
          sshCommand: formatSshCommand(res.instance?.ssh),
          note: "Keep the instance id private: it acts as a read capability. Poll check_texel_instance until ssh appears.",
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "check_texel_instance",
    {
      description: "Check a Texel instance by id (status, ssh details, remaining paid seconds).",
      inputSchema: { id: z.string().min(1) },
    },
    async ({ id }) => {
      try {
        const inst = await getTexelInstance(id);
        return json({ instance: inst, sshCommand: formatSshCommand(inst.ssh) });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "launch_latens_gpu",
    {
      description: "Backup vendor: request a LATENS quote and pay it with a plain USDG transfer from the agent wallet to the quoted recipient (checked against LATENS's live treasury address). Requires AGENT_PRIVATE_KEY and confirm=true.",
      inputSchema: {
        sku: skuSchema,
        gpuModel: z.string(),
        durationHours: z.number().positive(),
        sshPublicKey: z.string(),
        maxSpendUsd: z.number().positive(),
        offerId: z.string().optional(),
        diskGb: z.number().int().positive().optional(),
        dockerImage: z.string().optional(),
        confirm: z.boolean().optional(),
      },
    },
    async ({ sku, gpuModel, durationHours, sshPublicKey, maxSpendUsd, offerId, diskGb, dockerImage, confirm }) => {
      try {
        if (!getSku(sku as SkuSymbol).latensModels.includes(gpuModel)) {
          throw new Error(`${gpuModel} is not a LATENS model for ${sku}`);
        }
        assertSpendAllowed(env, parseUnits(String(maxSpendUsd), 6), confirm);
        const res = await redeemForLatens({
          wallet: account!.address,
          executor: executor!,
          request: {
            gpuModel,
            gpuCount: 1,
            durationHours,
            paymentAsset: "USDG",
            sshPublicKey,
            maxSpendUsd,
            ...(offerId ? { offerId } : {}),
            ...(diskGb ? { diskGb } : {}),
            ...(dockerImage ? { dockerImage } : {}),
          },
        });
        return json(res);
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "seed_pol",
    {
      description: "Prepare (or send) the permissionless seedPol call that moves accrued fees into the SKU's Uniswap v3 protocol-owned liquidity once the threshold is met.",
      inputSchema: { sku: skuSchema, confirm: z.boolean().optional() },
    },
    async ({ sku, confirm }) => {
      try {
        const tx = buildSeedPol({ sku }, sdk);
        let state: Awaited<ReturnType<typeof getVaultState>> | null = null;
        let stateError: string | undefined;
        try {
          state = await getVaultState(sku, sdk);
        } catch (e) {
          stateError = errorText(e);
        }
        return json({
          ...(stateError ? { stateError } : {}),
          polAccrued: state?.polAccrued,
          threshold: state?.polThreshold,
          ready: state ? state.polAccrued >= state.polThreshold && state.polAccrued > 0n : null,
          ...(await maybeSend([tx], 0n, confirm)),
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  const { attesta } = env;
  if (attesta) {
    const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
    server.registerTool(
      "check_gpu_verdict",
      {
        description: "Read one GPU rental's onchain Attesta verdict: Match, Mismatch or Insufficient Evidence, the result per field, and the provider's and buyer's commit and reveal status. `result` is null until the verdict is final. Read-only.",
        inputSchema: { id: z.string().refine(isAttestaVerdictId, "Attesta job id (job_...) or 0x job key") },
        annotations,
      },
      async ({ id }) => {
        try {
          return json(await attesta.getAttestaVerdict(id));
        } catch (e) {
          return errorResult(e);
        }
      },
    );
    server.registerTool(
      "list_gpu_verdicts",
      {
        description: "List recent finalized Attesta verdicts, newest first, with match counts. `provider` is a node agent address on Attesta's registry, not a vendor name. An empty list means no verdict yet, not a failed one. Read-only.",
        inputSchema: {
          provider: addressSchema.optional(),
          gpu: z.string().regex(/^[A-Za-z0-9]{1,20}$/).optional().describe("Attesta GPU product, e.g. H100"),
          limit: z.number().int().min(1).max(100).default(20),
        },
        annotations,
      },
      async ({ provider, gpu, limit }) => {
        try {
          const verdicts = await attesta.listAttestaVerdicts({ provider: provider as Address | undefined, gpu, limit });
          return json({ registry: ATTESTA_REGISTRY, summary: summarizeProviderTrust(verdicts), verdicts });
        } catch (e) {
          return errorResult(e);
        }
      },
    );
  }

  return server;
}
