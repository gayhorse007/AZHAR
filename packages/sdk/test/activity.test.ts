import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress, parseEventLogs, type Hex, type PublicClient } from "viem";
import { ADDRESSES, VAULT_DEPLOY_BLOCK, createActivityFeed, creditVaultAbi, type ActivityEvent } from "../src/index.js";

const USER = getAddress("0x00000000000000000000000000000000000000bb");
const SENDER = getAddress("0x00000000000000000000000000000000000000cc");
const B = VAULT_DEPLOY_BLOCK;

let n = 0;
function log(eventName: ActivityEvent | "BootstrapPriceUpdated", args: Record<string, unknown>, block: number) {
  const item = creditVaultAbi.find((x) => x.type === "event" && x.name === eventName)! as { inputs: readonly { name: string; type: string; indexed: boolean }[] };
  const data = item.inputs.filter((i) => !i.indexed);
  const raw = {
    address: ADDRESSES.creditVault!,
    topics: encodeEventTopics({ abi: creditVaultAbi, eventName, args } as never),
    data: encodeAbiParameters(data as never, data.map((i) => args[i.name]) as never),
    blockNumber: BigInt(block),
    transactionHash: `0x${(++n).toString(16).padStart(64, "0")}` as Hex,
    logIndex: 0,
  };
  return parseEventLogs({ abi: creditVaultAbi, logs: [raw] as never })[0]!;
}

function chain(head: number, logs: ReturnType<typeof log>[]) {
  const state = { head, logs, ranges: [] as [number, number][], blocks: 0 };
  const client = {
    getBlockNumber: async () => BigInt(state.head),
    getLogs: async ({ fromBlock, toBlock, ...rest }: { fromBlock: bigint; toBlock: bigint }) => {
      // The public RPC rejects wide ranges when several topics are listed, so only the address may be sent.
      expect(Object.keys(rest)).toEqual(["address"]);
      state.ranges.push([Number(fromBlock), Number(toBlock)]);
      return state.logs.filter((l) => l.blockNumber! >= fromBlock && l.blockNumber! <= toBlock);
    },
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => (state.blocks++, { timestamp: blockNumber * 10n }),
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
    const tail = mint(B + 990);
    const { client, state } = chain(B + 1000, [old, tail]);
    const feed = createActivityFeed({ publicClient: client });
    expect((await feed.refresh()).items).toHaveLength(2);
    expect(state.blocks).toBe(2);

    state.head = B + 1100;
    state.logs = [old, mint(B + 1050)];
    state.ranges = [];
    const next = await feed.refresh();
    expect(state.ranges).toEqual([[B + 700, B + 1100]]);
    expect(next.items.map((i) => i.blockNumber)).toEqual([B + 1050, B + 1]);
    expect(state.blocks).toBe(3);
  });

  it("walks a long history in chunks, newest first, and stops at maxItems", async () => {
    const mint = (block: number) => log("Minted", { payer: USER, to: USER, sku: 0, usdgIn: 1n, fee: 0n, shares: 1n }, block);
    const head = B + 4_000_000;
    const { client, state } = chain(head, [mint(B + 5), mint(head - 2), mint(head - 1)]);
    const both = await createActivityFeed({ publicClient: client }).refresh();
    expect(both.items).toHaveLength(3);
    expect(state.ranges).toHaveLength(3);
    expect(state.ranges.at(-1)![0]).toBe(B);
    state.ranges = [];
    const capped = await createActivityFeed({ publicClient: client }, { maxItems: 2 }).refresh();
    expect(capped.items.map((i) => i.blockNumber)).toEqual([head - 1, head - 2]);
    expect(state.ranges).toHaveLength(1);
  });
});
