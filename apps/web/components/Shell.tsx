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
  { href: "/mint/", label: "Mint / Redeem" },
  { href: "/gpu/", label: "Redeem for GPU" },
  { href: "/liquidity/", label: "Liquidity" },
  { href: "/docs/", label: "Docs" },
];

function WalletButton() {
  const { address, chainId, isConnected } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  if (!isConnected) {
    const c = connectors[0];
    return (
      <button className="btn" disabled={!c || isPending} onClick={() => c && connect({ connector: c })}>
        {isPending ? "Connecting…" : "Connect wallet"}
      </button>
    );
  }
  if (chainId !== robinhoodChain.id) {
    return (
      <button className="btn" onClick={() => switchChain({ chainId: robinhoodChain.id })}>
        Switch to Robinhood Chain
      </button>
    );
  }
  return (
    <button className="btn-secondary num" onClick={() => disconnect()} title="Disconnect">
      {short(address!)}
    </button>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <div className="min-h-screen">
      <header className="border-b border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-6 px-6 py-4">
          <div className="flex items-center gap-8">
            <span className="text-sm font-semibold tracking-wide">AZHAR COMPUTE CREDITS</span>
            <nav className="hidden gap-5 text-sm md:flex">
              {NAV.map((n) => (
                <Link
                  key={n.href}
                  href={n.href}
                  className={path === n.href ? "font-medium" : "text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100"}
                >
                  {n.label}
                </Link>
              ))}
            </nav>
          </div>
          <WalletButton />
        </div>
      </header>
      {!VAULT && (
        <div className="border-b border-amber-300 bg-amber-50 px-6 py-2 text-center text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          CreditVault is not deployed or not configured. Set NEXT_PUBLIC_CREDIT_VAULT and rebuild. Vendor listings still work.
        </div>
      )}
      <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
      <footer className="mx-auto max-w-6xl px-6 pb-10 text-xs text-neutral-500">
        Robinhood Chain (4663). Contracts are unaudited. All times UTC. Non-custodial: every action is signed by your wallet.
      </footer>
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <div className="label">{label}</div>
      <div className="num text-sm">{value}</div>
      {sub && <div className="num text-xs text-neutral-500">{sub}</div>}
    </div>
  );
}

export function SkuSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="AION">AION · H100</option>
      <option value="KYRO">KYRO · H200</option>
      <option value="ORBI">ORBI · A100</option>
      <option value="LUMA">LUMA · L40S</option>
    </select>
  );
}
