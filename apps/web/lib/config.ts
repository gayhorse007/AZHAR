import { createConfig, http } from "wagmi";
import { coinbaseWallet, injected, walletConnect } from "wagmi/connectors";
import type { CreateConnectorFn } from "wagmi";
import { isAddress, type Address } from "viem";
import { ADDRESSES, robinhoodChain, setLatensApiBase, setTexelApiBase } from "@azhar/sdk";

const vaultEnv = process.env.NEXT_PUBLIC_CREDIT_VAULT;

/** Deployed CreditVault: NEXT_PUBLIC_CREDIT_VAULT at build time, else the mainnet deployment from the SDK. */
export const VAULT: Address | undefined = vaultEnv && isAddress(vaultEnv) ? (vaultEnv as Address) : ADDRESSES.creditVault;

const tokenEnv = process.env.NEXT_PUBLIC_AZHAR_TOKEN?.trim();

/** $AZHAR token: NEXT_PUBLIC_AZHAR_TOKEN at build time, else this address. The only place it is set. */
export const AZHAR_TOKEN: Address =
  tokenEnv && isAddress(tokenEnv) ? tokenEnv : "0xC40bc2D7201fef22f7bE5bD1e06F08F205ceC80A";
export const AZHAR_TOKEN_URL = `https://robinhoodchain.blockscout.com/token/${AZHAR_TOKEN}`;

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
 * Optional stateless API (apps/api). When set, Texel and LATENS calls go through `${API_URL}/api/texel/...` and
 * `${API_URL}/api/latens/...`, which add the CORS headers both vendors lack. Payments are still verified and signed
 * here, in the browser wallet. Unset: Texel is called directly (blocked by CORS in browsers; the page then points to
 * the SDK and MCP) and the LATENS option is disabled.
 */
export const API_URL = parseApiUrl(process.env.NEXT_PUBLIC_API_URL);
setTexelApiBase(API_URL ? `${API_URL}/api/texel` : undefined);
setLatensApiBase(API_URL ? `${API_URL}/api/latens` : undefined);

/**
 * Attesta verification pills on GPU spends. Off unless NEXT_PUBLIC_ATTESTA_VERIFIER_ENABLED is exactly "true"; also needs
 * API_URL, because verdicts are read through the AZHAR API.
 */
export const ATTESTA_ENABLED = process.env.NEXT_PUBLIC_ATTESTA_VERIFIER_ENABLED === "true" && Boolean(API_URL);

const marketEnv = Number(process.env.NEXT_PUBLIC_ATTESTA_MARKET_ID || NaN);
/** AZHAR's marketplace id on AttestaRegistry. Unset until one is assigned: no verdict can then be tied to a GPU spend. */
export const ATTESTA_MARKET_ID = Number.isInteger(marketEnv) && marketEnv > 0 && marketEnv < 2 ** 32 ? marketEnv : undefined;

/** WalletConnect Cloud project id (public). Unset: the WalletConnect option is hidden. */
export const WALLETCONNECT_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() || undefined;

const SITE_URL = typeof window !== "undefined" ? window.location.origin : "https://www.azhar.trade";
const APP_NAME = "AZHAR";
const APP_ICON = "https://www.azhar.trade/icon.svg";

const connectors: CreateConnectorFn[] = [injected()];
if (WALLETCONNECT_PROJECT_ID) {
  connectors.push(
    walletConnect({
      projectId: WALLETCONNECT_PROJECT_ID,
      showQrModal: true,
      metadata: {
        name: APP_NAME,
        description: "The AMM for GPU compute on Robinhood Chain",
        url: SITE_URL,
        icons: [APP_ICON],
      },
      // No analytics beacons to WalletConnect's pulse endpoint; the relay itself is unaffected.
      telemetryEnabled: false,
    }),
  );
}
connectors.push(coinbaseWallet({ appName: APP_NAME, appLogoUrl: APP_ICON, preference: { options: "all" } }));

export const wagmiConfig = createConfig({
  chains: [robinhoodChain],
  // EIP-6963: every installed extension announces itself and gets its own entry in the wallet picker.
  multiInjectedProviderDiscovery: true,
  connectors,
  transports: { [robinhoodChain.id]: http(RPC_URL) },
  ssr: false,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
