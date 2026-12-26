import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ADDRESSES } from "@azhar/sdk";
import { API_URL, VAULT } from "@/lib/config";
import { AddressLink } from "@/components/AddressLink";

export const metadata: Metadata = { title: "Docs" };

const EXPLORER = "https://robinhoodchain.blockscout.com/address/";

const ROWS: [string, string | undefined][] = [
  ["USDG", ADDRESSES.usdg],
  ["FLOPX oracle v1", ADDRESSES.flopxOracle],
  ["Uniswap v3 Factory", ADDRESSES.uniswapV3Factory],
  ["NonfungiblePositionManager", ADDRESSES.nonfungiblePositionManager],
  ["SwapRouter02", ADDRESSES.swapRouter02],
  ["QuoterV2", ADDRESSES.quoterV2],
  ["Texel Credits", ADDRESSES.texelCredits],
  ["LATENS Compute Escrow", ADDRESSES.latensEscrow],
  ["CreditVault", VAULT],
];

const AGENT_BASE = API_URL ?? "<AZHAR API URL>";

const AGENT_ENDPOINTS: [string, string, string][] = [
  ["GET", "/api/v1/vaults", "Live state of every credit"],
  ["GET", "/api/v1/quote", "action=mint|redeem|swap, sku, amount"],
  ["GET", "/api/v1/pol", "POL and Uniswap v3 positions"],
  ["GET", "/api/v1/gpu/offers", "provider=texel|latens, sku"],
  ["POST", "/api/v1/tx/mint", "Unsigned mint (+ USDG approval)"],
  ["POST", "/api/v1/tx/redeem", "Unsigned redeem to your wallet"],
  ["POST", "/api/v1/tx/swap", "Unsigned Uniswap v3 swap"],
  ["POST", "/api/v1/tx/pol", "Seed POL or collect fees"],
  ["POST", "/api/v1/gpu/rent", "Texel GPU, paid with x402"],
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="glass space-y-3 text-[15px] leading-7 text-ink/90">
      <h2 className="text-xl font-bold tracking-tight text-ink">{title}</h2>
      {children}
    </section>
  );
}

export default function Docs() {
  return (
    <article className="max-w-3xl">
      <div className="mb-10">
        <h1 className="page-title">Documentation</h1>
        <p className="page-sub">How credits are priced, what they cost, and how redeeming for GPU time works.</p>
      </div>

      <div className="relative isolate space-y-6">
        <div className="glow" />
        <Section title="How credits work">
          <p>
            Four ERC-20 credits each track one GPU class: <b>AION</b> (H100), <b>KYRO</b> (H200), <b>ORBI</b> (A100) and{" "}
            <b>LUMA</b> (L40S). Each is backed by its own USDG reserve in the CreditVault.
          </p>
          <p>
            A credit is a <b>pro-rata claim</b> on that reserve, not a fixed number of GPU-hours. Redeeming{" "}
            <code className="code">amount</code> credits pays <code className="code">amount × reserve ÷ supply</code> USDG,
            minus the fee. If GPU prices rise, a credit buys fewer GPU-hours; if they fall, it buys more. The vault cannot
            become insolvent from price moves.
          </p>
          <p>
            The first mint of a SKU is priced at the FLOPX reference price (USD per GPU-hour), so one credit starts at about
            one GPU-hour. While credits are in circulation the oracle is not used for pricing. If every circulating credit is
            redeemed, the next mint is priced at the reference price again.
          </p>
        </Section>

        <Section title="Fees">
          <p>
            Minting and redeeming at the vault each charge the fee (0.25% by default, capped onchain at 2%), rounded up. Fees
            accrue per SKU and are periodically seeded, by anyone, into protocol-owned Uniswap v3 liquidity that can never be
            withdrawn. Uniswap pools charge their own pool fee (0.05% by default).
          </p>
        </Section>

        <Section title="Redeeming for GPU time">
          <p>
            The protocol never rents, buys or resells GPUs. &ldquo;Redeem for GPU&rdquo; is two steps. First the vault pays the
            USDG to your own wallet, with the vendor recorded as an onchain label. Then your wallet pays Texel (via an x402
            USDG authorization) or LATENS (a USDG transfer to the quoted recipient). Vendors credit the wallet that pays,
            which is why USDG never goes straight from the vault to a vendor.
          </p>
        </Section>

        <section className="glass !p-0">
          <h2 className="px-6 pt-6 pb-4 text-xl font-bold tracking-tight">Contracts (Robinhood Chain, 4663)</h2>
          <div className="divide-y divide-ink/[0.07] border-t border-ink/[0.07]">
            {ROWS.map(([name, addr]) => (
              <div key={name} className="flex min-w-0 flex-col gap-1.5 px-6 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <span className="min-w-0 text-sm font-medium break-words">{name}</span>
                {addr ? (
                  <AddressLink address={addr} href={EXPLORER + addr} />
                ) : (
                  <span className="text-xs text-mute">not deployed</span>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="glass space-y-4 text-[15px] leading-7 text-ink/90">
          <h2 className="text-xl font-bold tracking-tight text-ink">Agents (x402 + MCP)</h2>
          <p>
            Agents can do everything this site does over HTTP. Reads and quotes are free. Transaction endpoints return
            unsigned calldata (<code className="code">{"{ chainId, to, data, value, approvalTx? }"}</code>) for the agent&apos;s
            own wallet to sign; the API never holds keys or funds. GPU rentals use Texel&apos;s own x402 challenge, paid in
            USDG straight to Texel Credits.
          </p>
          <div className="rounded-xl border border-ink/[0.07] bg-ink/[0.03] p-4 font-mono text-xs leading-6 break-all text-ink/85">
            <div>
              <span className="text-mute">Discovery </span>GET {AGENT_BASE}/.well-known/x402
            </div>
            <div>
              <span className="text-mute">MCP </span>POST {AGENT_BASE}/mcp
            </div>
          </div>
          <div className="divide-y divide-ink/[0.07] overflow-hidden rounded-xl border border-ink/[0.07]">
            {AGENT_ENDPOINTS.map(([method, path, what]) => (
              <div key={path} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:items-baseline sm:gap-4">
                <span className="w-44 shrink-0 font-mono text-xs text-ocean">
                  <span className="mr-1.5 font-semibold text-mute">{method}</span>
                  {path}
                </span>
                <span className="text-sm text-mute">{what}</span>
              </div>
            ))}
          </div>
          <p className="text-sm text-mute">
            x402 flow: <code className="code">POST /api/v1/gpu/rent</code> answers <code className="code">402</code> with{" "}
            <code className="code">PAYMENT-REQUIRED</code>. Check that <code className="code">payTo</code> is Texel Credits and
            the amount is within your cap, sign, then retry with <code className="code">PAYMENT-SIGNATURE</code>. The
            instance and SSH details come back with <code className="code">PAYMENT-RESPONSE</code>.
          </p>
        </section>

        <section className="rounded-2xl border border-amber-200/80 bg-amber-50/60 p-6 ring-1 ring-amber-900/5 backdrop-blur-xl">
          <h2 className="text-xl font-bold tracking-tight text-amber-950">Risks</h2>
          <ul className="mt-3 space-y-2.5 text-[15px] leading-6 text-amber-950/85">
            {[
              <>The CreditVault and credit contracts are <b>unaudited</b>.</>,
              "Credits do not guarantee any number of GPU-hours. Their USDG value is fixed by the reserve; their GPU value floats.",
              "GPU vendors are independent offchain services. A vendor can be unavailable, change prices, or fail to provision after you pay it.",
              "FLOPX is a single-updater oracle and is used only to price a mint when none of that credit is in circulation.",
              "USDG is an issuer-controlled token. Freezes, pauses or upgrades by its issuer would affect the vault.",
              "Uniswap prices are set by traders and can differ from vault backing. Check the route hint before swapping.",
              "The owner can pause new mints and POL seeding, but cannot block redemptions or take reserves.",
            ].map((r, i) => (
              <li key={i} className="flex gap-3">
                <span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-amber-500" />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </article>
  );
}
