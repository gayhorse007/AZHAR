/** A LATENS offer, read from the `/agent/offers` list (`data[]`). Unknown or missing fields are skipped. */
export interface LatensOffer {
  id: string;
  model: string;
  name: string;
  gpuCount: number;
  vramGb: number | null;
  pricePerHourUsd: number;
  available: boolean;
  region: string | null;
  source: string | null;
}

/** Flattens `listLatensOffersForSku` output (one offer list per model name) into rows, cheapest first. */
export function parseLatensOffers(raw: unknown): LatensOffer[] {
  const out: LatensOffer[] = [];
  const seen = new Set<string>();
  for (const group of Array.isArray(raw) ? raw : []) {
    const list = (group as { offers?: { data?: unknown } }).offers?.data;
    if (!Array.isArray(list)) continue;
    for (const o of list as Record<string, unknown>[]) {
      const price = Number(o.hourly_price_usd);
      if (typeof o.id !== "string" || seen.has(o.id) || !Number.isFinite(price)) continue;
      seen.add(o.id);
      out.push({
        id: o.id,
        model: String(o.gpu_model ?? ""),
        name: String(o.gpu_raw_name ?? o.gpu_model ?? o.id),
        gpuCount: Number(o.gpu_count ?? 1) || 1,
        vramGb: typeof o.vram_per_gpu_gb === "number" ? o.vram_per_gpu_gb : null,
        pricePerHourUsd: price,
        available: o.availability_status === "available",
        region: typeof o.region === "string" ? o.region : null,
        source: typeof o.provider === "string" ? o.provider : null,
      });
    }
  }
  return out.sort((a, b) => a.pricePerHourUsd - b.pricePerHourUsd);
}
