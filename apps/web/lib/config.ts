import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { isAddress, type Address } from "viem";
import { ADDRESSES, robinhoodChain } from "@azhar/sdk";

const vaultEnv = process.env.NEXT_PUBLIC_CREDIT_VAULT;

/** Deployed CreditVault: NEXT_PUBLIC_CREDIT_VAULT at build time, else the mainnet deployment from the SDK. */
export const VAULT: Address | undefined = vaultEnv && isAddress(vaultEnv) ? (vaultEnv as Address) : ADDRESSES.creditVault;

export const RPC_URL = process.env.NEXT_PUBLIC_RH_RPC_URL || "https://rpc.mainnet.chain.robinhood.com";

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
