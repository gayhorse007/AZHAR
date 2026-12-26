import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  ADDRESSES,
  SKUS,
  buildApproveUsdg,
  buildMint,
  buildRedeemToVendor,
  buildRedeemUsdg,
  buildSeedPol,
  buildSwap,
  creditVaultAbi,
  erc20Abi,
  formatSshCommand,
  generateSshKeypair,
  getSku,
  launchTexelGpu,
  orderRef,
  planLatensTransfer,
  poolPriceUsdgPerCredit,
  texelX402RatePerHour,
  topUpTexelCredits,
  verifyTexelRequirements,
  withSlippage,
  base64Encode,
  base64Decode,
  PaymentCheckError,
  LatensCheckError,
  setTexelApiBase,
  getTexelApiBase,
  listTexelGpus,
  setLatensApiBase,
  getLatensApiBase,
  listLatensOffers,
  listLatensOffersForSku,
  redeemForLatens,
} from "../src/index.js";

const VAULT = "0x00000000000000000000000000000000000000aa" as const;
const USER = "0x00000000000000000000000000000000000000bb" as const;

// Live 402 example from Texel for 30 min h100-sxm (2026-12-20).
const LIVE_402 = {
  x402Version: 2,
  accepts: [
    {
      scheme: "exact",
      network: "eip155:4663",
      amount: "1396500",
      asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
      payTo: "0x0F9Ca8534Fe3E2282d3E483861319381219445f0",
      maxTimeoutSeconds: 120,
      extra: { name: "Global Dollar", version: "1" },
    },
  ],
};

describe("constants", () => {
  it("addresses are valid checksummed addresses", () => {
    for (const [k, v] of Object.entries(ADDRESSES)) {
      if (v === undefined) {
        expect(k).toBe("creditVault");
        continue;
      }
      expect(getAddress(v)).toBe(v);
    }
  });

  it("maps four SKUs to the vault enum", () => {
    expect(SKUS.map((s) => s.symbol)).toEqual(["AION", "KYRO", "ORBI", "LUMA"]);
    expect(getSku("KYRO").index).toBe(1);
    expect(getSku(3).flopxIds[0]).toBe("L40S");
    expect(getSku("AION").texelSkus).toContain("h100-sxm");
    expect(() => getSku("NOPE" as never)).toThrow();
  });
});

describe("transaction builders", () => {
  it("encode vault calls", () => {
    const mint = buildMint({ sku: "ORBI", usdgIn: 1_000_000n, minSharesOut: 5n, to: USER }, { vault: VAULT });
    expect(mint.to).toBe(VAULT);
    expect(mint.chainId).toBe(4663);
    const d = decodeFunctionData({ abi: creditVaultAbi, data: mint.data });
    expect(d.functionName).toBe("mint");
    expect(d.args).toEqual([2, 1_000_000n, 5n, USER]);

    const r = decodeFunctionData({
      abi: creditVaultAbi,
      data: buildRedeemUsdg({ sku: "AION", shares: 10n, minUsdgOut: 1n, to: USER }, { vault: VAULT }).data,
    });
    expect(r.functionName).toBe("redeemUsdg");

    const ref = orderRef("texel:h100-sxm:1");
    const v = decodeFunctionData({
      abi: creditVaultAbi,
      data: buildRedeemToVendor(
        { sku: 1, shares: 7n, minUsdgOut: 3n, vendor: ADDRESSES.texelCredits, orderRef: ref },
        { vault: VAULT },
      ).data,
    });
    expect(v.functionName).toBe("redeemToVendor");
    expect(v.args).toEqual([1, 7n, 3n, ADDRESSES.texelCredits, ref]);

    expect(decodeFunctionData({ abi: creditVaultAbi, data: buildSeedPol({ sku: "LUMA" }, { vault: VAULT }).data }).args).toEqual([3]);
  });

  it("encode token calls", () => {
    const a = buildApproveUsdg(5n, { vault: VAULT });
    expect(a.to).toBe(ADDRESSES.usdg);
    expect(decodeFunctionData({ abi: erc20Abi, data: a.data }).args).toEqual([getAddress(VAULT), 5n]);
    const t = topUpTexelCredits(1_000_000n);
    expect(decodeFunctionData({ abi: erc20Abi, data: t.data }).args).toEqual([ADDRESSES.texelCredits, 1_000_000n]);
  });

  it("defaults to the mainnet vault", () => {
    expect(ADDRESSES.creditVault).toBe("0xD5F976509AcB64369BC42Fbc23Cde0965D045458");
    expect(buildSeedPol({ sku: "AION" }).to).toBe(ADDRESSES.creditVault);
  });

  it("requires swap slippage protection", () => {
    expect(() =>
      buildSwap({ tokenIn: ADDRESSES.usdg, tokenOut: VAULT, fee: 500, amountIn: 1n, amountOutMinimum: 0n, recipient: USER }),
    ).toThrow();
    expect(
      buildSwap({ tokenIn: ADDRESSES.usdg, tokenOut: VAULT, fee: 500, amountIn: 1n, amountOutMinimum: 1n, recipient: USER }).to,
    ).toBe(ADDRESSES.swapRouter02);
  });
});

describe("math", () => {
  it("withSlippage", () => {
    expect(withSlippage(10_000n, 50)).toBe(9_950n);
    expect(() => withSlippage(1n, 10_001)).toThrow();
  });

  it("pool price round trips for both token orders", () => {
    // 3.75 USDG per credit. credit token0: raw price = 3.75e6 / 1e18.
    const Q96 = 2n ** 96n;
    const sqrt = (x: bigint) => {
      let z = x, y = (x + 1n) / 2n;
      while (y < z) { z = y; y = (x / y + y) / 2n; }
      return z;
    };
    const c0 = sqrt((3_750_000n * Q96 * Q96) / 10n ** 18n);
    expect(Number(poolPriceUsdgPerCredit(c0, true))).toBeCloseTo(3_750_000, -1);
    const u0 = sqrt((10n ** 18n * Q96 * Q96) / 3_750_000n);
    expect(Number(poolPriceUsdgPerCredit(u0, false))).toBeCloseTo(3_750_000, -1);
  });

  it("texel x402 rate is listed rate less 30%", () => {
    expect(texelX402RatePerHour(2.66)).toBe(1_862_000n);
  });
});

describe("texel x402", () => {
  it("accepts the live 402 requirement", () => {
    expect(verifyTexelRequirements(LIVE_402.accepts[0] as never, 2_000_000n).amount).toBe("1396500");
  });

  it("rejects bad requirements", () => {
    const ok = LIVE_402.accepts[0]!;
    expect(() => verifyTexelRequirements({ ...ok, payTo: USER } as never, 10n ** 9n)).toThrow(PaymentCheckError);
    expect(() => verifyTexelRequirements({ ...ok, network: "eip155:1" } as never, 10n ** 9n)).toThrow(/network/);
    expect(() => verifyTexelRequirements({ ...ok, asset: USER } as never, 10n ** 9n)).toThrow(/asset/);
    expect(() => verifyTexelRequirements(ok as never, 1_000_000n)).toThrow(/cap/);
    expect(() => verifyTexelRequirements(undefined, 1n)).toThrow();
  });

  it("signs and retries with PAYMENT-SIGNATURE for a valid 402", async () => {
    const signer = privateKeyToAccount(generatePrivateKey());
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(url), headers, body: String(init?.body) });
      if (calls.length === 1) {
        return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": base64Encode(JSON.stringify(LIVE_402)) } });
      }
      return new Response(JSON.stringify({ id: "inst_secret", status: "starting" }), { status: 201 });
    });
    const keys = generateSshKeypair();
    const res = await launchTexelGpu({
      signer,
      request: { gpu: "h100-sxm", minutes: 30, sshKey: keys.publicKey },
      maxUsdg: 2_000_000n,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(res.status).toBe(201);
    expect(res.paid).toBe(1_396_500n);
    expect(res.instance?.id).toBe("inst_secret");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe("https://texel.run/api/v1/instances");
    expect(calls[0]!.headers["Authorization"]).toBeUndefined();
    const sig = calls[1]!.headers["PAYMENT-SIGNATURE"];
    expect(sig).toBeTruthy();
    const payload = JSON.parse(base64Decode(sig!));
    expect(payload.x402Version).toBe(2);
    expect(payload.accepted.payTo).toBe(ADDRESSES.texelCredits);
    expect(JSON.parse(calls[0]!.body)).toEqual({ gpu: "h100-sxm", minutes: 30, sshKey: keys.publicKey });
    expect(calls[0]!.body).not.toContain("PRIVATE KEY");
  });

  it("reports the authorized amount when Texel fails after taking payment", async () => {
    let n = 0;
    const fetchImpl = async () =>
      ++n === 1
        ? new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": base64Encode(JSON.stringify(LIVE_402)) } })
        : new Response("{}", { status: 500 });
    const res = await launchTexelGpu({
      signer: privateKeyToAccount(generatePrivateKey()),
      request: { gpu: "h100-sxm", minutes: 30, sshKey: generateSshKeypair().publicKey },
      maxUsdg: 2_000_000n,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(res).toMatchObject({ status: 500, instance: null, paid: 1_396_500n });
  });

  it("never signs when payTo is not Texel Credits", async () => {
    const signer = privateKeyToAccount(generatePrivateKey());
    const spy = vi.spyOn(signer, "signTypedData");
    const bad = { ...LIVE_402, accepts: [{ ...LIVE_402.accepts[0]!, payTo: USER }] };
    const fetchImpl = vi.fn(async () =>
      new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": base64Encode(JSON.stringify(bad)) } }),
    );
    await expect(
      launchTexelGpu({
        signer,
        request: { gpu: "h100-sxm", minutes: 10, sshKey: generateSshKeypair().publicKey },
        maxUsdg: 10n ** 9n,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(PaymentCheckError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled();
  });

  it("validates launch inputs", async () => {
    const signer = privateKeyToAccount(generatePrivateKey());
    const base = { signer, maxUsdg: 1n, fetchImpl: vi.fn() as unknown as typeof fetch };
    await expect(launchTexelGpu({ ...base, request: { gpu: "l40s", minutes: 5, sshKey: generateSshKeypair().publicKey } })).rejects.toThrow(/minutes/);
    await expect(launchTexelGpu({ ...base, request: { gpu: "l40s", sshKey: generateSshKeypair().privateKey } })).rejects.toThrow();
  });

  it("formats ssh commands", () => {
    expect(formatSshCommand({ user: "root", host: "1.2.3.4", port: 2222 })).toBe("ssh root@1.2.3.4 -p 2222");
    expect(formatSshCommand("ssh root@h -p 1")).toBe("ssh root@h -p 1");
    expect(formatSshCommand("ssh -p 22 ubuntu@gpu-1.texel.run")).toBe("ssh ubuntu@gpu-1.texel.run -p 22");
    expect(formatSshCommand({ command: "ssh root@h" })).toBe("ssh root@h");
    expect(formatSshCommand(undefined)).toBeNull();
  });

  it("refuses ssh details that could run something else in a shell", () => {
    for (const bad of ["ssh root@h; rm -rf ~", "ssh root@h -p 22 && curl x | sh", "ssh -oProxyCommand=calc root@h", "root@$(id)", "root@h\nid", "curl x"]) {
      expect(formatSshCommand(bad)).toBeNull();
      expect(formatSshCommand({ command: bad })).toBeNull();
    }
    expect(formatSshCommand({ user: "root", host: "-oProxyCommand=x", port: 22 })).toBeNull();
    expect(formatSshCommand({ user: "root", host: "h", port: "22; id" })).toBeNull();
  });
});

describe("ssh keys", () => {
  it("generates an OpenSSH ed25519 keypair", () => {
    const k = generateSshKeypair("test");
    expect(k.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+ test$/);
    expect(k.privateKey.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----\n")).toBe(true);
    const blob = Uint8Array.from(atob(k.publicKey.split(" ")[1]!), (c) => c.charCodeAt(0));
    expect(blob.length).toBe(4 + 11 + 4 + 32);
    const pem = k.privateKey.split("\n").slice(1, -2).join("");
    const raw = atob(pem);
    expect(raw.startsWith("openssh-key-v1\0")).toBe(true);
    expect(raw.length % 1).toBe(0);
    expect(generateSshKeypair().publicKey).not.toBe(k.publicKey);
  });
});

describe("latens", () => {
  const treasury = ADDRESSES.latensTreasury;
  const body = {
    quote: { id: "q1", rentalCode: "r", totalUsd: 4.2, paymentAmountRaw: "4200000", escrowContract: ADDRESSES.latensEscrow, escrowLeaseId: "0x01", quoteExpiresAt: new Date(Date.now() + 60_000).toISOString() },
    accepts: [
      { scheme: "latens-escrow-lock" },
      { scheme: "evm-transfer", payTo: treasury, asset: ADDRESSES.usdg },
    ],
  };

  it("plans a transfer from the live quote", () => {
    const plan = planLatensTransfer(body, { maxSpendUsd: 5, treasury });
    expect(plan.amount).toBe(4_200_000n);
    expect(plan.recipient).toBe(treasury);
    expect(decodeFunctionData({ abi: erc20Abi, data: plan.tx.data }).args).toEqual([treasury, 4_200_000n]);
  });

  it("rejects unsafe quotes", () => {
    expect(() => planLatensTransfer(body, { maxSpendUsd: 4, treasury })).toThrow(LatensCheckError);
    expect(() => planLatensTransfer({ ...body, accepts: [{ scheme: "evm-transfer", payTo: USER }] }, { maxSpendUsd: 5, treasury })).toThrow(/treasury/);
    expect(() => planLatensTransfer({ ...body, accepts: [{ scheme: "latens-escrow-lock" }] }, { maxSpendUsd: 5, treasury })).toThrow(/evm-transfer/);
    expect(() =>
      planLatensTransfer({ ...body, quote: { ...body.quote, quoteExpiresAt: "2000-01-01T00:00:00Z" } }, { maxSpendUsd: 5, treasury }),
    ).toThrow(/expired/);
  });
});

describe("texel api base", () => {
  it("routes calls through a configured proxy and resets", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: string) => {
      urls.push(u);
      return new Response(JSON.stringify({ open: ["h100"], data: [{ id: "h100", name: "H100", vramGb: 80, rateCreditsPerHour: 300 }] }));
    }) as unknown as typeof fetch;
    setTexelApiBase("https://api.example.com/api/texel/");
    try {
      const gpus = await listTexelGpus(fetchImpl);
      expect(urls[0]).toBe("https://api.example.com/api/texel/gpus");
      expect(gpus[0]?.open).toBe(true);
    } finally {
      setTexelApiBase();
    }
    expect(getTexelApiBase()).toBe("https://texel.run/api/v1");
    expect(() => setTexelApiBase("ftp://x")).toThrow(/http/);
  });
});

describe("latens api base", () => {
  it("routes offers through a configured proxy and resets", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: string) => {
      urls.push(u);
      return new Response(JSON.stringify({ data: [] }));
    }) as unknown as typeof fetch;
    setLatensApiBase("https://api.example.com/api/latens/");
    try {
      await listLatensOffers({ model: "H100 SXM", limit: 1 }, fetchImpl);
      expect(urls[0]).toMatch(/^https:\/\/api\.example\.com\/api\/latens\/offers\?/);
    } finally {
      setLatensApiBase();
    }
    expect(getLatensApiBase()).toBe("https://latens.trade/api/v1/agent");
    expect(() => setLatensApiBase("ftp://x")).toThrow(/http/);
  });

  it("keeps only single-GPU LATENS offers of the SKU's own chip, once each", async () => {
    const row = (id: string, gpu_model: string, gpu_count = 1) => ({ id, gpu_model, gpu_count, hourly_price_usd: 1 });
    const reply = (rows: unknown[]) => (async () => new Response(JSON.stringify({ count: rows.length, data: rows }))) as unknown as typeof fetch;
    const ids = (groups: { offers: unknown }[]) => groups.flatMap((g) => (g.offers as { data: { id: string }[] }).data.map((o) => o.id));

    const kyro = await listLatensOffersForSku("KYRO", {}, reply([row("gh", "GH200"), row("nvl", "h200nvl PCIe"), row("one", "H200"), row("eight", "H200", 8)]));
    expect(ids(kyro)).toEqual(["nvl", "one"]);
    expect((kyro[0]!.offers as { count: number }).count).toBe(2);
    // ORBI searches three model names that return the same offers.
    expect(ids(await listLatensOffersForSku("ORBI", {}, reply([row("a", "A100 SXM"), row("b", "A100 PCIe")])))).toEqual(["a", "b"]);
  });

  it("refuses to pay when a proxy reports a treasury other than the pinned one", async () => {
    const sent: unknown[] = [];
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ read_only: false, treasury_settlement_address: USER }))) as unknown as typeof fetch;
    setLatensApiBase("https://api.example.com/api/latens");
    try {
      await expect(
        redeemForLatens({
          wallet: USER,
          request: { gpuModel: "H100 SXM", gpuCount: 1, durationHours: 1, paymentAsset: "USDG", sshPublicKey: "ssh-ed25519 AAAA", maxSpendUsd: 5 },
          executor: { sendTx: async (tx) => (sent.push(tx), "0x01"), waitForTx: async () => {} },
          fetchImpl,
        }),
      ).rejects.toThrow(/treasury/);
    } finally {
      setLatensApiBase();
    }
    expect(sent).toHaveLength(0);
  });
});
