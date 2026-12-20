import { defineChain, type Address, type Chain } from "viem";

/** Robinhood Chain mainnet (chain id 4663). */
export const robinhoodChain: Chain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

export const CHAIN_ID = 4663 as const;
export const X402_NETWORK = "eip155:4663" as const;

/**
 * Verified Robinhood Chain addresses (checked live 2026-12-20).
 * `creditVault` is the mainnet deployment recorded in `contracts/deployments/4663.json` (block 26673967).
 * Pass `SdkConfig.vault` to use a different deployment.
 */
export const ADDRESSES = {
  usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  flopxOracle: "0xC2D1cACeA37A0bC7F25e3396F69608f52cAb50d5",
  uniswapV3Factory: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
  nonfungiblePositionManager: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3",
  swapRouter02: "0xCaf681a66D020601342297493863E78C959E5cb2",
  quoterV2: "0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7",
  universalRouter: "0x8876789976dEcBfCbBbe364623C63652db8C0904",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  texelCredits: "0x0F9Ca8534Fe3E2282d3E483861319381219445f0",
  latensEscrow: "0x4a1E1fa45ad73CFD51850cEE668C80FdD68E6a81",
  latensTreasury: "0x304Ba12941910E932ed92D650A66391f527d2d29",
  creditVault: "0xD5F976509AcB64369BC42Fbc23Cde0965D045458" as Address | undefined,
} as const satisfies Record<string, Address | undefined>;

export const USDG_DECIMALS = 6;
export const CREDIT_DECIMALS = 18;

export type SkuSymbol = "AION" | "KYRO" | "ORBI" | "LUMA";

export interface SkuInfo {
  /** Index in the CreditVault `Sku` enum. */
  index: 0 | 1 | 2 | 3;
  symbol: SkuSymbol;
  gpu: string;
  /** FLOPX reference ids. The first is the primary id configured onchain. */
  flopxIds: readonly string[];
  /** Texel SKU ids from GET /api/v1/gpus. */
  texelSkus: readonly string[];
  /** LATENS model names. */
  latensModels: readonly string[];
}

export const SKUS: readonly SkuInfo[] = [
  { index: 0, symbol: "AION", gpu: "NVIDIA H100", flopxIds: ["H100_SXM", "H100_PCIE"], texelSkus: ["h100-sxm", "h100-pcie", "h100-nvl"], latensModels: ["H100 SXM", "H100 PCIe", "H100 NVL"] },
  { index: 1, symbol: "KYRO", gpu: "NVIDIA H200", flopxIds: ["H200", "H200_NVL"], texelSkus: ["h200-sxm", "h200-nvl"], latensModels: ["H200"] },
  { index: 2, symbol: "ORBI", gpu: "NVIDIA A100", flopxIds: ["A100_SXM", "A100_PCIE"], texelSkus: ["a100-sxm", "a100-pcie"], latensModels: ["A100", "A100 SXM", "A100 PCIe"] },
  { index: 3, symbol: "LUMA", gpu: "NVIDIA L40S", flopxIds: ["L40S"], texelSkus: ["l40s"], latensModels: ["L40S"] },
] as const;

export function getSku(sku: SkuSymbol | number): SkuInfo {
  const found = typeof sku === "number" ? SKUS[sku] : SKUS.find((s) => s.symbol === sku);
  if (!found) throw new Error(`Unknown SKU: ${String(sku)}`);
  return found;
}

export const TEXEL_API = "https://texel.run/api/v1";
export const LATENS_BASE = "https://latens.trade";

export const TEXEL_MIN_MINUTES = 10;
export const TEXEL_MAX_MINUTES = 1440;
