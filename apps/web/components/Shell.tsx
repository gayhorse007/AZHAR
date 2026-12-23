"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { VAULT } from "@/lib/config";
import { TokenAddress } from "@/components/TokenAddress";
import { WalletButton } from "@/components/WalletButton";

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/mint/", label: "Trade" },
  { href: "/gpu/", label: "GPU" },
  { href: "/liquidity/", label: "POL" },
  { href: "/activity/", label: "Activity" },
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

function XLogo({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const tabs = useRef<HTMLDivElement>(null);
  // On narrow screens the nav scrolls sideways: keep the current page's tab in view.
  useEffect(() => {
    const box = tabs.current;
    const active = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (box && active) box.scrollLeft += active.getBoundingClientRect().left - (box.clientWidth - active.offsetWidth) / 2;
  }, [path]);
  return (
    <div className="relative min-h-screen overflow-x-clip">
      <div className="relative z-10 mx-auto flex min-h-screen max-w-6xl flex-col px-6 sm:px-10">
        <header className="pt-8 pb-2">
          <div className="flex items-center justify-between gap-4">
            <Link href="/" className="flex items-center gap-2.5">
              <Mark className="size-7" />
              <span className="text-lg font-semibold tracking-[0.18em] text-ink">AZHAR</span>
            </Link>
            <NavPill path={path} className="hidden lg:flex" />
            <div className="flex items-center gap-1.5 sm:gap-2">
              <a
                href="https://x.com/azharxyz_"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="AZHAR on X"
                title="AZHAR on X"
                className="grid size-9 place-items-center rounded-full text-ink/60 transition hover:bg-white/70 hover:text-ink"
              >
                <XLogo className="size-[15px]" />
              </a>
              <WalletButton />
            </div>
          </div>
          <div ref={tabs} className="-mx-6 mt-5 overflow-x-auto px-6 pb-2 lg:hidden [scrollbar-width:none]">
            <NavPill path={path} className="w-max" />
          </div>
        </header>

        {!VAULT && (
          <div className="mt-6 flex items-start gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-5 py-3.5 text-sm text-amber-900 ring-1 ring-amber-900/5 backdrop-blur-xl">
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500" />
            CreditVault is not deployed or not configured. Set NEXT_PUBLIC_CREDIT_VAULT and rebuild. Vendor listings still work.
          </div>
        )}

        <main className="flex-1 py-10 sm:py-14">{children}</main>

        <footer className="hairline flex justify-center border-t py-6">
          <TokenAddress />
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
