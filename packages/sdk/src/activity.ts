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

export interface ActivitySnapshot {
  chainId: number;
  vault: Address;
  /** Last block scanned. */
  latestBlock: number;
  /** When the chain was last read, unix seconds. */
  updatedAt: number;
  /** Newest first. */
  items: ActivityItem[];
}

export interface ActivityFeedOptions {
  /** First block to scan. Defaults to the mainnet vault's deployment; set it when `vault` is an older deployment. */
  fromBlock?: number;
  /** Most events kept. Default 200. */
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
/** Recent blocks read again on every refresh, so a reorganised tail is replaced. */
const OVERLAP = 300;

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
  return parseEventLogs({ abi: creditVaultAbi, eventName: [...EVENTS], logs, strict: true });
}
type VaultLog = Awaited<ReturnType<typeof fetchLogs>>[number];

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
 * Live feed of CreditVault mints, redemptions, GPU spends and POL events, read with eth_getLogs.
 * The first refresh scans back until it has `maxItems` events or reaches `fromBlock`; later ones read only new blocks.
 * State is in memory only.
 */
export function createActivityFeed(config: SdkConfig = {}, options: ActivityFeedOptions = {}): ActivityFeed {
  const { vault, client } = resolveConfig(config);
  const start = options.fromBlock ?? VAULT_DEPLOY_BLOCK;
  const maxItems = options.maxItems ?? 200;
  let snapshot: ActivitySnapshot | undefined;
  let inflight: Promise<ActivitySnapshot> | undefined;

  async function toItems(logs: VaultLog[], known: ActivityItem[]): Promise<ActivityItem[]> {
    // The RPC reports blockTimestamp as 0 on logs, so block times come from the blocks themselves.
    const times = new Map<string, Promise<number>>();
    const knownById = new Map(known.map((i) => [i.id, i]));
    return Promise.all(
      logs.map(async (log): Promise<ActivityItem> => {
        const id = `${log.transactionHash}:${log.logIndex}`;
        const seen = knownById.get(id);
        if (seen && seen.blockNumber === Number(log.blockNumber)) return seen;
        const d = decode(log);
        const sku = SKUS[d.sku];
        if (!sku) throw new Error(`Unknown SKU index in ${log.eventName}: ${d.sku}`);
        const key = log.blockNumber.toString();
        let time = times.get(key);
        if (!time) times.set(key, (time = client.getBlock({ blockNumber: log.blockNumber }).then((b) => Number(b.timestamp))));
        const [timestamp, wallet] = await Promise.all([
          time,
          d.wallet ?? client.getTransaction({ hash: log.transactionHash }).then((t) => t.from),
        ]);
        return {
          id,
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
      }),
    );
  }

  async function read(): Promise<ActivitySnapshot> {
    const head = Number(await client.getBlockNumber({ cacheTime: 0 }));
    const previous = snapshot;
    const floor = previous ? Math.max(start, previous.latestBlock - OVERLAP) : start;
    const logs: VaultLog[] = [];
    // Newest range first, so a long history stops once enough events are found.
    for (let to = head; to >= floor && logs.length < maxItems; to -= CHUNK) {
      logs.push(...(await fetchLogs(client, vault, Math.max(floor, to - CHUNK + 1), to)));
    }
    logs.sort((a, b) => Number(b.blockNumber - a.blockNumber) || b.logIndex - a.logIndex);
    const kept = previous?.items.filter((i) => i.blockNumber < floor) ?? [];
    const fresh = await toItems(logs.slice(0, maxItems), previous?.items ?? []);
    snapshot = {
      chainId: robinhoodChain.id,
      vault,
      // A lagging RPC node must not move the cursor back.
      latestBlock: Math.max(head, previous?.latestBlock ?? 0),
      updatedAt: Math.floor(Date.now() / 1000),
      items: head < floor && previous ? previous.items : [...fresh, ...kept].slice(0, maxItems),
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
