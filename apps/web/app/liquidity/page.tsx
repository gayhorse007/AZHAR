"use client";

import { useState } from "react";
import { useAccount } from "wagmi";
import { SKUS, buildCollectPolFees, buildSeedPol, type SkuSymbol } from "@azhar/sdk";
import { PageHeader, Stat, StatusLine } from "@/components/Shell";
import { SkuIcon } from "@/components/SkuIcon";
import { useSdkConfig, useSendUnsigned, useVaultStates } from "@/lib/hooks";
import { credits, short, usd } from "@/lib/format";

const EXPLORER = "https://robinhoodchain.blockscout.com/address/";
const ZERO = "0x0000000000000000000000000000000000000000";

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
    <div>
      <PageHeader title="Protocol-owned liquidity">
        Mint and redeem fees accrue per SKU. Once the threshold is met anyone can seed them into the credit/USDG Uniswap
        v3 pool. The position NFT stays in the vault forever.
      </PageHeader>

      {status && (
        <div className="mb-6">
          <StatusLine status={status} />
        </div>
      )}

      <div className="relative isolate">
        <div className="glow" />
        <div className="grid gap-6 md:grid-cols-2">
          {SKUS.map((s, i) => {
            const st = data?.[i];
            const ready = !!st && st.polAccrued > 0n && st.polAccrued >= st.polThreshold;
            const pct = st && st.polThreshold > 0n ? Number((st.polAccrued * 10_000n) / st.polThreshold) / 100 : 0;
            const hasPool = !!st && st.pool !== ZERO;
            return (
              <div key={s.symbol} className="glass glass-hover flex flex-col gap-6">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="grid size-10 place-items-center rounded-xl bg-white/80 ring-1 ring-ink/[0.08]">
                      <SkuIcon symbol={s.symbol} />
                    </div>
                    <div className="text-xl font-bold tracking-tight">{s.symbol} / USDG</div>
                    {st && <span className="pill-neutral num">{(st.poolFee / 10_000).toFixed(2)}%</span>}
                  </div>
                  {ready && (
                    <span className="pill-arctic">
                      <span className="dot" />
                      Ready to seed
                    </span>
                  )}
                </div>

                <div>
                  <div className="flex items-baseline justify-between">
                    <span className="label">Progress to threshold</span>
                    <span className="num text-sm font-semibold">{Math.min(100, pct)}%</span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-ink/[0.07]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-arctic to-cobalt transition-[width] duration-700"
                      style={{ width: `${Math.min(100, pct)}%` }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-ink/[0.08] pt-5">
                  <Stat label="Accrued / threshold" value={st ? `$${usd(st.polAccrued)} / $${usd(st.polThreshold)}` : "—"} />
                  <Stat label="Deployed" value={st ? `$${usd(st.polDeployed)}` : "—"} />
                  <Stat
                    label="Pool"
                    value={
                      hasPool ? (
                        <a className="font-mono text-[13px] text-ocean hover:text-cobalt" href={EXPLORER + st.pool} target="_blank" rel="noreferrer">
                          {short(st.pool)} ↗
                        </a>
                      ) : (
                        "Not created"
                      )
                    }
                  />
                  <Stat
                    label="Position NFT"
                    value={st && st.polTokenId > 0n ? `#${st.polTokenId}` : "—"}
                  />
                  <Stat
                    label="Pool depth"
                    value={st?.uniswap ? `$${usd(st.uniswap.usdgDepth)}` : "—"}
                    sub={st?.uniswap ? `${credits(st.uniswap.creditDepth, 2)} ${s.symbol}` : undefined}
                  />
                  {st && (
                    <div className="col-span-2 min-w-0">
                      <div className="label">Tick range</div>
                      <div className="num mt-1 font-mono text-xs break-words text-ink">
                        {st.tickLower} … {st.tickUpper}
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-auto flex flex-wrap gap-2">
                  <button className="btn" disabled={!address || !ready || st?.paused} onClick={() => act(s.symbol, "seed")}>
                    Seed POL
                  </button>
                  <button
                    className="btn-outline"
                    disabled={!address || !st || st.polTokenId === 0n}
                    onClick={() => act(s.symbol, "collect")}
                  >
                    Collect fees
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
