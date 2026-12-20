import type { Hex } from "viem";
import type { UnsignedTx } from "./tx.js";

export function base64Decode(b64: string): string {
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function base64Encode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Wallet hooks so adapters work with any signer (browser wallet, viem account, MCP local key). */
export interface TxExecutor {
  sendTx(tx: UnsignedTx): Promise<Hex>;
  waitForTx(hash: Hex): Promise<void>;
}

export type FetchLike = typeof globalThis.fetch;

export function sameAddress(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** Format a 6-decimal USDG amount for display. */
export function formatUsdg(amount: bigint, digits = 2): string {
  const neg = amount < 0n;
  const v = neg ? -amount : amount;
  const whole = v / 1_000_000n;
  const frac = (v % 1_000_000n).toString().padStart(6, "0").slice(0, digits);
  return `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${digits > 0 ? "." + frac : ""}`;
}

/** Format an 18-decimal amount for display. */
export function formatUnits18(amount: bigint, digits = 4): string {
  const whole = amount / 10n ** 18n;
  const frac = (amount % 10n ** 18n).toString().padStart(18, "0").slice(0, digits);
  return `${whole.toLocaleString("en-US")}${digits > 0 ? "." + frac : ""}`;
}
