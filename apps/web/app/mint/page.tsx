"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, useReadContract } from "wagmi";
import { formatUnits, parseUnits } from "viem";
import {
  ADDRESSES,
  buildApproveCredit,
  buildApproveUsdg,
  buildMint,
  buildRedeemUsdg,
  buildSwap,
  creditVaultAbi,
  erc20Abi,
  getSku,
  quoteMint,
  quoteRedeem,
  withSlippage,
  type MintQuote,
  type RedeemQuote,
  type SkuSymbol,
} from "@azhar/sdk";
import { PageHeader, SkuSelect, StatusLine } from "@/components/Shell";
import { VAULT } from "@/lib/config";
import { useSdkConfig, useSendUnsigned, useVaultStates } from "@/lib/hooks";
import { credits, usd } from "@/lib/format";

const MAX_SLIPPAGE_BPS = 1000;

function safeParse(v: string, decimals: number): bigint {
  try {
    return /^\d*\.?\d*$/.test(v) && v !== "" && v !== "." ? parseUnits(v, decimals) : 0n;
  } catch {
    return 0n;
  }
}

export default function MintRedeem() {
  const [sku, setSku] = useState<SkuSymbol>("AION");
  const [mode, setMode] = useState<"mint" | "redeem">("mint");
  const [amount, setAmount] = useState("100");
  const [slippageText, setSlippageText] = useState("50");
  // True while the custom box is in use, so typing a preset value there does not clear it.
  const [customSlippage, setCustomSlippage] = useState(false);
  const [status, setStatus] = useState<string>("");
  const { address } = useAccount();
  const cfg = useSdkConfig();
  const send = useSendUnsigned();
  const idx = getSku(sku).index;
  const skuState = useVaultStates().data?.[idx];
  // With nothing minted, previewRedeem divides by the virtual shares only and returns meaningless amounts.
  const noSupply = mode === "redeem" && !!skuState && (skuState.supply === 0n || skuState.reserve === 0n);
  const raw = safeParse(amount, mode === "mint" ? 6 : 18);
  // The contract preview extrapolates past the reserve, but such a redemption always reverts.
  const exceedsSupply = mode === "redeem" && !!skuState && !noSupply && raw > skuState.supply;
  const redeemBlocked = noSupply || exceedsSupply;
  const slippageOk = /^\d+$/.test(slippageText) && Number(slippageText) <= MAX_SLIPPAGE_BPS;
  const slippageBps = slippageOk ? Number(slippageText) : null;
  const minOut = (v?: bigint) => (v === undefined || slippageBps === null ? "—" : fmtOut(withSlippage(v, slippageBps)));

  const quote = useQuery({
    queryKey: ["quote", mode, sku, raw.toString()],
    enabled: !!cfg && raw > 0n && !redeemBlocked,
    queryFn: (): Promise<MintQuote | RedeemQuote> =>
      mode === "mint" ? quoteMint(sku, raw, cfg!) : quoteRedeem(sku, raw, cfg!),
  });
  const credit = useReadContract({
    address: VAULT,
    abi: creditVaultAbi,
    functionName: "credit",
    args: [idx],
    query: { enabled: !!VAULT },
  });
  const usdgBal = useReadContract({ address: ADDRESSES.usdg, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, query: { enabled: !!address } });
  const creditBal = useReadContract({ address: credit.data, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, query: { enabled: !!address && !!credit.data } });

  const q = quote.data;
  const vaultOut = q ? ("shares" in q.vault ? q.vault.shares : q.vault.usdgOut) : undefined;
  const uniOut = q?.uniswap ? ("shares" in q.uniswap ? q.uniswap.shares : q.uniswap.usdgOut) : undefined;
  const outDecimals = mode === "mint" ? 18 : 6;
  const fmtOut = (v?: bigint) => (v === undefined ? "—" : outDecimals === 18 ? `${credits(v)} ${sku}` : `$${usd(v, 4)}`);

  async function run(route: "vault" | "uniswap") {
    if (!address || !cfg || !q || raw === 0n || slippageBps === null) return;
    try {
      if (route === "vault") {
        if (mode === "mint") {
          setStatus("Approving USDG…");
          await send(buildApproveUsdg(raw, cfg));
          setStatus("Minting…");
          await send(buildMint({ sku, usdgIn: raw, minSharesOut: withSlippage(vaultOut!, slippageBps), to: address }, cfg));
        } else {
          setStatus("Redeeming…");
          await send(buildRedeemUsdg({ sku, shares: raw, minUsdgOut: withSlippage(vaultOut!, slippageBps), to: address }, cfg));
        }
      } else {
        const c = credit.data!;
        const [tokenIn, tokenOut] = mode === "mint" ? [ADDRESSES.usdg, c] : [c, ADDRESSES.usdg];
        setStatus("Approving router…");
        await send(
          mode === "mint"
            ? buildApproveUsdg(raw, { spender: ADDRESSES.swapRouter02 })
            : buildApproveCredit({ credit: c, spender: ADDRESSES.swapRouter02, amount: raw }),
        );
        setStatus("Swapping on Uniswap v3…");
        await send(
          buildSwap({
            tokenIn,
            tokenOut,
            fee: q.uniswap!.fee,
            amountIn: raw,
            amountOutMinimum: withSlippage(uniOut!, slippageBps),
            recipient: address,
          }),
        );
      }
      setStatus("Done.");
      void quote.refetch();
      void usdgBal.refetch();
      void creditBal.refetch();
    } catch (e) {
      setStatus(`Failed: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }

  const balance = mode === "mint" ? usdgBal.data : creditBal.data;
  const inDecimals = mode === "mint" ? 6 : 18;
  const presets = ["25", "50", "100"];

  return (
    <div>
      <PageHeader title="Trade compute credits">
        Mint or redeem at the vault&apos;s reserve ratio, or swap on Uniswap v3. The route hint compares both for your
        amount.
      </PageHeader>

      <div className="relative isolate grid items-start gap-6 lg:grid-cols-[1fr_340px]">
        <div className="glow" />
        <div className="glass space-y-6">
          <div className="seg" role="group" aria-label="Trade direction">
            {(["mint", "redeem"] as const).map((m) => (
              <button key={m} className="seg-btn" aria-pressed={mode === m} onClick={() => setMode(m)}>
                {m === "mint" ? "Mint with USDG" : "Redeem for USDG"}
              </button>
            ))}
          </div>

          <div className="grid gap-5 sm:grid-cols-[200px_1fr]">
            <label className="space-y-1.5">
              <span className="label">Credit</span>
              <SkuSelect value={sku} onChange={(v) => setSku(v as SkuSymbol)} />
            </label>
            <label className="space-y-1.5">
              <span className="flex items-center justify-between">
                <span className="label">{mode === "mint" ? "USDG in" : `${sku} in`}</span>
                <span className="num text-xs text-mute">
                  Balance {balance === undefined ? "—" : mode === "mint" ? `$${usd(balance)}` : credits(balance)}
                </span>
              </span>
              <span className="relative block">
                <input
                  className="input num py-3 pr-16 text-2xl font-semibold"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-ghost absolute top-1/2 right-2.5 -translate-y-1/2 disabled:opacity-40"
                  disabled={balance === undefined}
                  onClick={() => balance !== undefined && setAmount(formatUnits(balance, inDecimals))}
                >
                  Max
                </button>
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="label mr-1">Slippage</span>
            {presets.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={slippageText === p}
                className={`num rounded-full px-3 py-1 text-xs font-semibold transition ${
                  slippageText === p ? "bg-ink text-white" : "bg-ink/[0.06] text-mute hover:text-ink"
                }`}
                onClick={() => {
                  setCustomSlippage(false);
                  setSlippageText(p);
                }}
              >
                {p} bps
              </button>
            ))}
            <label className="flex items-center gap-1.5">
              <input
                className="input num w-20 rounded-full py-1 text-xs"
                type="number"
                min={0}
                max={MAX_SLIPPAGE_BPS}
                step={1}
                aria-invalid={!slippageOk}
                aria-label="Custom slippage in bps"
                placeholder="Custom"
                value={presets.includes(slippageText) && !customSlippage ? "" : slippageText}
                onChange={(e) => {
                  setCustomSlippage(e.target.value !== "");
                  setSlippageText(e.target.value === "" && !e.target.validity.badInput ? "50" : e.target.value);
                }}
              />
              <span className="text-xs text-mute">bps</span>
            </label>
            {!slippageOk && (
              <span className="text-xs font-medium text-red-700" role="alert">
                Enter a whole number from 0 to {MAX_SLIPPAGE_BPS}
              </span>
            )}
          </div>

          {redeemBlocked && (
            <div className="flex items-center gap-2.5 rounded-xl border border-ink/10 bg-white/70 px-4 py-2.5 text-sm text-mute">
              <span className="size-1.5 shrink-0 rounded-full bg-mute" />
              {noSupply
                ? `No ${sku} in circulation right now. Mint first.`
                : `Only ${credits(skuState?.supply)} ${sku} are in circulation. Enter a smaller amount.`}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <RouteCard
              title="Vault"
              best={q?.best === "vault"}
              out={redeemBlocked ? "—" : fmtOut(vaultOut)}
              muted={redeemBlocked}
              detail={
                redeemBlocked
                  ? undefined
                  : `Fee ${q ? `$${usd(q.vault.fee, 4)}` : "—"} · min ${minOut(vaultOut)}`
              }
            >
              <button className="btn w-full" disabled={!address || redeemBlocked || !q || !vaultOut || !slippageOk} onClick={() => run("vault")}>
                {mode === "mint" ? "Mint at vault" : "Redeem at vault"}
              </button>
            </RouteCard>
            <RouteCard
              title="Uniswap v3"
              best={q?.best === "uniswap"}
              out={q?.uniswap ? fmtOut(uniOut) : "Pool not created yet"}
              muted={!q?.uniswap}
              detail={
                q?.uniswap
                  ? `Pool fee ${(q.uniswap.fee / 10_000).toFixed(2)}% · min ${minOut(uniOut)}`
                  : undefined
              }
            >
              <button
                className={`${q?.best === "uniswap" ? "btn" : "btn-outline"} w-full`}
                disabled={!address || q?.best !== "uniswap" || !slippageOk}
                onClick={() => run("uniswap")}
              >
                Swap via SwapRouter02
              </button>
            </RouteCard>
          </div>

          <div className="flex flex-col items-start gap-2">
            <StatusLine status={status} />
            {quote.error && <StatusLine status={`Failed: ${String(quote.error.message).split("\n")[0]}`} />}
          </div>
        </div>

        <aside className="glass space-y-6">
          <div>
            <div className="label">Your USDG</div>
            <div className="num display mt-1 text-3xl font-bold">{usdgBal.data !== undefined ? `$${usd(usdgBal.data)}` : "—"}</div>
          </div>
          <div className="border-t border-ink/[0.08] pt-5">
            <div className="label">Your {sku}</div>
            <div className="num display mt-1 text-3xl font-bold">{credits(creditBal.data)}</div>
          </div>
          <p className="border-t border-ink/[0.08] pt-5 text-xs leading-relaxed text-mute">
            Vault mints and redemptions price credits at the SKU&apos;s reserve ratio. Uniswap prices are set by
            traders; the route hint compares both for your amount. Redemptions are never paused.
          </p>
        </aside>
      </div>
    </div>
  );
}

function RouteCard({
  title,
  best,
  out,
  detail,
  muted,
  children,
}: {
  title: string;
  best: boolean;
  out: string;
  detail?: string;
  muted?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`glass-sub flex flex-col gap-3 transition ${
        best ? "border-arctic/70 shadow-[0_0_0_1px_rgba(13,184,211,0.5),0_12px_32px_rgba(13,184,211,0.12)]" : ""
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">{title}</span>
        {best && (
          <span className="pill-arctic">
            <span className="dot" />
            Best route
          </span>
        )}
      </div>
      <div className={`num display truncate font-bold ${muted ? "text-base text-mute" : "text-2xl"}`}>{out}</div>
      {detail && <div className="num text-xs text-mute">{detail}</div>}
      <div className="mt-auto pt-1">{children}</div>
    </div>
  );
}
