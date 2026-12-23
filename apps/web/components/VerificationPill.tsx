"use client";

import { useQuery } from "@tanstack/react-query";
import { isAddressEqual } from "viem";
import { ATTESTA_REGISTRY_URL, attestaGpu, attestaJobKey, attestaTxUrl, type ActivityItem, type AttestaVerdictDetail } from "@azhar/sdk";
import { API_URL, ATTESTA_MARKET_ID } from "@/lib/config";

async function fetchVerdict(id: string, signal: AbortSignal): Promise<AttestaVerdictDetail | null> {
  const res = await fetch(`${API_URL}/api/v1/verifications/${id}`, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Verification answered ${res.status}`);
  const body = (await res.json()) as { verdict: AttestaVerdictDetail | null; error?: string };
  if (!body.verdict) throw new Error(body.error ?? "Attesta is unavailable");
  return body.verdict;
}

function describe(verdict: AttestaVerdictDetail | null | undefined, failed: boolean) {
  const none = { label: "Unverified", className: "pill-neutral", href: ATTESTA_REGISTRY_URL };
  if (failed) return { ...none, title: "Attesta could not be reached" };
  if (!verdict) return { ...none, title: "No Attesta verdict for this GPU spend" };
  const { result } = verdict;
  if (!result) {
    const href = verdict.registered_tx ? attestaTxUrl(verdict.registered_tx) : ATTESTA_REGISTRY_URL;
    return { label: "Pending", className: "pill-amber", href, title: "Registered with Attesta; the verdict is not final yet" };
  }
  const href = attestaTxUrl(result.tx_hash);
  if (result.code === "match") return { label: "Verified (Match)", className: "pill-arctic", href, title: "Provider and buyer reports agree" };
  if (result.code === "mismatch") return { label: "Mismatch", className: "pill-red", href, title: "Provider and buyer reports disagree" };
  return { ...none, href, title: "Attesta found insufficient evidence" };
}

/**
 * Attesta's verdict for one GPU spend. The spend's onchain orderRef is the marketplace job id, which gives the registry's
 * job key; the verdict's buyer must also be this wallet. Nothing weaker counts, so a row never shows another rental's verdict.
 */
export function VerificationPill({ item }: { item: ActivityItem }) {
  const supported = attestaGpu(item.sku) !== null;
  const id = supported && ATTESTA_MARKET_ID !== undefined && item.orderRef && !/^0x0+$/.test(item.orderRef) ? attestaJobKey(ATTESTA_MARKET_ID, item.orderRef) : undefined;
  const { data, isError } = useQuery({
    queryKey: ["attesta", id],
    queryFn: ({ signal }) => fetchVerdict(id!, signal),
    enabled: id !== undefined,
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data && !q.state.data.result ? 60_000 : false),
    retry: false,
  });
  const view = describe(data && isAddressEqual(data.buyer, item.wallet) ? data : null, isError);
  return (
    <a href={view.href} target="_blank" rel="noopener noreferrer" title={supported ? view.title : "Attesta cannot verify this GPU yet"} className={`${view.className} shrink-0 transition hover:opacity-75`}>
      {view.label} <span aria-hidden>↗</span>
    </a>
  );
}
