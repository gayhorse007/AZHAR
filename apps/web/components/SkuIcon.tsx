/** Line glyphs for each credit, in the editorial stroke style. */
export function SkuIcon({ symbol, className = "size-5" }: { symbol: string; className?: string }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      {symbol === "AION" && (
        <g {...p}>
          <rect x="6" y="6" width="12" height="12" rx="1.5" />
          <rect x="9.5" y="9.5" width="5" height="5" rx="0.5" />
          <path d="M9 3v3M12 3v3M15 3v3M9 18v3M12 18v3M15 18v3M3 9h3M3 12h3M3 15h3M18 9h3M18 12h3M18 15h3" />
        </g>
      )}
      {symbol === "KYRO" && (
        <g {...p}>
          <path d="M12 2.8 20 7.4v9.2l-8 4.6-8-4.6V7.4z" />
        </g>
      )}
      {symbol === "ORBI" && (
        <g {...p}>
          <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z" />
          <path d="M4 7.5 12 12l8-4.5M12 12v9" />
        </g>
      )}
      {symbol === "LUMA" && (
        <g>
          <path d="M12 3 18 11H6z" fill="currentColor" />
          <path d="M12 21 6 13h12z" fill="currentColor" />
        </g>
      )}
    </svg>
  );
}
