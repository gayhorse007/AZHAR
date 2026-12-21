"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import type { ReactNode } from "react";
import { robinhoodChain } from "@azhar/sdk";
import { VAULT } from "@/lib/config";
import { short } from "@/lib/format";

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/mint/", label: "Trade" },
  { href: "/gpu/", label: "GPU" },
  { href: "/liquidity/", label: "POL" },
  { href: "/docs/", label: "Docs" },
];

/** Brand mark: three slate tiles and an arctic orb. */
export function Mark({ className = "size-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <defs>
        <linearGradient id="mk-n" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a4a63" />
          <stop offset="1" stopColor="#162c40" />
        </linearGradient>
        <radialGradient id="mk-c" cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor="#5fe0f2" />
          <stop offset="0.55" stopColor="#0db8d3" />
          <stop offset="1" stopColor="#1b7fdc" />
        </radialGradient>
      </defs>
      <rect x="6" y="6" width="23" height="23" rx="6" fill="url(#mk-n)" />
      <circle cx="46.5" cy="17.5" r="11.5" fill="url(#mk-c)" />
      <rect x="6" y="35" width="23" height="23" rx="6" fill="url(#mk-n)" />
      <rect x="35" y="35" width="23" height="23" rx="6" fill="url(#mk-n)" />
    </svg>
  );
}

function WalletButton() {
  const { address, chainId, isConnected } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  const base = "inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition whitespace-nowrap";
  if (!isConnected) {
    const c = connectors[0];
    return (
      <button
        className={`${base} border border-ink/20 bg-white/60 text-ink backdrop-blur-md hover:border-ink/40 hover:bg-white disabled:opacity-40`}
        disabled={!c || isPending}
        onClick={() => c && connect({ connector: c })}
      >
        {isPending ? "Connecting…" : "Connect Wallet"}
      </button>
    );
  }
  if (chainId !== robinhoodChain.id) {
    return (
      <button
        className={`${base} border border-amber-300 bg-amber-50/80 text-amber-900 backdrop-blur-md hover:bg-amber-100`}
        onClick={() => switchChain({ chainId: robinhoodChain.id })}
      >
        <span className="size-1.5 rounded-full bg-amber-500" />
        Switch to Robinhood Chain
      </button>
    );
  }
  return (
    <button
      className={`${base} border border-ink/15 bg-white/70 font-mono text-[13px] font-medium text-ink backdrop-blur-md hover:border-ink/30`}
      onClick={() => disconnect()}
      title="Disconnect"
    >
      <span className="dot" />
      {short(address!)}
    </button>
  );
}

function NavPill({ path, className = "" }: { path: string; className?: string }) {
  return (
    <nav
      className={`flex items-center gap-1 rounded-full bg-ink p-1.5 shadow-[0_10px_30px_rgba(25,53,70,0.22)] ${className}`}
    >
      {NAV.map((n) => {
        const active = path === n.href;
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={`shrink-0 rounded-full px-4 py-2 text-sm transition ${
              active ? "bg-arctic font-semibold text-ink" : "font-medium text-white/75 hover:text-white"
            }`}
          >
            {n.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Hairline editorial frame with corner ticks. Purely decorative. */
function Frame() {
  const tick = "absolute size-3 text-ink/25";
  const Plus = ({ className }: { className: string }) => (
    <svg viewBox="0 0 12 12" className={`${tick} ${className}`} aria-hidden>
      <path d="M6 0v12M0 6h12" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
  return (
    <div className="pointer-events-none fixed inset-3 z-0 rounded-[20px] border border-ink/[0.08] sm:inset-4" aria-hidden>
      <Plus className="-left-1.5 -top-1.5" />
      <Plus className="-right-1.5 -top-1.5" />
      <Plus className="-bottom-1.5 -left-1.5" />
      <Plus className="-bottom-1.5 -right-1.5" />
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <div className="relative min-h-screen overflow-x-clip">
      <Frame />
      <div className="relative z-10 mx-auto max-w-6xl px-6 sm:px-10">
        <header className="pt-8 pb-2">
          <div className="flex items-center justify-between gap-4">
            <Link href="/" className="flex items-center gap-2.5">
              <Mark className="size-7" />
              <span className="text-lg font-semibold tracking-[0.18em] text-ink">AZHAR</span>
            </Link>
            <NavPill path={path} className="hidden md:flex" />
            <WalletButton />
          </div>
          <div className="-mx-6 mt-5 overflow-x-auto px-6 pb-2 md:hidden [scrollbar-width:none]">
            <NavPill path={path} className="w-max" />
          </div>
        </header>

        {!VAULT && (
          <div className="mt-6 flex items-start gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-5 py-3.5 text-sm text-amber-900 ring-1 ring-amber-900/5 backdrop-blur-xl">
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500" />
            CreditVault is not deployed or not configured. Set NEXT_PUBLIC_CREDIT_VAULT and rebuild. Vendor listings still work.
          </div>
        )}

        <main className="py-10 sm:py-14">{children}</main>

        <footer className="border-t border-ink/[0.08] py-8 text-xs text-mute">
          Robinhood Chain (4663) · Unaudited contracts · All times UTC · Non-custodial
        </footer>
      </div>
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="label">{label}</div>
      <div className="num mt-1 truncate text-[15px] font-semibold text-ink">{value}</div>
      {sub && <div className="num mt-0.5 truncate text-xs text-mute">{sub}</div>}
    </div>
  );
}

export function SkuSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select className="input font-semibold" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="AION">AION · H100</option>
      <option value="KYRO">KYRO · H200</option>
      <option value="ORBI">ORBI · A100</option>
      <option value="LUMA">LUMA · L40S</option>
    </select>
  );
}

/** Inline transaction / action status. Infers pending, success and error from the message text. */
export function StatusLine({ status }: { status: string }) {
  if (!status) return null;
  const failed = /^(Failed|Texel:)/.test(status);
  const done = /^(Done|Paid|USDG is in your wallet)/.test(status);
  const pending = !failed && !done && status.endsWith("…");
  const tone = failed
    ? "border-red-200 bg-red-50/80 text-red-800"
    : done
      ? "border-arctic/30 bg-arctic/10 text-ocean"
      : "border-ink/10 bg-white/70 text-ink";
  return (
    <div className={`inline-flex max-w-full items-center gap-2.5 rounded-full border px-4 py-2 text-sm backdrop-blur-md ${tone}`}>
      {pending ? (
        <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-ink/20 border-t-arctic" />
      ) : (
        <span className={`size-1.5 shrink-0 rounded-full ${failed ? "bg-red-500" : done ? "bg-arctic" : "bg-mute"}`} />
      )}
      <span className="min-w-0 break-words">{status}</span>
    </div>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-10">
      <h1 className="page-title">{title}</h1>
      {children && <p className="page-sub">{children}</p>}
    </div>
  );
}
