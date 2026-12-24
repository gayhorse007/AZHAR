"use client";

import { useState } from "react";
import Link from "next/link";
import type { ActivityAction } from "@azhar/sdk";
import { ActivityRow, ActivitySkeleton, LiveDot, Scoreboard } from "@/components/Activity";
import { PageHeader } from "@/components/Shell";
import { useActivity, useNow } from "@/lib/activity";
import { VAULT } from "@/lib/config";
import { ago } from "@/lib/format";

const PAGE = 25;
const FILTERS: { value: "all" | ActivityAction; label: string; empty: string }[] = [
  { value: "all", label: "All", empty: "No vault transactions yet." },
  { value: "mint", label: "Mints", empty: "No mints yet." },
  { value: "redeem", label: "Redeems", empty: "No USDG redemptions yet." },
  { value: "gpu_spend", label: "GPU Spends", empty: "No credits have been redeemed for GPUs yet." },
  { value: "pol", label: "POL", empty: "No liquidity has been seeded or fees collected yet." },
];

export default function ActivityPage() {
  const { data, isError, isPending, isFetching, refetch } = useActivity();
  const now = useNow();
  const [filter, setFilter] = useState(FILTERS[0]!);
  const [visible, setVisible] = useState(PAGE);
  const items = data?.items.filter((i) => filter.value === "all" || i.action === filter.value) ?? [];

  return (
    <div>
      <Scoreboard />

      <PageHeader title="Activity">
        Every mint, redemption, GPU spend and liquidity event from the CreditVault on Robinhood Chain.
      </PageHeader>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <div className="-mx-6 max-w-[100vw] overflow-x-auto px-6 [scrollbar-width:none] sm:mx-0 sm:px-0">
          <div className="seg w-max" role="group" aria-label="Filter by action">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                className="seg-btn whitespace-nowrap max-sm:px-3"
                aria-pressed={filter.value === f.value}
                onClick={() => {
                  setFilter(f);
                  setVisible(PAGE);
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-4">
          {!isPending && <LiveDot ok={!isError && !data?.stale} />}
          {data && <span className="num text-xs text-mute">Updated {ago(data.updatedAt, now)}</span>}
          <button type="button" className="btn-outline px-3.5 py-1.5 text-xs" onClick={() => void refetch()} disabled={isFetching}>
            <svg
              viewBox="0 0 24 24"
              className={`size-3.5 ${isFetching ? "animate-spin" : ""}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M20 11a8 8 0 1 0-2.3 6.2M20 4v7h-7" />
            </svg>
            Refresh
          </button>
        </div>
      </div>

      <section className="glass px-6 py-2" aria-label="Vault transactions">
        {items.length > 0 ? (
          <>
            <div className="label hidden grid-cols-[6rem_minmax(0,1fr)_7.5rem_5rem_7.5rem] gap-x-4 border-b border-ink/[0.07] py-3 md:grid">
              <span>Action</span>
              <span>Amount</span>
              <span>Wallet</span>
              <span>Time</span>
              <span className="justify-self-end">Transaction</span>
            </div>
            <ul className="divide-y divide-ink/[0.07]">
              {items.slice(0, visible).map((i) => <ActivityRow key={i.id} item={i} now={now} verification />)}
            </ul>
            {items.length > visible && (
              <div className="flex justify-center border-t border-ink/[0.07] py-4">
                <button type="button" className="btn-ghost" onClick={() => setVisible((v) => v + PAGE)}>
                  Show more
                </button>
              </div>
            )}
          </>
        ) : isPending ? (
          <ActivitySkeleton rows={8} />
        ) : data ? (
          <div className="py-14 text-center">
            <p className="text-sm text-mute">{filter.empty}</p>
            <Link href="/mint/" className="btn-outline mt-5">Trade credits</Link>
          </div>
        ) : (
          <div className="py-14 text-center" role="alert">
            <p className="font-semibold text-ink">Couldn&apos;t load activity</p>
            <p className="mt-1 text-sm text-mute">Transactions are still on-chain. This page retries every 25 seconds.</p>
            <button type="button" className="btn-outline mt-5" onClick={() => void refetch()} disabled={isFetching}>
              Try again
            </button>
          </div>
        )}
      </section>

      {VAULT && (
        <p className="mt-6 text-center text-xs text-mute">
          Read directly from vault events.{" "}
          <a
            className="font-semibold text-ocean transition hover:text-cobalt"
            href={`https://robinhoodchain.blockscout.com/address/${VAULT}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            CreditVault on Blockscout ↗
          </a>
        </p>
      )}
    </div>
  );
}
