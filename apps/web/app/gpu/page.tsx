"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, useWalletClient } from "wagmi";
import { parseUnits, type Address, type Hex } from "viem";
import {
  ADDRESSES,
  buildRedeemToVendor,
  formatSshCommand,
  generateSshKeypair,
  getSku,
  getTexelInstance,
  launchTexelGpu,
  listLatensOffersForSku,
  listTexelGpusForSku,
  orderRef,
  quoteRedeem,
  redeemForLatens,
  terminateTexelInstance,
  texelX402RatePerHour,
  withSlippage,
  type SkuSymbol,
  type TexelInstance,
  type X402Signer,
} from "@azhar/sdk";
import { SkuSelect, Stat } from "@/components/Shell";
import { useSdkConfig, useSendUnsigned, useVaultStates } from "@/lib/hooks";
import { API_URL } from "@/lib/config";
import { credits, usd } from "@/lib/format";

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
  const [minutes, setMinutes] = useState(60);
  const [sshKey, setSshKey] = useState("");
  const [privateKey, setPrivateKey] = useState<string | null>(null);
  const [creditsIn, setCreditsIn] = useState("");
  const [capUsdg, setCapUsdg] = useState("");
  const [status, setStatus] = useState("");
  const [redeemTx, setRedeemTx] = useState<Hex | null>(null);
  // Kept in memory only: the instance id is a read capability.
  const [instanceId, setInstanceId] = useState<string | null>(null);
  const [instance, setInstance] = useState<TexelInstance | null>(null);
  const [latensModel, setLatensModel] = useState("");
  const [latensHours, setLatensHours] = useState(1);

  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const cfg = useSdkConfig();
  const send = useSendUnsigned();
  const states = useVaultStates();
  const info = getSku(sku);
  const state = states.data?.[info.index];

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
  useEffect(() => setLatensModel(info.latensModels[0] ?? ""), [info]);

  const selected = texel.data?.find((g) => g.id === gpu);
  const estUsdg = useMemo(() => {
    if (vendor === "texel") return selected ? (texelX402RatePerHour(selected.rateCreditsPerHour) * BigInt(minutes)) / 60n : 0n;
    return 0n;
  }, [selected, minutes, vendor]);

  // Suggest enough credits to cover the estimate after the redemption fee (+2% buffer).
  useEffect(() => {
    if (!state || estUsdg === 0n || state.backingPerCredit === 0n) return;
    const gross = (estUsdg * 10_000n * 102n) / (BigInt(10_000 - state.feeBps) * 100n);
    const shares = (gross * 10n ** 18n) / state.backingPerCredit + 1n;
    setCreditsIn((Number(shares) / 1e18).toFixed(6));
    setCapUsdg(((Number(estUsdg) * 1.05) / 1e6).toFixed(2));
  }, [estUsdg, state]);

  const shares = (() => {
    try {
      return creditsIn ? parseUnits(creditsIn, 18) : 0n;
    } catch {
      return 0n;
    }
  })();
  const preview = useQuery({
    queryKey: ["gpu-redeem", sku, shares.toString()],
    enabled: !!cfg && shares > 0n,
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
    if (!cfg || !preview.data) return;
    try {
      setStatus("Redeeming credits to your wallet…");
      const vendorAddr = vendor === "texel" ? ADDRESSES.texelCredits : ADDRESSES.latensEscrow;
      const h = await send(
        buildRedeemToVendor(
          { sku, shares, minUsdgOut: withSlippage(preview.data.vault.usdgOut, 50), vendor: vendorAddr, orderRef: orderRef(`${vendor}:${gpu || latensModel}:${Date.now()}`) },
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
  const jupyter = instance && typeof instance.jupyter === "string" ? instance.jupyter : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Redeem for GPU time</h1>
        <p className="text-sm text-neutral-500">
          Step 1 redeems credits and pays USDG to <b>your</b> wallet. Step 2 is your wallet paying the vendor directly.
          The protocol never rents or resells GPUs.
        </p>
      </div>

      <div className="card grid gap-4 md:grid-cols-3">
        <label className="space-y-1">
          <span className="label">Credit</span>
          <SkuSelect value={sku} onChange={(v) => setSku(v as SkuSymbol)} />
        </label>
        <label className="space-y-1">
          <span className="label">Vendor</span>
          <select className="input" value={vendor} onChange={(e) => setVendor(e.target.value as "texel" | "latens")}>
            <option value="texel">Texel (primary, x402)</option>
            <option value="latens">LATENS (backup)</option>
          </select>
        </label>
        <Stat label="Backing / credit" value={state ? `$${usd(state.backingPerCredit, 4)}` : "—"} />
      </div>

      {vendor === "texel" ? (
        <div className="card space-y-3">
          <div className="label">Texel GPUs for {sku}</div>
          {texel.error && (API_URL ? (
            <div className="text-sm text-red-600">
              Could not reach Texel through the API at <code>{API_URL}</code> ({texel.error.message}). Check that the API is
              running and lists this site in <code>CORS_ALLOWED_ORIGINS</code>. Step 1 still works here.
            </div>
          ) : (
            <div className="text-sm text-red-600">
              Could not reach Texel from this page ({texel.error.message}). Texel's API does not send CORS headers, so
              browsers block direct calls. Step 1 still works here; complete step 2 with the SDK (<code>redeemForTexel</code>)
              or the MCP server (<code>launch_texel_gpu</code>), which run outside the browser, or set
              <code>NEXT_PUBLIC_API_URL</code> to an AZHAR API deployment.
            </div>
          ))}
          <table className="w-full text-sm num">
            <thead className="text-left text-neutral-500">
              <tr><th></th><th>SKU</th><th>Name</th><th>VRAM</th><th>Listed $/h</th><th>x402 $/h (−30%)</th><th>Status</th></tr>
            </thead>
            <tbody>
              {texel.data?.map((g) => (
                <tr key={g.id} className="border-t border-neutral-200 dark:border-neutral-800">
                  <td><input type="radio" name="gpu" checked={gpu === g.id} disabled={!g.open} onChange={() => setGpu(g.id)} /></td>
                  <td>{g.id}</td><td>{g.name}</td><td>{g.vramGb} GB</td>
                  <td>{g.rateCreditsPerHour.toFixed(3)}</td>
                  <td>{usd(texelX402RatePerHour(g.rateCreditsPerHour), 4)}</td>
                  <td>{g.open ? "open" : "closed"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <label className="block space-y-1">
            <span className="label">Duration (minutes, 10–1440)</span>
            <input className="input" type="number" min={10} max={1440} value={minutes} onChange={(e) => setMinutes(Math.min(1440, Math.max(10, Number(e.target.value))))} />
          </label>
          <div className="text-sm num">Estimated cost: ${usd(estUsdg, 4)} USDG (the live 402 quote is authoritative)</div>
        </div>
      ) : (
        <div className="card space-y-3">
          <div className="label">LATENS offers for {sku}</div>
          {latens.error && <div className="text-sm text-red-600">{latens.error.message}</div>}
          <pre className="max-h-64 overflow-auto rounded bg-neutral-100 p-3 text-xs dark:bg-neutral-950">
            {latens.data ? JSON.stringify(latens.data, null, 2) : "Loading…"}
          </pre>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="label">Model</span>
              <select className="input" value={latensModel} onChange={(e) => setLatensModel(e.target.value)}>
                {info.latensModels.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
            <label className="space-y-1">
              <span className="label">Duration (hours)</span>
              <input className="input" type="number" min={1} value={latensHours} onChange={(e) => setLatensHours(Number(e.target.value))} />
            </label>
          </div>
        </div>
      )}

      <div className="card space-y-3">
        <div className="label">SSH public key</div>
        <textarea className="input h-20 font-mono" placeholder="ssh-ed25519 AAAA…" value={sshKey} onChange={(e) => setSshKey(e.target.value)} />
        <div className="flex gap-2">
          <button
            className="btn-secondary"
            onClick={() => {
              const k = generateSshKeypair();
              setSshKey(k.publicKey);
              setPrivateKey(k.privateKey);
            }}
          >
            Generate in browser
          </button>
          {privateKey && (
            <button className="btn-secondary" onClick={() => downloadText("id_ed25519", privateKey)}>
              Download private key
            </button>
          )}
        </div>
        {privateKey && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            The private key was generated in this tab and is never sent anywhere. Download it now: it is lost when you leave the page.
          </p>
        )}
      </div>

      <div className="card space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="label">Credits to redeem</span>
            <input className="input" value={creditsIn} onChange={(e) => setCreditsIn(e.target.value)} />
          </label>
          <Stat label="USDG to your wallet" value={preview.data ? `$${usd(preview.data.vault.usdgOut, 4)}` : "—"} sub={preview.data ? `fee $${usd(preview.data.vault.fee, 4)}` : undefined} />
          <label className="space-y-1">
            <span className="label">Max vendor payment (USDG)</span>
            <input className="input" value={capUsdg} onChange={(e) => setCapUsdg(e.target.value)} />
          </label>
        </div>
        <div className="flex flex-wrap gap-3">
          <button className="btn" disabled={!address || !preview.data || shares === 0n} onClick={step1}>
            Step 1 · Redeem {credits(shares)} {sku} to wallet
          </button>
          <button
            className="btn"
            disabled={!address || !sshKey || !capUsdg || (vendor === "texel" ? !gpu || !signer : !latensModel)}
            onClick={vendor === "texel" ? step2Texel : step2Latens}
          >
            Step 2 · Pay {vendor === "texel" ? "Texel via x402" : "LATENS quote"} from wallet
          </button>
        </div>
        {redeemTx && <div className="text-xs num text-neutral-500">Redeem tx {redeemTx}</div>}
        {status && <div className="text-sm">{status}</div>}
      </div>

      {instance && (
        <div className="card space-y-3">
          <div className="label">Instance</div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Stat label="Status" value={String(instance.status ?? "—")} />
            <Stat label="Paid time left" value={instance.creditsLastSeconds !== undefined ? `${Math.floor(instance.creditsLastSeconds / 60)} min` : "—"} />
            <Stat label="SSH" value={sshCmd ? <code className="text-xs">{sshCmd}</code> : "waiting…"} />
          </div>
          {jupyter && <a className="text-sm underline" href={jupyter} target="_blank" rel="noreferrer">Open Jupyter</a>}
          {instanceId && (
            <button
              className="btn-secondary"
              onClick={async () => {
                const r = await terminateTexelInstance(instanceId);
                setStatus(`Terminate: HTTP ${r.status}. Unused prepaid minutes return to your wallet's Texel credits.`);
              }}
            >
              Terminate
            </button>
          )}
        </div>
      )}
    </div>
  );
}
