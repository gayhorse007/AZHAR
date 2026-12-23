"use client";

import Link from "next/link";
import { formatUnits } from "viem";
import type { ActivityAction, ActivityItem } from "@azhar/sdk";
import { SkuIcon } from "@/components/SkuIcon";
import { VerificationPill } from "@/components/VerificationPill";
import { useActivity, useNow } from "@/lib/activity";
import { ATTESTA_ENABLED } from "@/lib/config";
import { ago, short, utc } from "@/lib/format";

const BADGE: Record<ActivityAction, { label: string; className: string }> = {
  mint: { label: "Mint", className: "bg-arctic/12 text-ocean" },
  redeem: { label: "Redeem", className: "bg-ink/[0.07] text-ink" },
  gpu_spend: { label: "GPU Spend", className: "bg-cobalt text-white" },
  pol: { label: "POL", className: "bg-cobalt/10 text-cobalt" },
};

/** Four decimals below 1 so cent-sized amounts stay readable, two above. */
function amount(base: string, decimals: number): string {
  const n = Number(formatUnits(BigInt(base), decimals));
  if (n > 0 && n < 0.0001) return "<0.0001";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 });
}

function Amounts({ item }: { item: ActivityItem }) {
  const usdg = `${amount(item.usdg, 6)} USDG`;
  const credits = `${amount(item.credits, 18)} ${item.sku}`;
  const arrow = <span className="text-mute" aria-label="to">→</span>;
  if (item.action === "mint") return <>{usdg} {arrow} {credits}</>;
  if (item.event === "PolSeeded") return <>{usdg} + {credits} <span className="font-medium text-mute">seeded</span></>;
  if (item.event === "PolFeesCollected") return <>{usdg} <span className="font-medium text-mute">fees collected</span></>;
  return (
    <>
      {credits} {arrow} {usdg}
      {item.vendor && <span className="font-medium text-mute"> for {item.vendor.name ?? short(item.vendor.address)}</span>}
    </>
  );
}

export function ActivityRow({ item, now, verification = false }: { item: ActivityItem; now: number; verification?: boolean }) {
  const badge = BADGE[item.action];
  return (
    <li className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 py-3.5 md:grid-cols-[6rem_minmax(0,1fr)_7.5rem_5rem_7.5rem]">
      <span className="justify-self-start">
        <span className={`pill ${badge.className}`}>{badge.label}</span>
      </span>
      <span className="num col-span-2 row-start-2 flex min-w-0 items-center gap-2.5 text-sm font-semibold text-ink md:col-span-1 md:col-start-2 md:row-start-1">
        <SkuIcon symbol={item.sku} className="size-4 shrink-0 text-mute" />
        <span className="min-w-0"><Amounts item={item} /></span>
        {ATTESTA_ENABLED && verification && item.action === "gpu_spend" && <VerificationPill item={item} />}
      </span>
      <span className="row-start-3 font-mono text-xs text-mute md:col-start-3 md:row-start-1" title={item.wallet}>
        {short(item.wallet)}
      </span>
      <time
        className="num col-start-2 row-start-1 justify-self-end text-xs whitespace-nowrap text-mute md:col-start-4 md:justify-self-start"
        dateTime={new Date(item.timestamp * 1000).toISOString()}
        title={utc(item.timestamp)}
      >
        {ago(item.timestamp, now)}
      </time>
      <a
        href={item.explorerUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={item.txHash}
        aria-label={`View ${badge.label} transaction ${short(item.txHash)} on Blockscout`}
        className="col-start-2 row-start-3 justify-self-end font-mono text-xs whitespace-nowrap text-ocean transition hover:text-cobalt md:col-start-5 md:row-start-1"
      >
        {short(item.txHash)} <span aria-hidden>↗</span>
      </a>
    </li>
  );
}

export function ActivitySkeleton({ rows }: { rows: number }) {
  return (
    <div className="divide-y divide-ink/[0.07]" role="status" aria-label="Loading activity">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-5 py-4">
          <div className="skeleton h-5 w-16 rounded-full" />
          <div className="skeleton h-4 max-w-64 flex-1" />
          <div className="skeleton ml-auto h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

/** Pulsing dot while data is current; amber when the last read failed. */
export function LiveDot({ ok }: { ok: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs font-semibold text-ink">
      <span className={`size-1.5 rounded-full ${ok ? "dot-pulse bg-arctic motion-reduce:animate-none" : "bg-amber-500"}`} />
      {ok ? "Live" : "Delayed"}
    </span>
  );
}

/** Compact dashboard strip: the three latest vault transactions. */
export function RecentActivity() {
  const { data, isError, isPending } = useActivity();
  const now = useNow();
  return (
    <section className="glass mb-6 px-6 pt-4 pb-1.5" aria-labelledby="recent-activity">
      <div className="flex items-center justify-between gap-4 pb-1.5">
        <div className="flex items-center gap-4">
          <h2 id="recent-activity" className="text-sm font-semibold text-ink">Recent activity</h2>
          {!isPending && <LiveDot ok={!isError && !data?.stale} />}
        </div>
        <Link href="/activity/" className="shrink-0 text-xs font-semibold text-ocean transition hover:text-cobalt">
          View all →
        </Link>
      </div>
      {data?.items.length ? (
        <ul className="divide-y divide-ink/[0.07]">
          {data.items.slice(0, 3).map((i) => <ActivityRow key={i.id} item={i} now={now} />)}
        </ul>
      ) : isPending ? (
        <ActivitySkeleton rows={3} />
      ) : (
        <p className="py-4 text-sm text-mute">{data ? "No vault transactions yet." : "Activity is unavailable right now. Retrying automatically."}</p>
      )}
    </section>
  );
}
