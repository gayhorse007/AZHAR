import { encodeFunctionData, keccak256, toHex, type Address, type Hex } from "viem";
import { creditVaultAbi } from "./abi/creditVault.js";
import { erc20Abi, swapRouter02Abi } from "./abi/external.js";
import { ADDRESSES, CHAIN_ID, getSku } from "./constants.js";
import { requireVault, type SdkConfig } from "./client.js";
import type { SkuInput } from "./vault.js";

/** An unsigned transaction. Sign and send it with any wallet on chain 4663. */
export interface UnsignedTx {
  chainId: typeof CHAIN_ID;
  to: Address;
  data: Hex;
  value: bigint;
  /** Human-readable summary for confirmation prompts. */
  description: string;
}

function tx(to: Address, data: Hex, description: string): UnsignedTx {
  return { chainId: CHAIN_ID, to, data, value: 0n, description };
}

/** Approve the vault (or another spender) to pull USDG. */
export function buildApproveUsdg(amount: bigint, config: SdkConfig & { spender?: Address } = {}): UnsignedTx {
  const spender = config.spender ?? requireVault(config);
  return tx(
    ADDRESSES.usdg,
    encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
    `Approve ${spender} to spend ${amount} USDG base units`,
  );
}

export function buildMint(
  args: { sku: SkuInput; usdgIn: bigint; minSharesOut: bigint; to: Address },
  config: SdkConfig = {},
): UnsignedTx {
  const vault = requireVault(config);
  const sku = getSku(args.sku);
  return tx(
    vault,
    encodeFunctionData({
      abi: creditVaultAbi,
      functionName: "mint",
      args: [sku.index, args.usdgIn, args.minSharesOut, args.to],
    }),
    `Mint ${sku.symbol} with ${args.usdgIn} USDG base units (min ${args.minSharesOut} credits)`,
  );
}

/** Approve a spender (e.g. SwapRouter02) to move credits. The vault itself needs no approval to redeem. */
export function buildApproveCredit(args: { credit: Address; spender: Address; amount: bigint }): UnsignedTx {
  return tx(
    args.credit,
    encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [args.spender, args.amount] }),
    `Approve ${args.spender} to spend ${args.amount} credit units`,
  );
}

export function buildRedeemUsdg(
  args: { sku: SkuInput; shares: bigint; minUsdgOut: bigint; to: Address },
  config: SdkConfig = {},
): UnsignedTx {
  const vault = requireVault(config);
  const sku = getSku(args.sku);
  return tx(
    vault,
    encodeFunctionData({
      abi: creditVaultAbi,
      functionName: "redeemUsdg",
      args: [sku.index, args.shares, args.minUsdgOut, args.to],
    }),
    `Redeem ${args.shares} ${sku.symbol} units for at least ${args.minUsdgOut} USDG base units`,
  );
}

/** A deterministic bytes32 order reference for `redeemToVendor` (hash of a client-side label). */
export function orderRef(label: string): Hex {
  return keccak256(toHex(label));
}

/** A new order reference that is never reused: it doubles as the rental's job id on verifiers such as Attesta. */
export function newOrderRef(prefix: string): Hex {
  return orderRef(`${prefix}:${crypto.randomUUID()}`);
}

/**
 * Redeem credits to fund a vendor rental. USDG is paid to the sender's own wallet; `vendor` is an onchain
 * accounting label. The wallet must then pay Texel (x402) or LATENS itself.
 */
export function buildRedeemToVendor(
  args: { sku: SkuInput; shares: bigint; minUsdgOut: bigint; vendor: Address; orderRef: Hex },
  config: SdkConfig = {},
): UnsignedTx {
  const vault = requireVault(config);
  const sku = getSku(args.sku);
  return tx(
    vault,
    encodeFunctionData({
      abi: creditVaultAbi,
      functionName: "redeemToVendor",
      args: [sku.index, args.shares, args.minUsdgOut, args.vendor, args.orderRef],
    }),
    `Redeem ${args.shares} ${sku.symbol} units to your wallet for a ${args.vendor} rental`,
  );
}

export function buildSeedPol(args: { sku: SkuInput }, config: SdkConfig = {}): UnsignedTx {
  const vault = requireVault(config);
  const sku = getSku(args.sku);
  return tx(
    vault,
    encodeFunctionData({ abi: creditVaultAbi, functionName: "seedPol", args: [sku.index] }),
    `Seed protocol-owned liquidity for ${sku.symbol}`,
  );
}

export function buildCollectPolFees(args: { sku: SkuInput }, config: SdkConfig = {}): UnsignedTx {
  const vault = requireVault(config);
  const sku = getSku(args.sku);
  return tx(
    vault,
    encodeFunctionData({ abi: creditVaultAbi, functionName: "collectPolFees", args: [sku.index] }),
    `Collect POL trading fees for ${sku.symbol}`,
  );
}

/** Single-pool exact-input swap on Uniswap v3 SwapRouter02 (approve tokenIn to the router first). */
export function buildSwap(args: {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  amountIn: bigint;
  amountOutMinimum: bigint;
  recipient: Address;
}): UnsignedTx {
  if (args.amountOutMinimum === 0n) throw new Error("amountOutMinimum must be > 0 (slippage protection)");
  return tx(
    ADDRESSES.swapRouter02,
    encodeFunctionData({
      abi: swapRouter02Abi,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn: args.tokenIn,
          tokenOut: args.tokenOut,
          fee: args.fee,
          recipient: args.recipient,
          amountIn: args.amountIn,
          amountOutMinimum: args.amountOutMinimum,
          sqrtPriceLimitX96: 0n,
        },
      ],
    }),
    `Swap ${args.amountIn} of ${args.tokenIn} for at least ${args.amountOutMinimum} of ${args.tokenOut}`,
  );
}

/** Plain USDG transfer to the Texel Credits contract; Texel credits the paying wallet. */
export function topUpTexelCredits(amount: bigint): UnsignedTx {
  return tx(
    ADDRESSES.usdg,
    encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [ADDRESSES.texelCredits, amount] }),
    `Transfer ${amount} USDG base units to Texel Credits (credits the sending wallet)`,
  );
}
