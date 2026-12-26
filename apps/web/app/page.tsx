"use client";

import Link from "next/link";
import { SKUS, type VaultState } from "@azhar/sdk";
import { RecentActivity } from "@/components/Activity";
import { Stat } from "@/components/Shell";
import { SkuIcon } from "@/components/SkuIcon";
import { useVaultStates } from "@/lib/hooks";
import { age, credits, hours18, usd, utc } from "@/lib/format";

/** CreditVault.DEAD_SHARES: locked forever by a SKU's first mint, so its supply never returns to zero. */
const DEAD_SHARES = 1_000n;

function Kpi({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="label">{label}</div>
      <div className="num display mt-1 truncate text-[28px] font-bold leading-tight text-ink">{value}</div>
      {sub && (
        <div className={`num mt-1 flex items-center gap-1.5 text-xs ${warn ? "text-amber-700" : "text-mute"}`}>
          <span className={`size-1.5 rounded-full ${warn ? "bg-amber-500" : "bg-arctic"}`} />
          {sub}
        </div>
      )}
    </div>
  );
}

function CreditCard({ symbol, gpu, state }: { symbol: string; gpu: string; state?: VaultState }) {
  const tvl = state ? state.reserve + state.polAccrued : undefined;
  const polPct = state && state.polThreshold > 0n ? Math.min(100, Number((state.polAccrued * 10_000n) / state.polThreshold) / 100) : 0;
  const stale = !!state && !state.reference.fresh;
  // Nothing circulating (only the locked dead shares can remain) and no POL yet: one compact line instead of zeros.
  const empty = !!state && state.supply <= DEAD_SHARES && state.polDeployed === 0n;
  return (
    <div className="glass glass-hover flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-white/80 text-ink ring-1 ring-ink/[0.08]">
            <SkuIcon symbol={symbol} />
          </div>
          <div className="text-xl font-bold tracking-tight">{symbol}</div>
          <span className="pill-neutral font-mono">{gpu.replace(/^NVIDIA\s+/, "")}</span>
        </div>
        {state &&
          (state.paused ? (
            <span className="pill-amber">Mints paused</span>
          ) : (
            <span className="pill-arctic">
              <span className="dot" />
              Active
            </span>
          ))}
      </div>

      <div className="grid grid-cols-2 gap-6">
        <Kpi label="Backing / credit" value={state ? `$${usd(state.backingPerCredit, 4)}` : "—"} />
        <Kpi
          label="FLOPX ref / GPU-h"
          value={state && state.reference.price > 0n ? `$${usd(state.reference.price, 4)}` : "—"}
          sub={state ? `${age(state.reference.updatedAt)}${stale ? " · stale" : ""}` : undefined}
          warn={stale}
        />
      </div>

      {empty && state ? (
        <div className="space-y-4 border-t border-ink/[0.08] pt-5">
          <div className="grid grid-cols-2 gap-x-6 gap-y-4">
            <Stat label="Implied GPU-h / credit" value={hours18(state.impliedHours)} />
            <Stat label="Mint/redeem fee" value={`${(state.feeBps / 100).toFixed(2)}%`} />
          </div>
          <div className="num flex flex-wrap gap-x-3 gap-y-1 rounded-xl bg-ink/[0.04] px-3.5 py-2.5 text-xs text-mute">
            <span className="font-semibold text-ink">None in circulation</span>
            <span>Reserve ${usd(state.reserve)}</span>
            <span>{state.uniswap ? `Pool $${usd(state.uniswap.priceUsdgPerCredit, 4)}` : "No pool"}</span>
            <span>
              POL ${usd(state.polAccrued)} / ${usd(state.polThreshold)}
            </span>
          </div>
        </div>
      ) : (
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-ink/[0.08] pt-5">
        <Stat label="Implied GPU-h / credit" value={hours18(state?.impliedHours)} />
        <Stat label="Mint/redeem fee" value={state ? `${(state.feeBps / 100).toFixed(2)}%` : "—"} />
        <Stat label="Reserve" value={state ? `$${usd(state.reserve)}` : "—"} />
        <Stat label="Supply" value={credits(state?.supply, 2)} />
        <div className="min-w-0" title="Reserve plus POL fees accrued but not yet seeded">
          <Stat label="TVL" value={tvl !== undefined ? `$${usd(tvl)}` : "—"} sub="Reserve + POL accrued" />
        </div>
        <Stat
          label="Uniswap v3 price"
          value={state?.uniswap ? `$${usd(state.uniswap.priceUsdgPerCredit, 4)}` : "No pool"}
          sub={state?.uniswap ? `Depth $${usd(state.uniswap.usdgDepth)} + ${credits(state.uniswap.creditDepth, 2)} ${symbol}` : undefined}
        />
        <div className="min-w-0">
          <Stat label="POL accrued / threshold" value={state ? `$${usd(state.polAccrued)} / $${usd(state.polThreshold)}` : "—"} />
          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-ink/[0.07]">
            <div className="h-full rounded-full bg-arctic transition-[width] duration-700" style={{ width: `${polPct}%` }} />
          </div>
        </div>
        <Stat label="POL deployed" value={state ? `$${usd(state.polDeployed)}` : "—"} />
      </div>
      )}

      <div className="mt-auto flex items-center justify-between gap-3 border-t border-ink/[0.08] pt-4 text-xs text-mute">
        <span className="num truncate">{state ? `Ref ${utc(state.reference.updatedAt)}` : "\u00a0"}</span>
        <Link href="/mint/" className="shrink-0 font-semibold text-ocean transition hover:text-cobalt">
          Trade {symbol} →
        </Link>
      </div>
    </div>
  );
}

function SkeletonCard() {
  return (
    <div className="glass flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <div className="skeleton size-10 rounded-xl" />
        <div className="skeleton h-5 w-20" />
        <div className="skeleton h-5 w-12 rounded-full" />
      </div>
      <div className="grid grid-cols-2 gap-6">
        {[0, 1].map((i) => (
          <div key={i} className="space-y-2">
            <div className="skeleton h-3 w-24" />
            <div className="skeleton h-7 w-32" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-4 border-t border-ink/[0.08] pt-5">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="space-y-2">
            <div className="skeleton h-3 w-20" />
            <div className="skeleton h-4 w-28" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { data, error, isLoading } = useVaultStates();
  return (
    <div>
      <section className="mx-auto max-w-3xl pt-4 pb-14 text-center">
        <h1 className="display text-5xl font-bold leading-[1.02] text-ink sm:text-7xl">Liquid GPU compute, <span className="whitespace-nowrap">on-chain.</span>
        </h1>
        <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-mute">
          Mint USDG-backed H100, H200, A100 and L40S credits on Robinhood Chain. Redeem anytime for USDG or spin up live
          GPUs.
        </p>
        <div className="mt-8 flex justify-center gap-3">
          <Link href="/mint/" className="btn">Trade credits</Link>
          <Link href="/gpu/" className="btn-outline">Redeem for GPU</Link>
        </div>
      </section>

      {error && (
        <div className="glass mb-6 flex items-start gap-3 border-red-200/80 text-sm text-red-800">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-red-500" />
          <div>
            <div className="font-semibold">Failed to load vault state</div>
            <div className="mt-0.5 text-red-700/90">{String(error.message).split("\n")[0]}</div>
          </div>
        </div>
      )}

      <div className="relative isolate">
        <div className="glow" />
        <RecentActivity />
        <div className="grid gap-6 md:grid-cols-2">
          {isLoading && !data
            ? SKUS.map((s) => <SkeletonCard key={s.symbol} />)
            : SKUS.map((s, i) => <CreditCard key={s.symbol} symbol={s.symbol} gpu={s.gpu} state={data?.[i]} />)}
        </div>
      </div>

      <p className="mt-8 text-center text-sm text-mute">
        Each credit is a pro-rata claim on its SKU&apos;s USDG reserve. GPU-hours per credit float with the market.
      </p>
    </div>
  );
}
