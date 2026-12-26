"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, useWalletClient } from "wagmi";
import { parseUnits, type Address, type Hex } from "viem";
import {
  ADDRESSES,
  TEXEL_MAX_MINUTES,
  TEXEL_MIN_MINUTES,
  buildRedeemToVendor,
  formatSshCommand,
  generateSshKeypair,
  getSku,
  getTexelInstance,
  launchTexelGpu,
  listLatensOffersForSku,
  listTexelGpusForSku,
  newOrderRef,
  quoteRedeem,
  redeemForLatens,
  terminateTexelInstance,
  texelX402RatePerHour,
  withSlippage,
  type SkuSymbol,
  type TexelInstance,
  type X402Signer,
} from "@azhar/sdk";
import { PageHeader, SkuSelect, Stat, StatusLine } from "@/components/Shell";
import { useSdkConfig, useSendUnsigned, useVaultStates } from "@/lib/hooks";
import { API_URL } from "@/lib/config";
import { credits, usd } from "@/lib/format";
import { parseLatensOffers } from "@/lib/latens";

const MINUTES_RANGE = `${TEXEL_MIN_MINUTES}–${TEXEL_MAX_MINUTES}`;

/** Whole number within the limits; anything unreadable becomes the minimum. */
function clampInt(text: string, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(Number(text)) || min));
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function RedeemForGpu() {
  const [sku, setSku] = useState<SkuSymbol>("AION");
  const [vendor, setVendor] = useState<"texel" | "latens">("texel");
  const [gpu, setGpu] = useState("");
  // Kept as typed; the value used is clamped, and the box shows it once you leave the field.
  const [minutesText, setMinutesText] = useState("60");
  const minutes = clampInt(minutesText, TEXEL_MIN_MINUTES, TEXEL_MAX_MINUTES);
  const [sshKey, setSshKey] = useState("");
  const [privateKey, setPrivateKey] = useState<string | null>(null);
  // What the user typed; null follows the suggestion for the current choice.
  const [creditsEdit, setCreditsEdit] = useState<string | null>(null);
  const [capEdit, setCapEdit] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [redeemTx, setRedeemTx] = useState<Hex | null>(null);
  // Kept in memory only: the instance id is a read capability.
  const [instanceId, setInstanceId] = useState<string | null>(null);
  const [instance, setInstance] = useState<TexelInstance | null>(null);
  const [latensModel, setLatensModel] = useState("");
  const [latensOfferId, setLatensOfferId] = useState<string | undefined>(undefined);
  const [latensHoursText, setLatensHoursText] = useState("1");
  const latensHours = clampInt(latensHoursText, 1, Number.MAX_SAFE_INTEGER);

  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const cfg = useSdkConfig();
  const send = useSendUnsigned();
  const states = useVaultStates();
  const info = getSku(sku);
  const state = states.data?.[info.index];
  // With nothing minted, previewRedeem divides by the virtual shares only and returns meaningless amounts.
  const noSupply = !!state && (state.supply === 0n || state.reserve === 0n);

  const texel = useQuery({ queryKey: ["texel", sku], queryFn: () => listTexelGpusForSku(sku), refetchInterval: 60_000, retry: 1 });
  const latens = useQuery({
    queryKey: ["latens", sku],
    enabled: vendor === "latens",
    queryFn: () => listLatensOffersForSku(sku, { limit: 10, available_only: true }),
  });

  useEffect(() => {
    const first = texel.data?.find((g) => g.open);
    if (first && !texel.data?.some((g) => g.id === gpu)) setGpu(first.id);
  }, [texel.data, gpu]);
  useEffect(() => {
    setLatensModel(info.latensModels[0] ?? "");
    setLatensOfferId(undefined);
  }, [info]);
  const latensOffers = useMemo(() => parseLatensOffers(latens.data), [latens.data]);

  const selected = texel.data?.find((g) => g.id === gpu);
  const estUsdg = useMemo(() => {
    if (vendor === "texel") return selected ? (texelX402RatePerHour(selected.rateCreditsPerHour) * BigInt(minutes)) / 60n : 0n;
    // The chosen offer, or the cheapest open one for the model when none is chosen (rows are sorted by price).
    const offer = latensOffers.find((o) => (latensOfferId ? o.id === latensOfferId : o.available && o.model === latensModel));
    return offer ? BigInt(Math.ceil(offer.pricePerHourUsd * latensHours * 1e6)) : 0n;
  }, [selected, minutes, vendor, latensOffers, latensOfferId, latensModel, latensHours]);

  // Suggest enough credits to cover the estimate after the redemption fee (+2% buffer), and a cap 5% above it.
  const suggested = useMemo(() => {
    if (!state || estUsdg === 0n || state.backingPerCredit === 0n) return { credits: "", cap: "" };
    const gross = (estUsdg * 10_000n * 102n) / (BigInt(10_000 - state.feeBps) * 100n);
    const shares = (gross * 10n ** 18n) / state.backingPerCredit + 1n;
    return { credits: (Number(shares) / 1e18).toFixed(6), cap: ((Number(estUsdg) * 1.05) / 1e6).toFixed(2) };
  }, [estUsdg, state]);
  const creditsIn = creditsEdit ?? suggested.credits;
  const capUsdg = capEdit ?? suggested.cap;
  // Typed amounts belong to one choice of GPU and duration. Refreshed prices or vault data never replace them.
  useEffect(() => {
    setCreditsEdit(null);
    setCapEdit(null);
  }, [sku, vendor, gpu, minutes, latensOfferId, latensModel, latensHours]);

  const shares = (() => {
    try {
      return creditsIn ? parseUnits(creditsIn, 18) : 0n;
    } catch {
      return 0n;
    }
  })();
  // The contract preview extrapolates past the reserve, but such a redemption always reverts.
  const exceedsSupply = !!state && !noSupply && shares > state.supply;
  const preview = useQuery({
    queryKey: ["gpu-redeem", sku, shares.toString()],
    enabled: !!cfg && shares > 0n && !noSupply && !exceedsSupply,
    queryFn: () => quoteRedeem(sku, shares, cfg!),
  });

  const signer: X402Signer | null =
    walletClient && address
      ? {
          address,
          signTypedData: (m) =>
            // x402 builds standard EIP-712 typed data; viem's generic typing cannot infer it here.
            walletClient.signTypedData({ account: address, ...m } as never),
        }
      : null;

  async function step1() {
    if (!cfg || !preview.data || exceedsSupply) return;
    try {
      setStatus("Redeeming credits to your wallet…");
      const vendorAddr = vendor === "texel" ? ADDRESSES.texelCredits : ADDRESSES.latensEscrow;
      const h = await send(
        buildRedeemToVendor(
          { sku, shares, minUsdgOut: withSlippage(preview.data.vault.usdgOut, 50), vendor: vendorAddr, orderRef: newOrderRef(`${vendor}:${gpu || latensModel}`) },
          cfg,
        ),
      );
      setRedeemTx(h);
      setStatus("USDG is in your wallet. Continue with step 2.");
    } catch (e) {
      setStatus(`Failed: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }

  async function step2Texel() {
    if (!signer) return;
    try {
      setStatus("Requesting a Texel quote and signing the x402 payment in your wallet…");
      const res = await launchTexelGpu({
        signer,
        request: { gpu, minutes, sshKey },
        maxUsdg: parseUnits(capUsdg || "0", 6),
      });
      if (res.error || !res.instance) {
        setStatus(`Texel: ${res.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setInstance(res.instance);
      if (typeof res.instance.id === "string") setInstanceId(res.instance.id);
      setStatus(`Paid ${usd(res.paid, 4)} USDG. Waiting for SSH…`);
    } catch (e) {
      setStatus(`Failed: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }

  async function step2Latens() {
    if (!address) return;
    try {
      setStatus("Requesting a LATENS quote…");
      const res = await redeemForLatens({
        wallet: address as Address,
        executor: { sendTx: send, waitForTx: async () => {} },
        request: {
          ...(latensOfferId ? { offerId: latensOfferId } : {}),
          gpuModel: latensModel,
          gpuCount: 1,
          durationHours: latensHours,
          paymentAsset: "USDG",
          sshPublicKey: sshKey,
          maxSpendUsd: Number(capUsdg || "0"),
        },
      });
      setStatus(`LATENS responded HTTP ${res.status}. ${res.paymentTx ? `Payment tx ${res.paymentTx}` : ""}`);
      setInstance((res.result as TexelInstance) ?? null);
    } catch (e) {
      setStatus(`Failed: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }

  useEffect(() => {
    if (!instanceId) return;
    const t = setInterval(async () => {
      try {
        setInstance(await getTexelInstance(instanceId));
      } catch {
        /* keep polling */
      }
    }, 10_000);
    return () => clearInterval(t);
  }, [instanceId]);

  const sshCmd = formatSshCommand(instance?.ssh);
  const jupyter = instance && typeof instance.jupyter === "string" && /^https:\/\//i.test(instance.jupyter) ? instance.jupyter : null;

  return (
    <div>
      <PageHeader title="Redeem for live GPU">
        Step 1 redeems credits and pays USDG to <b className="text-ink">your</b> wallet. Step 2 is your wallet paying the
        vendor directly. The protocol never rents or resells GPUs.
      </PageHeader>

      <div className="relative isolate space-y-6">
        <div className="glow" />

        <div className="glass space-y-7">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-4">
              <label className="w-52 space-y-1.5">
                <span className="label">Credit</span>
                <SkuSelect value={sku} onChange={(v) => setSku(v as SkuSymbol)} />
              </label>
              <div className="space-y-1.5">
                <span className="label block">Vendor</span>
                <div className="seg" role="group" aria-label="Vendor">
                  <button className="seg-btn" aria-pressed={vendor === "texel"} onClick={() => setVendor("texel")}>
                    Texel · x402
                  </button>
                  <button
                    className="seg-btn disabled:cursor-not-allowed disabled:opacity-50"
                    aria-pressed={vendor === "latens"}
                    disabled={!API_URL}
                    title={API_URL ? undefined : "LATENS needs the AZHAR API (NEXT_PUBLIC_API_URL): it sends no CORS headers"}
                    onClick={() => setVendor("latens")}
                  >
                    LATENS{!API_URL && <span className="ml-1.5 text-[10px] font-semibold">Coming soon</span>}
                  </button>
                </div>
              </div>
            </div>
            <div className="text-right">
              <div className="label">Backing / credit</div>
              <div className="num display text-2xl font-bold">{state ? `$${usd(state.backingPerCredit, 4)}` : "—"}</div>
            </div>
          </div>

          {vendor === "texel" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold tracking-tight">Texel GPUs for {sku}</h2>
                  <p className="text-xs text-mute">x402 rentals pay the listed rate less 30%. The live 402 quote is authoritative.</p>
                </div>
                <label className="space-y-1.5">
                  <span className="label block">Duration (min)</span>
                  <input
                    className="input num w-28 py-1.5"
                    placeholder={MINUTES_RANGE}
                    aria-describedby="duration-help"
                    type="number"
                    min={TEXEL_MIN_MINUTES}
                    max={TEXEL_MAX_MINUTES}
                    value={minutesText}
                    onChange={(e) => setMinutesText(e.target.value)}
                    onBlur={() => setMinutesText(String(minutes))}
                  />
                  <span id="duration-help" className="block text-[11px] text-mute">{MINUTES_RANGE}</span>
                </label>
              </div>

              {texel.error &&
                (API_URL ? (
                  <Callout>
                    Could not reach Texel through the API at <code className="code">{API_URL}</code> ({texel.error.message}).
                    Check that the API is running and lists this site in <code className="code">CORS_ALLOWED_ORIGINS</code>.
                    Step 1 still works here.
                  </Callout>
                ) : (
                  <Callout>
                    Could not reach Texel from this page ({texel.error.message}). Texel&apos;s API does not send CORS
                    headers, so browsers block direct calls. Step 1 still works here; complete step 2 with the SDK (
                    <code className="code">redeemForTexel</code>) or the MCP server (<code className="code">launch_texel_gpu</code>),
                    which run outside the browser, or set <code className="code">NEXT_PUBLIC_API_URL</code> to an AZHAR API
                    deployment.
                  </Callout>
                ))}

              {texel.isLoading && (
                <div className="space-y-2">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="skeleton h-16 rounded-xl" />
                  ))}
                </div>
              )}

              <div className="grid gap-2.5" role="radiogroup" aria-label="Texel GPU">
                {texel.data?.map((g) => {
                  const rate = texelX402RatePerHour(g.rateCreditsPerHour);
                  const cost = (rate * BigInt(minutes)) / 60n;
                  return (
                    <OfferRow
                      key={g.id}
                      active={gpu === g.id}
                      available={g.open}
                      onSelect={() => setGpu(g.id)}
                      name={g.name}
                      specs={`${g.id} · ${g.vramGb} GB`}
                      rate={`$${usd(rate, 2)}/h`}
                      costLabel={`${minutes} min`}
                      cost={`$${usd(cost, 2)}`}
                    />
                  );
                })}
              </div>
              <div className="num text-sm text-mute">
                Estimated cost <span className="font-semibold text-ink">${usd(estUsdg, 4)} USDG</span> (the live 402 quote is
                authoritative)
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <h2 className="text-lg font-bold tracking-tight">LATENS offers for {sku}</h2>
              {latens.isError ? (
                <Callout>Could not load LATENS offers ({latens.error.message}).</Callout>
              ) : latens.isLoading ? (
                <div className="skeleton h-32 rounded-xl" />
              ) : latensOffers.length === 0 ? (
                <div className="rounded-xl border border-ink/10 bg-white/60 px-4 py-6 text-center text-sm text-mute">
                  No LATENS offers for {sku} right now. Try another credit or check back later.
                </div>
              ) : (
                <div className="grid gap-2.5" role="radiogroup" aria-label="LATENS offer">
                  {latensOffers.map((o) => (
                    <OfferRow
                      key={o.id}
                      active={latensOfferId === o.id}
                      available={o.available}
                      onSelect={() => {
                        setLatensOfferId(o.id);
                        if (info.latensModels.includes(o.model)) setLatensModel(o.model);
                      }}
                      name={o.name}
                      specs={[o.gpuCount > 1 ? `${o.gpuCount}×` : null, o.vramGb ? `${o.vramGb} GB` : null, o.source, o.region]
                        .filter(Boolean)
                        .join(" · ")}
                      rate={`$${o.pricePerHourUsd.toFixed(2)}/h`}
                      costLabel={`${latensHours} h`}
                      cost={`$${(o.pricePerHourUsd * latensHours).toFixed(2)}`}
                    />
                  ))}
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1.5">
                  <span className="label">Model</span>
                  <select
                    className="input"
                    value={latensModel}
                    onChange={(e) => {
                      setLatensModel(e.target.value);
                      setLatensOfferId(undefined);
                    }}
                  >
                    {info.latensModels.map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1.5">
                  <span className="label">Duration (hours)</span>
                  <input
                    className="input num"
                    type="number"
                    min={1}
                    value={latensHoursText}
                    onChange={(e) => setLatensHoursText(e.target.value)}
                    onBlur={() => setLatensHoursText(String(latensHours))}
                  />
                </label>
              </div>
              {estUsdg > 0n && (
                <div className="num text-sm text-mute">
                  Estimated cost <span className="font-semibold text-ink">${usd(estUsdg, 4)} USDG</span> (the live LATENS quote
                  is authoritative)
                </div>
              )}
            </div>
          )}

          <div className="space-y-3 border-t border-ink/[0.08] pt-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="label">SSH public key</span>
              <div className="flex flex-wrap gap-2">
                <button
                  className="btn-outline !py-1.5 text-xs"
                  onClick={() => {
                    const k = generateSshKeypair();
                    setSshKey(k.publicKey);
                    setPrivateKey(k.privateKey);
                  }}
                >
                  Generate SSH keypair
                </button>
                {privateKey && (
                  <button
                    className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3.5 py-1.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-300 transition hover:bg-amber-200"
                    onClick={() => downloadText("id_ed25519", privateKey)}
                  >
                    ↓ Download private key
                  </button>
                )}
              </div>
            </div>
            <textarea
              className="input h-20 resize-none font-mono text-xs"
              placeholder="ssh-ed25519 AAAA…"
              value={sshKey}
              onChange={(e) => setSshKey(e.target.value)}
            />
            {privateKey && (
              <p className="text-xs text-amber-800">
                The private key was generated in this tab and is never sent anywhere. Download it now: it is lost when you
                leave the page.
              </p>
            )}
          </div>

          <div className="grid gap-5 border-t border-ink/[0.08] pt-6 sm:grid-cols-3">
            <label className="space-y-1.5">
              <span className="label">Credits to redeem</span>
              <input className="input num" value={creditsIn} onChange={(e) => setCreditsEdit(e.target.value)} />
            </label>
            <div className="glass-sub !py-3">
              <Stat
                label="USDG to your wallet"
                value={noSupply || exceedsSupply ? "—" : preview.data ? `$${usd(preview.data.vault.usdgOut, 4)}` : "—"}
                sub={noSupply || exceedsSupply ? undefined : preview.data ? `fee $${usd(preview.data.vault.fee, 4)}` : undefined}
              />
            </div>
            <label className="space-y-1.5">
              <span className="label">Max vendor payment (USDG)</span>
              <input className="input num" value={capUsdg} onChange={(e) => setCapEdit(e.target.value)} />
            </label>
          </div>

          {noSupply && <SupplyNote>No {sku} in circulation right now. Mint first.</SupplyNote>}
          {exceedsSupply && (
            <SupplyNote>
              Only {credits(state?.supply)} {sku} are in circulation, less than this redemption needs. Choose a shorter rental
              or mint more first.
            </SupplyNote>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            <StepButton n={1} done={!!redeemTx} disabled={!address || noSupply || exceedsSupply || !preview.data || shares === 0n} onClick={step1}>
              {noSupply ? "No credits to redeem" : `Redeem ${credits(shares)} ${sku} to wallet`}
            </StepButton>
            <StepButton
              n={2}
              disabled={!address || !sshKey || !capUsdg || (vendor === "texel" ? !gpu || !signer : !latensModel)}
              onClick={vendor === "texel" ? step2Texel : step2Latens}
            >
              Pay {vendor === "texel" ? "Texel via x402" : "LATENS quote"} from wallet
            </StepButton>
          </div>
          <div className="flex flex-col items-start gap-2">
            {redeemTx && (
              <a
                className="num inline-flex max-w-full items-center gap-1.5 truncate font-mono text-xs text-ocean hover:text-cobalt"
                href={`${EXPLORER_TX}${redeemTx}`}
                target="_blank"
                rel="noreferrer"
              >
                Redeem tx {redeemTx.slice(0, 10)}…{redeemTx.slice(-8)} ↗
              </a>
            )}
            <StatusLine status={status} />
          </div>
        </div>

        {instance && (
          <div className="glass space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold tracking-tight">Active instance</h2>
              <span className="pill-arctic">
                <span className="dot dot-pulse" />
                {String(instance.status ?? "Provisioning")}
              </span>
            </div>
            <div className="grid gap-5 sm:grid-cols-[180px_1fr]">
              <Stat
                label="Paid time left"
                value={instance.creditsLastSeconds !== undefined ? `${Math.floor(instance.creditsLastSeconds / 60)} min` : "—"}
              />
              <div className="min-w-0">
                <div className="label">SSH</div>
                {sshCmd ? <CopyPill text={sshCmd} /> : <div className="mt-1 text-sm text-mute">{instance.ssh ? "Texel sent SSH details in an unexpected format." : "waiting…"}</div>}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {jupyter && (
                <a className="btn" href={jupyter} target="_blank" rel="noopener noreferrer">
                  Open Jupyter ↗
                </a>
              )}
              {instanceId && (
                <button
                  className="btn-danger"
                  onClick={async () => {
                    const r = await terminateTexelInstance(instanceId);
                    setStatus(`Terminate: HTTP ${r.status}. Unused prepaid minutes return to your wallet's Texel credits.`);
                  }}
                >
                  Terminate
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const EXPLORER_TX = "https://robinhoodchain.blockscout.com/tx/";

/** One selectable vendor offer. Phones: name on its own line, specs and prices below; wider: four columns. */
function OfferRow(props: {
  active: boolean;
  available: boolean;
  onSelect: () => void;
  name: string;
  specs: string;
  rate: string;
  costLabel: string;
  cost: string;
}) {
  const { active, available } = props;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      disabled={!available}
      onClick={props.onSelect}
      className={`glass-sub flex w-full items-start gap-3 text-left transition sm:items-center sm:gap-5 ${
        active ? "border-arctic/70 shadow-[0_0_0_1px_rgba(13,184,211,0.5),0_10px_28px_rgba(13,184,211,0.12)]" : "hover:bg-white/85"
      } disabled:cursor-not-allowed disabled:opacity-50`}
    >
      <span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border-2 sm:mt-0 ${active ? "border-arctic" : "border-ink/20"}`}>
        {active && <span className="size-1.5 rounded-full bg-arctic" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-semibold break-words text-ink">{props.name}</span>
          <span className={`${available ? "pill-arctic" : "pill-neutral text-mute"} !px-2 !text-[10px]`}>
            {available && <span className="dot" />}
            {available ? "Available" : "Closed"}
          </span>
        </span>
        <span className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className="num font-mono text-[11px] break-all text-mute">{props.specs}</span>
          <span className="num text-xs whitespace-nowrap text-mute sm:hidden">
            <span className="font-semibold text-ink">{props.rate}</span> · <span className="font-bold text-ink">{props.cost}</span> / {props.costLabel}
          </span>
        </span>
      </span>
      <span className="num hidden text-right sm:block">
        <span className="block text-[11px] text-mute">Rate</span>
        <span className="block text-sm font-semibold whitespace-nowrap">{props.rate}</span>
      </span>
      <span className="num hidden text-right sm:block sm:min-w-24">
        <span className="block text-[11px] text-mute">{props.costLabel}</span>
        <span className="block text-sm font-bold whitespace-nowrap">{props.cost}</span>
      </span>
    </button>
  );
}

function SupplyNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-ink/10 bg-white/70 px-4 py-2.5 text-sm text-mute">
      <span className="size-1.5 shrink-0 rounded-full bg-mute" />
      <span>{children}</span>
    </div>
  );
}

function Callout({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-xl border border-red-200/80 bg-red-50/70 px-4 py-3 text-sm leading-relaxed text-red-900">
      <span className="mt-2 size-1.5 shrink-0 rounded-full bg-red-500" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function StepButton({
  n,
  done,
  disabled,
  onClick,
  children,
}: {
  n: number;
  done?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      className="group flex w-full items-center gap-3 rounded-2xl bg-ink px-4 py-3.5 text-left text-white shadow-[0_8px_24px_rgba(25,53,70,0.18)] transition hover:bg-[#21465c] disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none"
      disabled={disabled}
      onClick={onClick}
    >
      <span
        className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${
          done ? "bg-arctic text-ink" : "bg-white/15 text-white"
        }`}
      >
        {done ? "✓" : n}
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-semibold text-white/60">Step {n}</span>
        <span className="num block truncate text-sm font-semibold">{children}</span>
      </span>
    </button>
  );
}

function CopyPill({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="mt-1 flex w-full items-center gap-3 rounded-full border border-ink/10 bg-ink/[0.04] py-1.5 pr-1.5 pl-4 text-left transition hover:bg-ink/[0.07]"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{text}</code>
      <span className="shrink-0 rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-ocean ring-1 ring-ink/[0.08]">
        {copied ? "Copied" : "Copy"}
      </span>
    </button>
  );
}
