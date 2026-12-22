"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useAccount, useConnect, useDisconnect, useSwitchChain, type Connector } from "wagmi";
import { numberToHex } from "viem";
import { robinhoodChain } from "@azhar/sdk";
import { short } from "@/lib/format";

const base = "inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition whitespace-nowrap";

function hasInjected(): boolean {
  return typeof window !== "undefined" && Boolean((window as { ethereum?: unknown }).ethereum);
}

function isMobile(): boolean {
  return typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/** Opens the current page inside a mobile wallet's in-app browser. */
function deepLinks(): { name: string; href: string }[] {
  if (typeof window === "undefined") return [];
  const { host, pathname, search, href, origin } = window.location;
  return [
    { name: "MetaMask", href: `https://metamask.app.link/dapp/${host}${pathname}${search}` },
    { name: "Phantom", href: `https://phantom.app/ul/browse/${encodeURIComponent(href)}?ref=${encodeURIComponent(origin)}` },
  ];
}

/** Picker order: wallets announced via EIP-6963 first, then the generic injected one, WalletConnect, Coinbase. */
function pickerConnectors(connectors: readonly Connector[]): { connector: Connector; hint: string }[] {
  const discovered = connectors.filter((c) => c.type === "injected" && c.id !== "injected");
  const out: { connector: Connector; hint: string }[] = discovered.map((c) => ({ connector: c, hint: "Detected" }));
  const generic = connectors.find((c) => c.id === "injected");
  if (generic && discovered.length === 0 && hasInjected()) out.push({ connector: generic, hint: "Browser wallet" });
  const wc = connectors.find((c) => c.type === "walletConnect");
  if (wc) out.push({ connector: wc, hint: "Scan with a mobile wallet" });
  const cb = connectors.find((c) => c.type === "coinbaseWallet");
  if (cb) out.push({ connector: cb, hint: "App or extension" });
  return out;
}

/** True below Tailwind's `sm` breakpoint (640px), where the picker becomes a bottom sheet. */
function useIsSmall(): boolean {
  const [small, setSmall] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639.98px)");
    const update = () => setSmall(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return small;
}

/** Phones: a bottom sheet over a dimmed backdrop, portalled to <body> so it never sits under or over the tab bar. */
function Sheet({ onClose, panelRef, children }: { onClose: () => void; panelRef: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end">
      <div className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Connect a wallet"
        className="relative max-h-[85vh] w-full overflow-y-auto rounded-t-3xl border-t border-white/90 bg-white/95 px-4 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-18px_50px_rgba(25,53,70,0.18)] backdrop-blur-xl"
      >
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-ink/15" aria-hidden="true" />
        {children}
      </div>
    </div>,
    document.body,
  );
}

function ConnectorIcon({ connector }: { connector: Connector }) {
  if (connector.icon) {
    // eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs announced at runtime
    return <img src={connector.icon} alt="" className="size-8 rounded-lg" />;
  }
  const tint =
    connector.type === "walletConnect" ? "bg-[#3b99fc] text-white" : connector.type === "coinbaseWallet" ? "bg-[#0052ff] text-white" : "bg-ink text-white";
  return (
    <span className={`grid size-8 place-items-center rounded-lg text-sm font-bold ${tint}`}>
      {connector.type === "walletConnect" ? "W" : connector.type === "coinbaseWallet" ? "C" : connector.name.slice(0, 1)}
    </span>
  );
}

/** EIP-3085: ask the wallet to add Robinhood Chain when it does not know chain 4663 yet (error 4902). */
async function addRobinhoodChain(connector: Connector): Promise<void> {
  const provider = (await connector.getProvider()) as { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };
  await provider.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: numberToHex(robinhoodChain.id),
        chainName: robinhoodChain.name,
        nativeCurrency: robinhoodChain.nativeCurrency,
        rpcUrls: robinhoodChain.rpcUrls.default.http,
        blockExplorerUrls: robinhoodChain.blockExplorers ? [robinhoodChain.blockExplorers.default.url] : undefined,
      },
    ],
  });
}

function isUnknownChain(e: unknown): boolean {
  for (let cur = e as { code?: number; cause?: unknown; message?: string } | undefined; cur; cur = cur.cause as typeof cur) {
    if (cur.code === 4902 || /4902|unrecognized chain|not been added|unknown chain/i.test(cur.message ?? "")) return true;
  }
  return false;
}

export function WalletButton() {
  const { address, chainId, isConnected, connector: active } = useAccount();
  const { connect, connectors, isPending, variables } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync, isPending: switching } = useSwitchChain();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const small = useIsSmall();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (isConnected && chainId !== robinhoodChain.id) {
    return (
      <div className="relative" ref={ref}>
        <button
          className={`${base} border border-amber-300 bg-amber-50/80 text-amber-900 backdrop-blur-md hover:bg-amber-100 disabled:opacity-60`}
          disabled={switching}
          onClick={async () => {
            setError("");
            try {
              await switchChainAsync({ chainId: robinhoodChain.id });
            } catch (e) {
              if (active && isUnknownChain(e)) {
                try {
                  await addRobinhoodChain(active);
                  await switchChainAsync({ chainId: robinhoodChain.id });
                  return;
                } catch (e2) {
                  setError(e2 instanceof Error ? e2.message.split("\n")[0]! : "Could not add Robinhood Chain");
                  return;
                }
              }
              setError(e instanceof Error ? e.message.split("\n")[0]! : "Could not switch network");
            }
          }}
        >
          <span className="size-1.5 rounded-full bg-amber-500" />
          {switching ? "Switching…" : "Switch to Robinhood Chain"}
        </button>
        {error && (
          <div role="status" className="absolute top-full right-0 z-50 mt-2 w-72 rounded-2xl border border-white/90 bg-white/95 p-4 text-xs text-mute shadow-[0_18px_50px_rgba(25,53,70,0.16)] ring-1 ring-ink/[0.08]">
            <div className="mb-1 text-sm font-semibold text-ink">Could not switch</div>
            {error}
          </div>
        )}
      </div>
    );
  }

  if (isConnected) {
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

  const options = pickerConnectors(connectors);
  const showDeepLinks = isMobile() && !hasInjected();
  const pendingId = isPending ? (variables?.connector as Connector | undefined)?.uid : undefined;

  const panel = (
    <>
        <div className="px-2 pt-1 pb-2 text-sm font-semibold text-ink">Connect a wallet</div>
        <div className="space-y-1">
          {options.map(({ connector, hint }) => (
            <button
              key={connector.uid}
              className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition hover:bg-ink/[0.05] disabled:opacity-50"
              disabled={isPending}
              onClick={() => {
                setError("");
                // WalletConnect and Coinbase open their own modal; close ours so it is not on top.
                if (connector.type !== "injected") setOpen(false);
                connect(
                  { connector, chainId: robinhoodChain.id },
                  {
                    onSuccess: () => setOpen(false),
                    onError: (e) => {
                      setError(e.message.split("\n")[0] ?? "Connection failed");
                      setOpen(true);
                    },
                  },
                );
              }}
            >
              <ConnectorIcon connector={connector} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">{connector.name}</span>
                <span className="block text-[11px] text-mute">{pendingId === connector.uid ? "Check your wallet…" : hint}</span>
              </span>
            </button>
          ))}
        </div>

        {showDeepLinks && (
          <div className="mt-2 border-t border-ink/[0.08] px-2 pt-3">
            <div className="label mb-2">Open this page in a wallet app</div>
            <div className="flex gap-2">
              {deepLinks().map((l) => (
                <a key={l.name} className="btn-outline flex-1 !px-3 !py-1.5 text-xs" href={l.href}>
                  {l.name} ↗
                </a>
              ))}
            </div>
          </div>
        )}

        {options.length === 0 && !showDeepLinks && (
          <div className="px-2 pb-2 text-xs leading-relaxed text-mute">
            No browser wallet detected. Install{" "}
            <a className="font-semibold text-ocean" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
              MetaMask
            </a>{" "}
            or{" "}
            <a className="font-semibold text-ocean" href="https://rabby.io/" target="_blank" rel="noreferrer">
              Rabby
            </a>
            , then reload.
          </div>
        )}

        {error && (
          <div role="status" className="mt-2 rounded-xl bg-red-50/80 px-3 py-2 text-xs break-words text-red-800">
            {error}
          </div>
        )}
    </>
  );

  return (
    <div className="relative" ref={ref}>
      <button
        className={`${base} border border-ink/20 bg-white/60 text-ink backdrop-blur-md hover:border-ink/40 hover:bg-white`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setError("");
          setOpen((o) => !o);
        }}
      >
        {isPending ? "Connecting…" : "Connect Wallet"}
      </button>
      {open &&
        (small ? (
          <Sheet onClose={() => setOpen(false)} panelRef={panelRef}>
            {panel}
          </Sheet>
        ) : (
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Connect a wallet"
            className="absolute top-full right-0 z-50 mt-2 w-80 rounded-2xl border border-white/90 bg-white/90 p-3 shadow-[0_18px_50px_rgba(25,53,70,0.16)] ring-1 ring-ink/[0.08] backdrop-blur-xl"
          >
            {panel}
          </div>
        ))}
    </div>
  );
}