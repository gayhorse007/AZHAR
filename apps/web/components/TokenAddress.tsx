"use client";

import { useEffect, useRef, useState } from "react";
import { AZHAR_TOKEN, AZHAR_TOKEN_URL } from "@/lib/config";
import { short } from "@/lib/format";

const ICON = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  className: "size-3.5 shrink-0",
  "aria-hidden": true,
} as const;

const ACTION = "inline-flex h-8 items-center justify-center gap-1.5 rounded-full text-xs font-semibold transition active:translate-y-px";

/** $AZHAR contract address with copy and explorer actions. Shortened below `lg`, full above. */
export function TokenAddress() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let next: "copied" | "failed" = "copied";
    try {
      await navigator.clipboard.writeText(AZHAR_TOKEN);
    } catch {
      next = "failed";
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  }

  return (
    <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-white/90 bg-white/70 py-1.5 pr-1.5 pl-4 shadow-[0_8px_24px_rgba(25,53,70,0.05)] ring-1 ring-ink/[0.06] backdrop-blur-xl max-[359px]:gap-1.5 max-[359px]:pl-3 sm:gap-3">
      <span className="text-xs font-semibold whitespace-nowrap text-ink">$AZHAR CA</span>
      <span className="font-mono text-xs whitespace-nowrap text-mute" title={AZHAR_TOKEN}>
        <span className="lg:hidden">{short(AZHAR_TOKEN)}</span>
        <span className="hidden lg:inline">{AZHAR_TOKEN}</span>
      </span>
      <span className="flex items-center gap-1">
        <button
          type="button"
          onClick={copy}
          aria-label="Copy $AZHAR contract address"
          className={`${ACTION} min-w-[5.25rem] px-3 max-[359px]:min-w-[3.75rem] max-[359px]:px-2 ${
            state === "copied" ? "bg-arctic/15 text-ocean" : "bg-ink/[0.05] text-ink hover:bg-ink/[0.09]"
          }`}
        >
          <svg {...ICON} className="size-3.5 shrink-0 max-[359px]:hidden">
            {state === "copied" ? (
              <path d="m5 12.5 4.5 4.5L19 7.5" />
            ) : (
              <>
                <rect x="9" y="9" width="11" height="11" rx="2.5" />
                <path d="M5 15a2 2 0 0 1-1-1.7V6a2 2 0 0 1 2-2h7.3A2 2 0 0 1 15 5" />
              </>
            )}
          </svg>
          {state === "copied" ? "Copied" : state === "failed" ? "Failed" : "Copy"}
        </button>
        <a
          href={AZHAR_TOKEN_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="View $AZHAR on the Robinhood Chain explorer"
          title="View on Blockscout"
          className={`${ACTION} w-8 text-ocean hover:bg-arctic/10 hover:text-cobalt sm:w-auto sm:px-3`}
        >
          <span className="hidden sm:inline">Explorer</span>
          <svg {...ICON}>
            <path d="M8 16 17 7M9.5 7H17v7.5" />
          </svg>
        </a>
      </span>
      <span className="sr-only" role="status">
        {state === "copied" ? "Contract address copied" : state === "failed" ? "Copy failed" : ""}
      </span>
    </div>
  );
}
