import type { Address } from "viem";
import { creditVaultAbi } from "./abi/creditVault.js";
import { erc20Abi, quoterV2Abi, uniswapV3PoolAbi } from "./abi/external.js";
import { ADDRESSES, getSku, type SkuSymbol } from "./constants.js";
import { resolveConfig, type SdkConfig } from "./client.js";

export type SkuInput = SkuSymbol | number;

export interface VaultState {
  sku: SkuSymbol;
  credit: Address;
  /** USDG reserve (6 decimals). */
  reserve: bigint;
  /** Credit total supply (18 decimals). */
  supply: bigint;
  /** USDG backing per whole credit (6 decimals). */
  backingPerCredit: bigint;
  /** Accrued POL fees (6 decimals). */
  polAccrued: bigint;
  /** USDG-equivalent deployed into the POL position (6 decimals). */
  polDeployed: bigint;
  polThreshold: bigint;
  polTokenId: bigint;
  pool: Address;
  poolFee: number;
  tickLower: number;
  tickUpper: number;
  feeBps: number;
  paused: boolean;
  reference: ReferencePrice;
  /** GPU-hours per whole credit (18 decimals), 0 if no reference price. */
  impliedHours: bigint;
  uniswap: UniswapPoolState | null;
}

export interface ReferencePrice {
  /** USD per GPU-hour (6 decimals). 0 if the oracle call fails. */
  price: bigint;
  /** Unix seconds. */
  updatedAt: number;
  fresh: boolean;
}

export interface UniswapPoolState {
  address: Address;
  sqrtPriceX96: bigint;
  liquidity: bigint;
  /** USDG (6 dec) per whole credit implied by the pool price. */
  priceUsdgPerCredit: bigint;
  /** USDG balance held by the pool (6 decimals). */
  usdgDepth: bigint;
  /** Credit balance held by the pool (18 decimals). */
  creditDepth: bigint;
}

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const Q96 = 1n << 96n;

/** USDG (6 dec) per 1e18 credit units implied by a pool sqrt price. */
export function poolPriceUsdgPerCredit(sqrtPriceX96: bigint, creditIsToken0: boolean): bigint {
  if (sqrtPriceX96 === 0n) return 0n;
  if (creditIsToken0) {
    // price = token1/token0 = usdg/credit (raw)
    return (((10n ** 18n * sqrtPriceX96) / Q96) * sqrtPriceX96) / Q96;
  }
  // price = credit/usdg (raw); usdg per credit = 1 / price
  return (((10n ** 18n * Q96) / sqrtPriceX96) * Q96) / sqrtPriceX96;
}

export async function getVaultState(sku: SkuInput, config: SdkConfig = {}): Promise<VaultState> {
  const { vault, client } = resolveConfig(config);
  const info = getSku(sku);
  const i = info.index;
  const base = { address: vault, abi: creditVaultAbi } as const;

  const [credit, reserve, polAccrued, poolCfg, polTokenId, feeBps, paused, backing, ref, impliedHours] =
    await Promise.all([
      client.readContract({ ...base, functionName: "credit", args: [i] }),
      client.readContract({ ...base, functionName: "reserve", args: [i] }),
      client.readContract({ ...base, functionName: "polAccrued", args: [i] }),
      client.readContract({ ...base, functionName: "pool", args: [i] }),
      client.readContract({ ...base, functionName: "polTokenId", args: [i] }),
      client.readContract({ ...base, functionName: "feeBps" }),
      client.readContract({ ...base, functionName: "paused" }),
      client.readContract({ ...base, functionName: "backingPerCredit", args: [i] }),
      client.readContract({ ...base, functionName: "referencePrice", args: [i] }),
      client.readContract({ ...base, functionName: "impliedHours", args: [i] }),
    ]);

  const supply = await client.readContract({ address: credit, abi: erc20Abi, functionName: "totalSupply" });
  const [poolAddr, poolFee, tickLower, tickUpper, threshold, deployed] = poolCfg;

  let uniswap: UniswapPoolState | null = null;
  if (poolAddr !== ZERO) {
    const [slot0, liquidity, usdgDepth, creditDepth] = await Promise.all([
      client.readContract({ address: poolAddr, abi: uniswapV3PoolAbi, functionName: "slot0" }),
      client.readContract({ address: poolAddr, abi: uniswapV3PoolAbi, functionName: "liquidity" }),
      client.readContract({ address: ADDRESSES.usdg, abi: erc20Abi, functionName: "balanceOf", args: [poolAddr] }),
      client.readContract({ address: credit, abi: erc20Abi, functionName: "balanceOf", args: [poolAddr] }),
    ]);
    const creditIsToken0 = credit.toLowerCase() < ADDRESSES.usdg.toLowerCase();
    uniswap = {
      address: poolAddr,
      sqrtPriceX96: slot0[0],
      liquidity,
      priceUsdgPerCredit: poolPriceUsdgPerCredit(slot0[0], creditIsToken0),
      usdgDepth,
      creditDepth,
    };
  }

  return {
    sku: info.symbol,
    credit,
    reserve,
    supply,
    backingPerCredit: backing,
    polAccrued,
    polDeployed: deployed,
    polThreshold: threshold,
    polTokenId,
    pool: poolAddr,
    poolFee: Number(poolFee),
    tickLower: Number(tickLower),
    tickUpper: Number(tickUpper),
    feeBps: Number(feeBps),
    paused,
    reference: { price: ref[0], updatedAt: Number(ref[1]), fresh: ref[2] },
    impliedHours,
    uniswap,
  };
}

/** FLOPX reference price for a SKU as seen by the vault (configured FLOPX id, staleness limit). */
export async function getReferencePrice(sku: SkuInput, config: SdkConfig = {}): Promise<ReferencePrice> {
  const { vault, client } = resolveConfig(config);
  const r = await client.readContract({
    address: vault,
    abi: creditVaultAbi,
    functionName: "referencePrice",
    args: [getSku(sku).index],
  });
  return { price: r[0], updatedAt: Number(r[1]), fresh: r[2] };
}

export type Route = "vault" | "uniswap";

export interface MintQuote {
  usdgIn: bigint;
  vault: { shares: bigint; fee: bigint };
  /** Credits out from Uniswap v3 for the same USDG, or null if no pool/liquidity. */
  uniswap: { shares: bigint; fee: number } | null;
  best: Route;
}

export interface RedeemQuote {
  shares: bigint;
  vault: { usdgOut: bigint; fee: bigint };
  uniswap: { usdgOut: bigint; fee: number } | null;
  best: Route;
}

async function quoteUniswap(
  config: SdkConfig,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  fee: number,
): Promise<bigint | null> {
  const { client } = resolveConfig(config);
  if (amountIn === 0n) return null;
  try {
    const { result } = await client.simulateContract({
      address: ADDRESSES.quoterV2,
      abi: quoterV2Abi,
      functionName: "quoteExactInputSingle",
      args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
    });
    return result[0];
  } catch {
    return null;
  }
}

/** Compare minting at the vault against buying on Uniswap v3 with the same USDG. */
export async function quoteMint(sku: SkuInput, usdgIn: bigint, config: SdkConfig = {}): Promise<MintQuote> {
  const { vault, client } = resolveConfig(config);
  const i = getSku(sku).index;
  const [preview, credit, poolCfg] = await Promise.all([
    client.readContract({ address: vault, abi: creditVaultAbi, functionName: "previewMint", args: [i, usdgIn] }),
    client.readContract({ address: vault, abi: creditVaultAbi, functionName: "credit", args: [i] }),
    client.readContract({ address: vault, abi: creditVaultAbi, functionName: "pool", args: [i] }),
  ]);
  const fee = Number(poolCfg[1]);
  const uni = await quoteUniswap(config, ADDRESSES.usdg, credit, usdgIn, fee);
  const vaultShares = preview[0];
  return {
    usdgIn,
    vault: { shares: vaultShares, fee: preview[1] },
    uniswap: uni === null ? null : { shares: uni, fee },
    best: uni !== null && uni > vaultShares ? "uniswap" : "vault",
  };
}

/** Compare redeeming at the vault against selling on Uniswap v3. */
export async function quoteRedeem(sku: SkuInput, shares: bigint, config: SdkConfig = {}): Promise<RedeemQuote> {
  const { vault, client } = resolveConfig(config);
  const i = getSku(sku).index;
  const [preview, credit, poolCfg] = await Promise.all([
    client.readContract({ address: vault, abi: creditVaultAbi, functionName: "previewRedeem", args: [i, shares] }),
    client.readContract({ address: vault, abi: creditVaultAbi, functionName: "credit", args: [i] }),
    client.readContract({ address: vault, abi: creditVaultAbi, functionName: "pool", args: [i] }),
  ]);
  const fee = Number(poolCfg[1]);
  const uni = await quoteUniswap(config, credit, ADDRESSES.usdg, shares, fee);
  return {
    shares,
    vault: { usdgOut: preview[0], fee: preview[1] },
    uniswap: uni === null ? null : { usdgOut: uni, fee },
    best: uni !== null && uni > preview[0] ? "uniswap" : "vault",
  };
}

/** Apply a slippage tolerance (in bps) to an expected output. */
export function withSlippage(amount: bigint, slippageBps: number): bigint {
  if (slippageBps < 0 || slippageBps > 10_000) throw new Error("slippageBps out of range");
  return (amount * BigInt(10_000 - slippageBps)) / 10_000n;
}
