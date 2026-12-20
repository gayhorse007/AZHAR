"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useSendTransaction, useAccount } from "wagmi";
import { useCallback } from "react";
import type { Hex, PublicClient } from "viem";
import { SKUS, getVaultState, type SdkConfig, type UnsignedTx, type VaultState } from "@azhar/sdk";
import { VAULT } from "./config";

export function useSdkConfig(): SdkConfig | null {
  const client = usePublicClient();
  if (!VAULT || !client) return null;
  return { vault: VAULT, publicClient: client as PublicClient };
}

export function useVaultStates() {
  const cfg = useSdkConfig();
  return useQuery({
    queryKey: ["vault-states", VAULT],
    enabled: !!cfg,
    refetchInterval: 30_000,
    queryFn: async (): Promise<VaultState[]> => Promise.all(SKUS.map((s) => getVaultState(s.symbol, cfg!))),
  });
}

/** Send an SDK UnsignedTx with the connected wallet and wait for the receipt. */
export function useSendUnsigned() {
  const { sendTransactionAsync } = useSendTransaction();
  const client = usePublicClient();
  const { address, chainId } = useAccount();
  return useCallback(
    async (tx: UnsignedTx): Promise<Hex> => {
      if (!address) throw new Error("Connect a wallet first");
      // Never send to another network: the target addresses only exist on Robinhood Chain.
      if (chainId !== tx.chainId) throw new Error(`Switch your wallet to Robinhood Chain (${tx.chainId})`);
      const hash = await sendTransactionAsync({ to: tx.to, data: tx.data, value: tx.value });
      const receipt = await client!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
      return hash;
    },
    [address, chainId, client, sendTransactionAsync],
  );
}
