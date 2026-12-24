import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress, parseEventLogs, type Hex, type PublicClient } from "viem";
import { ADDRESSES, VAULT_DEPLOY_BLOCK, createActivityFeed, creditVaultAbi, type ActivityEvent } from "../src/index.js";

const USER = getAddress("0x00000000000000000000000000000000000000bb");
const SENDER = getAddress("0x00000000000000000000000000000000000000cc");
const B = VAULT_DEPLOY_BLOCK;

let n = 0;
function log(eventName: ActivityEvent | "BootstrapPriceUpdated", args: Record<string, unknown>, block: number, txHash?: Hex) {
  const item = creditVaultAbi.find((x) => x.type === "event" && x.name === eventName)! as { inputs: readonly { name: string; type: string; indexed: boolean }[] };
  const data = item.inputs.filter((i) => !i.indexed);
  const raw = {
    address: ADDRESSES.creditVault!,
    topics: encodeEventTopics({ abi: creditVaultAbi, eventName, args } as never),
    data: encodeAbiParameters(data as never, data.map((i) => args[i.name]) as never),
    blockNumber: BigInt(block),
    transactionHash: txHash ?? `0x${(++n).toString(16).padStart(64, "0")}` as Hex,
    logIndex: 0,
  };
  return parseEventLogs({ abi: creditVaultAbi, logs: [raw] as never })[0]!;
}

function chain(head: number, logs: ReturnType<typeof log>[]) {
  const state = { head, logs, ranges: [] as [number, number][], blocks: 0, pol: [0n, 0n, 0n, 0n], failFrom: Infinity, blockBudget: Infinity };
  const client = {
    getBlockNumber: async () => BigInt(state.head),
    getLogs: async ({ fromBlock, toBlock, ...rest }: { fromBlock: bigint; toBlock: bigint }) => {
      // The public RPC rejects wide ranges when several topics are listed, so only the address may be sent.
      expect(Object.keys(rest)).toEqual(["address"]);
      if (Number(fromBlock) >= state.failFrom) throw new Error("rpc down");
      state.ranges.push([Number(fromBlock), Number(toBlock)]);
      return state.logs.filter((l) => l.blockNumber! >= fromBlock && l.blockNumber! <= toBlock);
    },
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
      if (state.blocks >= state.blockBudget) throw new Error("429");
      state.blocks++;
      return { timestamp: blockNumber * 10n };
    },
    readContract: async ({ functionName, args }: { functionName: string; args: [number] }) => {
      expect(functionName).toBe("polAccrued");
      return state.pol[args[0]]!;
    },
    getTransaction: async () => ({ from: SENDER }),
  };
  return { state, client: client as unknown as PublicClient };
}

describe("activity feed", () => {
  it("decodes every action, newest first", async () => {
    const { client } = chain(B + 100, [
      log("BootstrapPriceUpdated", { sku: 0, price: 1n, updatedAt: 1n }, B + 1),
      log("Minted", { payer: USER, to: USER, sku: 0, usdgIn: 1_000_000n, fee: 2_500n, shares: 4n * 10n ** 17n }, B + 1),
      log("Redeemed", { user: USER, to: USER, sku: 1, shares: 10n ** 17n, fee: 650n, usdgOut: 259_350n }, B + 2),
      log("RedeemedToVendor", { user: USER, sku: 2, vendor: ADDRESSES.texelCredits, shares: 5n, usdgOut: 7n, orderRef: `0x${"0".repeat(64)}` }, B + 3),
      log("RedeemedToVendor", { user: USER, sku: 2, vendor: USER, shares: 5n, usdgOut: 7n, orderRef: `0x${"0".repeat(64)}` }, B + 4),
      log("PolSeeded", { sku: 3, tokenId: 9n, usdgUsed: 11n, creditsUsed: 12n, returnedToAccrued: 0n }, B + 5),
      log("PolFeesCollected", { sku: 3, usdgFees: 13n, creditsBurned: 14n }, B + 6),
    ]);
    const { items, latestBlock } = await createActivityFeed({ publicClient: client }).refresh();
    expect(latestBlock).toBe(B + 100);
    expect(items.map((i) => i.event)).toEqual(["PolFeesCollected", "PolSeeded", "RedeemedToVendor", "RedeemedToVendor", "Redeemed", "Minted"]);
    expect(items.map((i) => i.action)).toEqual(["pol", "pol", "gpu_spend", "gpu_spend", "redeem", "mint"]);
    expect(items[0]).toMatchObject({ sku: "LUMA", wallet: SENDER, usdg: "13", credits: "14", feeUsdg: null });
    expect(items[2]!.vendor).toEqual({ address: USER, name: null });
    expect(items[2]!.orderRef).toBe(`0x${"0".repeat(64)}`);
    expect(items.at(-1)!.orderRef).toBeNull();
    expect(items[3]!.vendor!.name).toBe("Texel");
    expect(items[4]).toMatchObject({ sku: "KYRO", usdg: "259350", feeUsdg: "650" });
    expect(items[5]).toMatchObject({ sku: "AION", wallet: USER, usdg: "1000000", credits: "400000000000000000", timestamp: (B + 1) * 10 });
    expect(items[5]!.explorerUrl).toBe(`https://robinhoodchain.blockscout.com/tx/${items[5]!.txHash}`);
    expect(() => JSON.stringify(items)).not.toThrow();
  });

  it("reads only new blocks after the first refresh, and drops reorganised events", async () => {
    const mint = (block: number) => log("Minted", { payer: USER, to: USER, sku: 0, usdgIn: 1n, fee: 0n, shares: 1n }, block);
    const old = mint(B + 1);
    const tail = mint(B + 9_990);
    const { client, state } = chain(B + 10_000, [old, tail]);
    const feed = createActivityFeed({ publicClient: client });
    expect((await feed.refresh()).items).toHaveLength(2);
    expect(state.blocks).toBe(2);

    state.head = B + 11_000;
    state.logs = [old, mint(B + 10_500)];
    state.ranges = [];
    const next = await feed.refresh();
    expect(state.ranges).toEqual([[B + 7_001, B + 11_000]]);
    expect(next.items.map((i) => i.blockNumber)).toEqual([B + 10_500, B + 1]);
    expect(next.scoreboard).toMatchObject({ confirmedTxs: 2, mints: { count: 2, usdgTotal: "2" } });
    expect(state.blocks).toBe(3);
  });

  it("walks a long history in chunks, keeping maxItems events but counting them all", async () => {
    const mint = (block: number) => log("Minted", { payer: USER, to: USER, sku: 0, usdgIn: 1n, fee: 0n, shares: 1n }, block);
    const head = B + 4_000_000;
    const { client, state } = chain(head, [mint(B + 5), mint(head - 2), mint(head - 1)]);
    const both = await createActivityFeed({ publicClient: client }).refresh();
    expect(both.items).toHaveLength(3);
    expect(state.ranges).toHaveLength(3);
    expect(state.ranges[0]![0]).toBe(B);
    expect(state.ranges.at(-1)![1]).toBe(head);
    state.ranges = [];
    const capped = await createActivityFeed({ publicClient: client }, { maxItems: 2 }).refresh();
    expect(capped.items.map((i) => i.blockNumber)).toEqual([head - 1, head - 2]);
    expect(capped.scoreboard.mints.count).toBe(3);
  });
});

describe("scoreboard", () => {
  const ref = `0x${"0".repeat(64)}`;
  const mint = (block: number, usdgIn = 1n, tx?: Hex) => log("Minted", { payer: USER, to: USER, sku: 0, usdgIn, fee: 0n, shares: 1n }, block, tx);
  const spend = (block: number, sku: number, vendor: string) => log("RedeemedToVendor", { user: USER, sku, vendor, shares: 5n, usdgOut: 7n, orderRef: ref }, block);

  it("totals every event and sums polAccrued over all SKUs", async () => {
    const tx = `0x${"ab".repeat(32)}` as Hex;
    const { client, state } = chain(B + 50_000, [
      log("BootstrapPriceUpdated", { sku: 0, price: 1n, updatedAt: 1n }, B + 1, tx),
      mint(B + 1, 1_000_000n, tx),
      mint(B + 2, 2_500_001n),
      log("BootstrapPriceUpdated", { sku: 1, price: 1n, updatedAt: 1n }, B + 3),
      log("Redeemed", { user: USER, to: USER, sku: 1, shares: 10n ** 17n, fee: 650n, usdgOut: 259_350n }, B + 4),
      spend(B + 5, 0, ADDRESSES.texelCredits),
      spend(B + 6, 0, ADDRESSES.texelCredits),
      spend(B + 7, 1, ADDRESSES.latensEscrow),
      spend(B + 49_999, 2, ADDRESSES.latensEscrow),
      spend(B + 50_000, 2, USER),
      log("PolFeesCollected", { sku: 3, usdgFees: 13n, creditsBurned: 14n }, B + 50_000),
    ]);
    state.pol = [100n, 20n, 3n, 2n ** 60n];
    expect((await createActivityFeed({ publicClient: client }).refresh()).scoreboard).toEqual({
      confirmedTxs: 10,
      creditVaultTxs: 8,
      mints: { count: 2, usdgTotal: "3500001" },
      redemptions: { count: 1, usdgTotal: "259350" },
      vendorSpends: { count: 5, byVendor: { texel: { count: 2, sku: "AION" }, latens: { count: 2, sku: null } } },
      polAccruedUsdg: (2n ** 60n + 123n).toString(),
    });
  });

  it("counts each event once across refreshes, chunk edges and the re-read tail", async () => {
    const all = [mint(B), mint(B + 1_499_999), mint(B + 1_500_000), mint(B + 2_999_999), mint(B + 3_000_000), mint(B + 3_000_500)];
    const { client, state } = chain(B + 3_001_000, all);
    const feed = createActivityFeed({ publicClient: client }, { maxItems: 2 });
    expect((await feed.refresh()).scoreboard.mints.count).toBe(6);
    for (const step of [1, 2_999, 3_000, 3_001, 2_000_000]) {
      state.head += step;
      state.logs = [...state.logs, mint(state.head)];
      const s = await feed.refresh();
      expect(s.scoreboard.confirmedTxs).toBe(state.logs.length);
      expect(s.items.map((i) => i.blockNumber)).toEqual(state.logs.slice(-2).reverse().map((l) => Number(l.blockNumber)));
    }
  });

  it("fills in under an RPC rate limit without losing progress or totals", async () => {
    const logs = Array.from({ length: 120 }, (_, i) => mint(B + i));
    const { client, state } = chain(B + 50_000, logs);
    const feed = createActivityFeed({ publicClient: client });
    state.blockBudget = 0;
    await expect(feed.refresh()).rejects.toThrow("429");
    state.blockBudget = 30;
    expect((await feed.refresh()).items).toHaveLength(30);
    state.blockBudget = 80;
    const partial = await feed.refresh();
    expect(partial.items.map((i) => i.blockNumber)).toEqual(Array.from({ length: 80 }, (_, i) => B + 119 - i));
    expect(partial.scoreboard.mints.count).toBe(120);
    state.blockBudget = Infinity;
    expect((await feed.refresh()).items).toHaveLength(120);
    expect(state.blocks).toBe(120);
  });

  it("resumes a scan that failed part-way, and ignores a lagging node", async () => {
    const head = B + 9_000_000;
    const { client, state } = chain(head, [mint(B + 1), mint(B + 7_000_000), mint(head)]);
    state.failFrom = B + 6_000_000;
    const feed = createActivityFeed({ publicClient: client });
    await expect(feed.refresh()).rejects.toThrow("rpc down");
    state.failFrom = Infinity;
    state.ranges = [];
    const full = await feed.refresh();
    expect(full.scoreboard.mints.count).toBe(3);
    expect(state.ranges[0]![0]).toBe(B + 6_000_000);
    state.head = head - 10;
    expect(await feed.refresh()).toBe(full);
  });
});
