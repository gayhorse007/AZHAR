"use client";

import { SKUS, type VaultState } from "@azhar/sdk";
import { Stat } from "@/components/Shell";
import { useVaultStates } from "@/lib/hooks";
import { age, credits, hours18, usd, utc } from "@/lib/format";

function CreditCard({ symbol, gpu, state }: { symbol: string; gpu: string; state?: VaultState }) {
  const tvl = state ? state.reserve + state.polAccrued : undefined;
  return (
    <div className="card space-y-4">
      <div className="flex items-baseline justify-between">
        <div>
          <div className="text-lg font-semibold">{symbol}</div>
          <div className="text-sm text-neutral-500">{gpu}</div>
        </div>
        {state?.paused && <span className="text-xs text-amber-600">Mints paused</span>}
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Stat label="Backing / credit" value={state ? `$${usd(state.backingPerCredit, 4)}` : "—"} />
        <Stat
          label="FLOPX ref / GPU-h"
          value={state && state.reference.price > 0n ? `$${usd(state.reference.price, 4)}` : "—"}
          sub={state ? `${age(state.reference.updatedAt)}${state.reference.fresh ? "" : " · stale"}` : undefined}
        />
        <Stat label="Implied GPU-h / credit" value={hours18(state?.impliedHours)} />
        <Stat label="Mint/redeem fee" value={state ? `${(state.feeBps / 100).toFixed(2)}%` : "—"} />
        <Stat label="Reserve" value={state ? `$${usd(state.reserve)}` : "—"} />
        <Stat label="Supply" value={credits(state?.supply, 2)} />
        <Stat label="TVL (reserve + POL accrued)" value={tvl !== undefined ? `$${usd(tvl)}` : "—"} />
        <Stat
          label="Uniswap v3 price"
          value={state?.uniswap ? `$${usd(state.uniswap.priceUsdgPerCredit, 4)}` : "No pool"}
          sub={
            state?.uniswap
              ? `Depth $${usd(state.uniswap.usdgDepth)} + ${credits(state.uniswap.creditDepth, 2)} ${symbol}`
              : undefined
          }
        />
        <Stat
          label="POL accrued / threshold"
          value={state ? `$${usd(state.polAccrued)} / $${usd(state.polThreshold)}` : "—"}
        />
        <Stat label="POL deployed" value={state ? `$${usd(state.polDeployed)}` : "—"} />
      </div>
      {state && <div className="text-xs text-neutral-500">Reference updated {utc(state.reference.updatedAt)}</div>}
    </div>
  );
}

export default function Dashboard() {
  const { data, error, isLoading } = useVaultStates();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Dashboard</h1>
        <p className="text-sm text-neutral-500">
          Each credit is a pro-rata claim on its SKU&apos;s USDG reserve. GPU-hours per credit float with the market.
        </p>
      </div>
      {error && <div className="card text-sm text-red-600">Failed to load vault state: {String(error.message).split("\n")[0]}</div>}
      {isLoading && <div className="text-sm text-neutral-500">Loading…</div>}
      <div className="grid gap-6 md:grid-cols-2">
        {SKUS.map((s, i) => (
          <CreditCard key={s.symbol} symbol={s.symbol} gpu={s.gpu} state={data?.[i]} />
        ))}
      </div>
    </div>
  );
}
