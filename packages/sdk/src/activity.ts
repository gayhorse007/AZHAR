import { getAddress, isAddressEqual, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { creditVaultAbi } from "./abi/creditVault.js";
import { resolveConfig, type SdkConfig } from "./client.js";
import { ADDRESSES, SKUS, robinhoodChain, type SkuSymbol } from "./constants.js";

export type ActivityAction = "mint" | "redeem" | "gpu_spend" | "pol";
export type ActivityEvent = "Minted" | "Redeemed" | "RedeemedToVendor" | "PolSeeded" | "PolFeesCollected";

/** One decoded CreditVault event. JSON-safe: amounts are base-unit decimal strings (USDG 6 decimals, credits 18). */
export interface ActivityItem {
  /** `<txHash>:<logIndex>`, unique per event. */
  id: string;
  action: ActivityAction;
  event: ActivityEvent;
  sku: SkuSymbol;
  /** The payer or redeemer. POL events do not name one, so this is the transaction sender. */
  wallet: Address;
  /** Mint: paid in. Redeem and GPU spend: paid out. PolSeeded: added to the pool. PolFeesCollected: collected. */
  usdg: string;
  /** Mint: received. Redeem, GPU spend and PolFeesCollected: burned. PolSeeded: added to the pool. */
  credits: string;
  /** Protocol fee in USDG; null where the event carries none. */
  feeUsdg: string | null;
  /** GPU spends only: the vendor the redemption was labelled for. */
  vendor: { address: Address; name: string | null } | null;
  /** GPU spends only: the order reference recorded onchain. */
  orderRef: Hex | null;
  txHash: Hex;
  logIndex: number;
  blockNumber: number;
  /** Block time, unix seconds. */
  timestamp: number;
  explorerUrl: string;
}

/** GPU redemptions labelled for one vendor. `sku` is null when there are none, or when they span several SKUs. */
export interface VendorSpends {
  count: number;
  sku: SkuSymbol | null;
}

/** Totals over the vault's whole history, from its deployment block. USDG amounts are base-unit strings (6 decimals). */
export interface ActivityScoreboard {
  /** Distinct transactions that emitted any CreditVault event, including pricing, POL and admin ones. */
  confirmedTxs: number;
  /** Mints + redemptions + GPU spends. */
  creditVaultTxs: number;
  /** USDG paid in, fees included. */
  mints: { count: number; usdgTotal: string };
  /** USDG paid out, net of fees. GPU spends are counted separately. */
  redemptions: { count: number; usdgTotal: string };
  /** `count` covers every vendor, so it can exceed the two named ones. */
  vendorSpends: { count: number; byVendor: { texel: VendorSpends; latens: VendorSpends } };
  /** Sum of `polAccrued` over all SKUs: fees waiting to be seeded as liquidity. */
  polAccruedUsdg: string;
}

export interface ActivitySnapshot {
  chainId: number;
  vault: Address;
  /** Last block scanned. */
  latestBlock: number;
  /** When the chain was last read, unix seconds. */
  updatedAt: number;
  /** Newest first. Can be shorter than usual while a rate-limited RPC is still catching up. */
  items: ActivityItem[];
  scoreboard: ActivityScoreboard;
}

export interface ActivityFeedOptions {
  /** First block to scan. Defaults to the mainnet vault's deployment; set it when `vault` is an older deployment. */
  fromBlock?: number;
  /** Most events kept in `items`. Default 200. The scoreboard always covers everything. */
  maxItems?: number;
}

export interface ActivityFeed {
  /** Reads new blocks and returns the updated snapshot. Concurrent calls share one read. */
  refresh(): Promise<ActivitySnapshot>;
}

/** Block of the mainnet CreditVault deployment (`contracts/broadcast/Deploy.s.sol/4663`). */
export const VAULT_DEPLOY_BLOCK = 142_835_063;

/** Blocks per eth_getLogs call. The public RPC answers ranges this wide for a single address. */
const CHUNK = 1_500_000;
/** Chunks read at once while catching up. */
const PARALLEL = 4;
/** Items whose block times are fetched together. */
const ITEM_GROUP = 50;
/** Recent blocks (about five minutes) read again on every refresh, so a reorganised or late tail is replaced. */
const OVERLAP = 3_000;

const EVENTS = ["Minted", "Redeemed", "RedeemedToVendor", "PolSeeded", "PolFeesCollected"] as const satisfies ActivityEvent[];

function vendorName(address: Address): string | null {
  if (isAddressEqual(address, ADDRESSES.texelCredits)) return "Texel";
  if (isAddressEqual(address, ADDRESSES.latensEscrow)) return "LATENS";
  return null;
}

/**
 * All vault logs, filtered here rather than by topic: the public RPC caps queries that list several topics at 100,000
 * blocks, but not plain address queries. The vault's other events are rare admin and pricing updates.
 */
async function fetchLogs(client: PublicClient, address: Address, fromBlock: number, toBlock: number) {
  const logs = await client.getLogs({ address, fromBlock: BigInt(fromBlock), toBlock: BigInt(toBlock) });
  return {
    /** Every vault log, any event. */
    all: logs.map((l) => ({ blockNumber: Number(l.blockNumber), txHash: l.transactionHash })),
    events: parseEventLogs({ abi: creditVaultAbi, eventName: [...EVENTS], logs, strict: true }),
  };
}
type VaultLogs = Awaited<ReturnType<typeof fetchLogs>>;
type VaultLog = VaultLogs["events"][number];

function filterBlocks(logs: VaultLogs, keep: (block: number) => boolean): VaultLogs {
  return { all: logs.all.filter((l) => keep(l.blockNumber)), events: logs.events.filter((l) => keep(Number(l.blockNumber))) };
}

/** Running totals. Plain values only, so a copy is one structuredClone. */
const emptyTally = () => ({
  txs: 0,
  mints: { count: 0, usdg: 0n },
  redemptions: { count: 0, usdg: 0n },
  spends: 0,
  texel: { count: 0, skus: new Set<number>() },
  latens: { count: 0, skus: new Set<number>() },
});
type Tally = ReturnType<typeof emptyTally>;

/** Adds logs to a tally. A transaction sits in one block, so each block must be added whole and once. */
function addLogs(tally: Tally, logs: VaultLogs): void {
  tally.txs += new Set(logs.all.map((l) => l.txHash)).size;
  for (const log of logs.events) {
    if (log.eventName === "Minted") {
      tally.mints.count++;
      tally.mints.usdg += log.args.usdgIn;
    } else if (log.eventName === "Redeemed") {
      tally.redemptions.count++;
      tally.redemptions.usdg += log.args.usdgOut;
    } else if (log.eventName === "RedeemedToVendor") {
      tally.spends++;
      const name = vendorName(log.args.vendor);
      const vendor = name === "Texel" ? tally.texel : name === "LATENS" ? tally.latens : null;
      if (vendor) {
        vendor.count++;
        vendor.skus.add(log.args.sku);
      }
    }
  }
}

function toScoreboard(t: Tally, polAccrued: bigint): ActivityScoreboard {
  const vendor = (v: Tally["texel"]): VendorSpends => ({
    count: v.count,
    sku: v.skus.size === 1 ? (SKUS[[...v.skus][0]!]?.symbol ?? null) : null,
  });
  return {
    confirmedTxs: t.txs,
    creditVaultTxs: t.mints.count + t.redemptions.count + t.spends,
    mints: { count: t.mints.count, usdgTotal: t.mints.usdg.toString() },
    redemptions: { count: t.redemptions.count, usdgTotal: t.redemptions.usdg.toString() },
    vendorSpends: { count: t.spends, byVendor: { texel: vendor(t.texel), latens: vendor(t.latens) } },
    polAccruedUsdg: polAccrued.toString(),
  };
}

/** Event fields; `wallet` is null when the event does not name one. */
function decode(log: VaultLog) {
  switch (log.eventName) {
    case "Minted": {
      const a = log.args;
      return { action: "mint", sku: a.sku, wallet: a.payer, usdg: a.usdgIn, credits: a.shares, fee: a.fee, vendor: null } as const;
    }
    case "Redeemed": {
      const a = log.args;
      return { action: "redeem", sku: a.sku, wallet: a.user, usdg: a.usdgOut, credits: a.shares, fee: a.fee, vendor: null } as const;
    }
    case "RedeemedToVendor": {
      const a = log.args;
      return { action: "gpu_spend", sku: a.sku, wallet: a.user, usdg: a.usdgOut, credits: a.shares, fee: null, vendor: a.vendor, orderRef: a.orderRef } as const;
    }
    case "PolSeeded": {
      const a = log.args;
      return { action: "pol", sku: a.sku, wallet: null, usdg: a.usdgUsed, credits: a.creditsUsed, fee: null, vendor: null } as const;
    }
    case "PolFeesCollected": {
      const a = log.args;
      return { action: "pol", sku: a.sku, wallet: null, usdg: a.usdgFees, credits: a.creditsBurned, fee: null, vendor: null } as const;
    }
  }
}

/**
 * Live feed of CreditVault mints, redemptions, GPU spends and POL events, plus all-time totals, read with eth_getLogs.
 * The first refresh scans everything from `fromBlock`; later ones read only new blocks. A scan that fails part-way
 * resumes where it stopped. State is in memory only.
 */
export function createActivityFeed(config: SdkConfig = {}, options: ActivityFeedOptions = {}): ActivityFeed {
  const { vault, client } = resolveConfig(config);
  const start = options.fromBlock ?? VAULT_DEPLOY_BLOCK;
  const maxItems = options.maxItems ?? 200;
  let snapshot: ActivitySnapshot | undefined;
  /** First block not yet folded into `settled`; blocks before it are final and never read again. */
  let cursor = start;
  const settled = emptyTally();
  /** The newest settled events, enough to fill `items`. */
  let settledEvents: VaultLog[] = [];
  /** Decoded items by id, kept across refreshes, failed ones included. */
  const known = new Map<string, ActivityItem>();
  let inflight: Promise<ActivitySnapshot> | undefined;

  async function toItem(log: VaultLog, blockTime: (block: bigint) => Promise<number>): Promise<ActivityItem> {
    const d = decode(log);
    const sku = SKUS[d.sku];
    if (!sku) throw new Error(`Unknown SKU index in ${log.eventName}: ${d.sku}`);
    const [timestamp, wallet] = await Promise.all([
      blockTime(log.blockNumber),
      d.wallet ?? client.getTransaction({ hash: log.transactionHash }).then((t) => t.from),
    ]);
    return {
      id: `${log.transactionHash}:${log.logIndex}`,
      action: d.action,
      event: log.eventName,
      sku: sku.symbol,
      wallet: getAddress(wallet),
      usdg: d.usdg.toString(),
      credits: d.credits.toString(),
      feeUsdg: d.fee === null ? null : d.fee.toString(),
      vendor: d.vendor ? { address: getAddress(d.vendor), name: vendorName(d.vendor) } : null,
      orderRef: ("orderRef" in d && d.orderRef) || null,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
      blockNumber: Number(log.blockNumber),
      timestamp,
      explorerUrl: `${robinhoodChain.blockExplorers!.default.url}/tx/${log.transactionHash}`,
    };
  }

  /**
   * Turns logs (newest first) into items. Each needs its block's time, and public RPCs limit requests per minute, so they
   * load in groups and every one fetched is kept. If a later group is refused, the newest items are returned and the next
   * refresh carries on from there; if the newest group is refused, this throws.
   */
  async function toItems(logs: VaultLog[]): Promise<ActivityItem[]> {
    // The RPC reports blockTimestamp as 0 on logs, so block times come from the blocks themselves.
    const times = new Map<bigint, Promise<number>>();
    const blockTime = (blockNumber: bigint) => {
      let time = times.get(blockNumber);
      if (!time) times.set(blockNumber, (time = client.getBlock({ blockNumber }).then((b) => Number(b.timestamp))));
      return time;
    };
    const items: ActivityItem[] = [];
    for (let i = 0; i < logs.length; i += ITEM_GROUP) {
      const group = await Promise.allSettled(
        logs.slice(i, i + ITEM_GROUP).map(async (log) => {
          const id = `${log.transactionHash}:${log.logIndex}`;
          const seen = known.get(id);
          if (seen?.blockNumber === Number(log.blockNumber)) return seen;
          const item = await toItem(log, blockTime);
          known.set(id, item);
          return item;
        }),
      );
      const failed = group.findIndex((r) => r.status === "rejected");
      for (const r of failed < 0 ? group : group.slice(0, failed)) if (r.status === "fulfilled") items.push(r.value);
      if (failed >= 0) {
        if (items.length === 0) throw (group[failed] as PromiseRejectedResult).reason;
        break;
      }
    }
    const current = new Set(logs.map((l) => `${l.transactionHash}:${l.logIndex}`));
    for (const id of known.keys()) if (!current.has(id)) known.delete(id);
    return items;
  }

  async function readPolAccrued(): Promise<bigint> {
    const accrued = await Promise.all(
      SKUS.map((s) => client.readContract({ address: vault, abi: creditVaultAbi, functionName: "polAccrued", args: [s.index] })),
    );
    return accrued.reduce((sum, x) => sum + x, 0n);
  }

  async function read(): Promise<ActivitySnapshot> {
    const [block, polAccrued] = await Promise.all([client.getBlockNumber({ cacheTime: 0 }), readPolAccrued()]);
    const head = Number(block);
    // A lagging RPC node must not move the feed back.
    if (snapshot && head < snapshot.latestBlock) return snapshot;

    const final = head - OVERLAP;
    const tail: VaultLogs = { all: [], events: [] };
    for (let from = cursor; from <= head; from += CHUNK * PARALLEL) {
      const starts = Array.from({ length: PARALLEL }, (_, n) => from + n * CHUNK).filter((b) => b <= head);
      const chunks = await Promise.all(starts.map((b) => fetchLogs(client, vault, b, Math.min(b + CHUNK - 1, head))));
      for (const chunk of chunks) {
        const done = filterBlocks(chunk, (b) => b <= final);
        addLogs(settled, done);
        settledEvents = [...settledEvents, ...done.events].slice(-maxItems);
        const recent = filterBlocks(chunk, (b) => b > final);
        tail.all.push(...recent.all);
        tail.events.push(...recent.events);
      }
      cursor = Math.max(cursor, Math.min(from + CHUNK * PARALLEL - 1, final) + 1);
    }

    const totals = structuredClone(settled);
    addLogs(totals, tail);
    const newest = [...settledEvents, ...tail.events]
      .sort((a, b) => Number(b.blockNumber - a.blockNumber) || b.logIndex - a.logIndex)
      .slice(0, maxItems);
    snapshot = {
      chainId: robinhoodChain.id,
      vault,
      latestBlock: head,
      items: await toItems(newest),
      updatedAt: Math.floor(Date.now() / 1000),
      scoreboard: toScoreboard(totals, polAccrued),
    };
    return snapshot;
  }

  return {
    refresh() {
      inflight ??= read().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}
