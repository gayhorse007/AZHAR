import { formatUnits } from "viem";

export function usd(amount: bigint | undefined, digits = 2): string {
  if (amount === undefined) return "—";
  return Number(formatUnits(amount, 6)).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function credits(amount: bigint | undefined, digits = 4): string {
  if (amount === undefined) return "—";
  return Number(formatUnits(amount, 18)).toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function hours18(amount: bigint | undefined): string {
  if (amount === undefined || amount === 0n) return "—";
  return Number(formatUnits(amount, 18)).toLocaleString("en-US", { maximumFractionDigits: 3 });
}

/** UTC timestamp, e.g. 2026-12-20 13:00:00 UTC */
export function utc(unixSeconds: number | undefined): string {
  if (!unixSeconds) return "—";
  return new Date(unixSeconds * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

export function age(unixSeconds: number | undefined): string {
  if (!unixSeconds) return "—";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - unixSeconds);
  if (s < 120) return `${s}s ago`;
  if (s < 7200) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

/** Compact relative time against a ticking `now`: "8s ago", "5m ago", "3h ago", "2d ago". */
export function ago(unixSeconds: number, now: number): string {
  const s = Math.max(0, now - unixSeconds);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

export function short(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}
