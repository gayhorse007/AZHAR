import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { isAddress, type Address } from "viem";
import { ADDRESSES, robinhoodChain, setTexelApiBase } from "@azhar/sdk";

const vaultEnv = process.env.NEXT_PUBLIC_CREDIT_VAULT;

/** Deployed CreditVault: NEXT_PUBLIC_CREDIT_VAULT at build time, else the mainnet deployment from the SDK. */
export const VAULT: Address | undefined = vaultEnv && isAddress(vaultEnv) ? (vaultEnv as Address) : ADDRESSES.creditVault;

export const RPC_URL = process.env.NEXT_PUBLIC_RH_RPC_URL || "https://rpc.mainnet.chain.robinhood.com";

function parseApiUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return value.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/**
 * Optional stateless API (apps/api). When set, Texel calls go through `${API_URL}/api/texel/...`, which adds the
 * CORS headers Texel lacks; x402 payments are still verified and signed here, in the browser wallet.
 * Unset: Texel is called directly (blocked by CORS in browsers; the page then points to the SDK and MCP).
 */
export const API_URL = parseApiUrl(process.env.NEXT_PUBLIC_API_URL);
setTexelApiBase(API_URL ? `${API_URL}/api/texel` : undefined);

export const wagmiConfig = createConfig({
  chains: [robinhoodChain],
  connectors: [injected()],
  transports: { [robinhoodChain.id]: http(RPC_URL) },
  ssr: false,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
