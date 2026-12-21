"use client";

import { useState } from "react";

/** Explorer link that shows the full address on wide screens and a middle-truncated one on phones, plus copy. */
export function AddressLink({ address, href }: { address: string; href: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <a
        className="num font-mono text-xs whitespace-nowrap text-ocean transition hover:text-cobalt"
        href={href}
        target="_blank"
        rel="noreferrer"
        title={address}
      >
        <span className="md:hidden">
          {address.slice(0, 6)}…{address.slice(-5)}
        </span>
        <span className="hidden md:inline">{address}</span> <span aria-hidden>↗</span>
      </a>
      <button
        type="button"
        className="shrink-0 rounded-full bg-ink/[0.05] px-2.5 py-0.5 text-[11px] font-semibold text-mute transition hover:bg-ink/[0.09] hover:text-ink"
        aria-label={`Copy ${address}`}
        onClick={async () => {
          await navigator.clipboard.writeText(address);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
