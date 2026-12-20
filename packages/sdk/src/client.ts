import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { ADDRESSES, robinhoodChain } from "./constants.js";

export interface SdkConfig {
  /** Deployed CreditVault address. Required for vault reads and builders. */
  vault?: Address;
  /** RPC URL. Defaults to the public Robinhood Chain RPC. */
  rpcUrl?: string;
  /** Bring your own viem public client (overrides rpcUrl). */
  publicClient?: PublicClient;
}

export interface ResolvedConfig {
  vault: Address;
  client: PublicClient;
}

export function resolveConfig(config: SdkConfig = {}): ResolvedConfig {
  const vault = config.vault ?? ADDRESSES.creditVault;
  if (!vault) {
    throw new Error(
      "CreditVault address is not configured. Pass `vault` (see contracts/deployments/4663.json after deployment).",
    );
  }
  const client =
    config.publicClient ??
    (createPublicClient({ chain: robinhoodChain, transport: http(config.rpcUrl) }) as PublicClient);
  return { vault, client };
}

export function requireVault(config: SdkConfig = {}): Address {
  const vault = config.vault ?? ADDRESSES.creditVault;
  if (!vault) throw new Error("CreditVault address is not configured. Pass `vault`.");
  return vault;
}
