import type { ReactNode } from "react";
import { ADDRESSES } from "@azhar/sdk";
import { VAULT } from "@/lib/config";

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
            one GPU-hour. After that the oracle is never used for pricing.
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
              <div key={name} className="flex flex-col gap-1 px-6 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <span className="text-sm font-medium">{name}</span>
                {addr ? (
                  <a
                    className="num font-mono text-xs break-all text-ocean transition hover:text-cobalt"
                    href={EXPLORER + addr}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {addr} <span aria-hidden>↗</span>
                  </a>
                ) : (
                  <span className="text-xs text-mute">not deployed</span>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-amber-200/80 bg-amber-50/60 p-6 ring-1 ring-amber-900/5 backdrop-blur-xl">
          <h2 className="text-xl font-bold tracking-tight text-amber-950">Risks</h2>
          <ul className="mt-3 space-y-2.5 text-[15px] leading-6 text-amber-950/85">
            {[
              <>The CreditVault and credit contracts are <b>unaudited</b>.</>,
              "Credits do not guarantee any number of GPU-hours. Their USDG value is fixed by the reserve; their GPU value floats.",
              "GPU vendors are independent offchain services. A vendor can be unavailable, change prices, or fail to provision after you pay it.",
              "FLOPX is a single-updater oracle and is used only to price the first mint of each credit.",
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
