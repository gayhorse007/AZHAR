"use client";

import { useState } from "react";
import { useAccount } from "wagmi";
import { SKUS, buildCollectPolFees, buildSeedPol, type SkuSymbol } from "@azhar/sdk";
import { Stat } from "@/components/Shell";
import { useSdkConfig, useSendUnsigned, useVaultStates } from "@/lib/hooks";
import { credits, short, usd } from "@/lib/format";

export default function Liquidity() {
  const { data, refetch } = useVaultStates();
  const { address } = useAccount();
  const cfg = useSdkConfig();
  const send = useSendUnsigned();
  const [status, setStatus] = useState("");

  async function act(sku: SkuSymbol, kind: "seed" | "collect") {
    if (!cfg) return;
    try {
      setStatus(`${kind === "seed" ? "Seeding POL" : "Collecting fees"} for ${sku}…`);
      await send(kind === "seed" ? buildSeedPol({ sku }, cfg) : buildCollectPolFees({ sku }, cfg));
      setStatus("Done.");
      void refetch();
    } catch (e) {
      setStatus(`Failed: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Protocol-owned liquidity</h1>
        <p className="text-sm text-neutral-500">
          Mint and redeem fees accrue per SKU. Once the threshold is met anyone can seed them into the credit/USDG
          Uniswap v3 pool. The position NFT stays in the vault forever.
        </p>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        {SKUS.map((s, i) => {
          const st = data?.[i];
          const ready = !!st && st.polAccrued > 0n && st.polAccrued >= st.polThreshold;
          const pct = st && st.polThreshold > 0n ? Number((st.polAccrued * 100n) / st.polThreshold) : 0;
          return (
            <div key={s.symbol} className="card space-y-4">
              <div className="text-lg font-semibold">{s.symbol} / USDG</div>
              <div className="h-2 w-full rounded bg-neutral-200 dark:bg-neutral-800">
                <div className="h-2 rounded bg-neutral-900 dark:bg-neutral-100" style={{ width: `${Math.min(100, pct)}%` }} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Stat label="Accrued / threshold" value={st ? `$${usd(st.polAccrued)} / $${usd(st.polThreshold)}` : "—"} />
                <Stat label="Deployed" value={st ? `$${usd(st.polDeployed)}` : "—"} />
                <Stat label="Pool" value={st && st.pool !== "0x0000000000000000000000000000000000000000" ? short(st.pool) : "Not created"} sub={st ? `fee ${(st.poolFee / 10_000).toFixed(2)}%` : undefined} />
                <Stat label="Position NFT" value={st && st.polTokenId > 0n ? `#${st.polTokenId}` : "—"} sub={st ? `ticks ${st.tickLower} … ${st.tickUpper}` : undefined} />
                <Stat label="Pool depth" value={st?.uniswap ? `$${usd(st.uniswap.usdgDepth)}` : "—"} sub={st?.uniswap ? `${credits(st.uniswap.creditDepth, 2)} ${s.symbol}` : undefined} />
              </div>
              <div className="flex gap-2">
                <button className="btn" disabled={!address || !ready || st?.paused} onClick={() => act(s.symbol, "seed")}>
                  Seed POL
                </button>
                <button className="btn-secondary" disabled={!address || !st || st.polTokenId === 0n} onClick={() => act(s.symbol, "collect")}>
                  Collect fees
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {status && <div className="text-sm">{status}</div>}
    </div>
  );
}
