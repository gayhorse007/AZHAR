"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, useReadContract } from "wagmi";
import { parseUnits } from "viem";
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
import { SkuSelect, Stat } from "@/components/Shell";
import { VAULT } from "@/lib/config";
import { useSdkConfig, useSendUnsigned } from "@/lib/hooks";
import { credits, usd } from "@/lib/format";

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
  const [slippageBps, setSlippageBps] = useState(50);
  const [status, setStatus] = useState<string>("");
  const { address } = useAccount();
  const cfg = useSdkConfig();
  const send = useSendUnsigned();
  const idx = getSku(sku).index;

  const raw = safeParse(amount, mode === "mint" ? 6 : 18);
  const quote = useQuery({
    queryKey: ["quote", mode, sku, raw.toString()],
    enabled: !!cfg && raw > 0n,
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
    if (!address || !cfg || !q || raw === 0n) return;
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

  return (
    <div className="grid gap-6 md:grid-cols-[1fr_320px]">
      <div className="card space-y-5">
        <div className="flex gap-2">
          {(["mint", "redeem"] as const).map((m) => (
            <button key={m} className={mode === m ? "btn" : "btn-secondary"} onClick={() => setMode(m)}>
              {m === "mint" ? "Mint with USDG" : "Redeem for USDG"}
            </button>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="label">Credit</span>
            <SkuSelect value={sku} onChange={(v) => setSku(v as SkuSymbol)} />
          </label>
          <label className="space-y-1">
            <span className="label">{mode === "mint" ? "USDG in" : `${sku} in`}</span>
            <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label className="space-y-1">
            <span className="label">Slippage (bps)</span>
            <input className="input" type="number" min={0} max={1000} value={slippageBps} onChange={(e) => setSlippageBps(Number(e.target.value))} />
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-md border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="label mb-2">Vault {q?.best === "vault" && "· best"}</div>
            <div className="num text-lg">{fmtOut(vaultOut)}</div>
            <div className="num text-xs text-neutral-500">
              Fee {q ? `$${usd(q.vault.fee, 4)}` : "—"} · min {vaultOut !== undefined ? fmtOut(withSlippage(vaultOut, slippageBps)) : "—"}
            </div>
            <button className="btn mt-3 w-full" disabled={!address || !q || !vaultOut} onClick={() => run("vault")}>
              {mode === "mint" ? "Mint at vault" : "Redeem at vault"}
            </button>
          </div>
          <div className="rounded-md border border-neutral-200 p-4 dark:border-neutral-800">
            <div className="label mb-2">Uniswap v3 {q?.best === "uniswap" && "· best"}</div>
            <div className="num text-lg">{q?.uniswap ? fmtOut(uniOut) : "No pool or liquidity"}</div>
            <div className="num text-xs text-neutral-500">{q?.uniswap ? `Pool fee ${(q.uniswap.fee / 10_000).toFixed(2)}%` : "—"}</div>
            <button className="btn-secondary mt-3 w-full" disabled={!address || q?.best !== "uniswap"} onClick={() => run("uniswap")}>
              Swap via SwapRouter02
            </button>
          </div>
        </div>
        {status && <div className="text-sm">{status}</div>}
        {quote.error && <div className="text-sm text-red-600">{String(quote.error.message).split("\n")[0]}</div>}
      </div>

      <div className="card space-y-4">
        <Stat label="Your USDG" value={usdgBal.data !== undefined ? `$${usd(usdgBal.data)}` : "—"} />
        <Stat label={`Your ${sku}`} value={credits(creditBal.data)} />
        <p className="text-xs text-neutral-500">
          Vault mints and redemptions price credits at the SKU&apos;s reserve ratio. Uniswap prices are set by traders;
          the route hint compares both for your amount. Redemptions are never paused.
        </p>
      </div>
    </div>
  );
}
