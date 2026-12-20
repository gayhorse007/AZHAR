import { ADDRESSES } from "@azhar/sdk";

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
  ["CreditVault", process.env.NEXT_PUBLIC_CREDIT_VAULT || undefined],
];

export default function Docs() {
  return (
    <article className="max-w-3xl space-y-8 text-sm leading-6">
      <section className="space-y-2">
        <h1 className="text-xl font-semibold">How credits work</h1>
        <p>
          Four ERC-20 credits each track one GPU class: <b>AION</b> (H100), <b>KYRO</b> (H200), <b>ORBI</b> (A100) and{" "}
          <b>LUMA</b> (L40S). Each is backed by its own USDG reserve in the CreditVault.
        </p>
        <p>
          A credit is a <b>pro-rata claim</b> on that reserve, not a fixed number of GPU-hours. Redeeming{" "}
          <code>amount</code> credits pays <code>amount × reserve ÷ supply</code> USDG, minus the fee. If GPU prices
          rise, a credit buys fewer GPU-hours; if they fall, it buys more. The vault cannot become insolvent from price
          moves.
        </p>
        <p>
          The first mint of a SKU is priced at the FLOPX reference price (USD per GPU-hour), so one credit starts at
          about one GPU-hour. After that the oracle is never used for pricing.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Fees</h2>
        <p>
          Minting and redeeming at the vault each charge the fee (0.25% by default, capped onchain at 2%), rounded up.
          Fees accrue per SKU and are periodically seeded, by anyone, into protocol-owned Uniswap v3 liquidity that can
          never be withdrawn. Uniswap pools charge their own pool fee (0.05% by default).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Redeeming for GPU time</h2>
        <p>
          The protocol never rents, buys or resells GPUs. &ldquo;Redeem for GPU&rdquo; is two steps. First the vault pays the
          USDG to your own wallet, with the vendor recorded as an onchain label. Then your wallet pays Texel (via an
          x402 USDG authorization) or LATENS (a USDG transfer to the quoted recipient). Vendors credit the wallet that
          pays, which is why USDG never goes straight from the vault to a vendor.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Contracts (Robinhood Chain, 4663)</h2>
        <table className="w-full num">
          <tbody>
            {ROWS.map(([name, addr]) => (
              <tr key={name} className="border-t border-neutral-200 dark:border-neutral-800">
                <td className="py-1 pr-4">{name}</td>
                <td className="py-1 font-mono text-xs">
                  {addr ? (
                    <a className="underline" href={EXPLORER + addr} target="_blank" rel="noreferrer">
                      {addr}
                    </a>
                  ) : (
                    "not deployed"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Risks</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>The CreditVault and credit contracts are <b>unaudited</b>.</li>
          <li>Credits do not guarantee any number of GPU-hours. Their USDG value is fixed by the reserve; their GPU value floats.</li>
          <li>GPU vendors are independent offchain services. A vendor can be unavailable, change prices, or fail to provision after you pay it.</li>
          <li>FLOPX is a single-updater oracle and is used only to price the first mint of each credit.</li>
          <li>USDG is an issuer-controlled token. Freezes, pauses or upgrades by its issuer would affect the vault.</li>
          <li>Uniswap prices are set by traders and can differ from vault backing. Check the route hint before swapping.</li>
          <li>The owner can pause new mints and POL seeding, but cannot block redemptions or take reserves.</li>
        </ul>
      </section>
    </article>
  );
}
