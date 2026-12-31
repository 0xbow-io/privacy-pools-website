'use client';

import { useQueries } from '@tanstack/react-query';
import { chainData, type PoolInfo } from '~/config';
import { aspClient } from '~/utils/aspClient';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';
import { v1MoveAsset } from './config';
import { minimumKey } from './list';
import type { Amounts } from './commonAmount';

const POOLS = Object.entries(chainData).flatMap(([id, { aspUrl, poolInfo }]) =>
  poolInfo.flatMap((pool: PoolInfo) => {
    const asset = v1MoveAsset(Number(id), pool.asset);
    return asset ? [{ chainId: Number(id), scope: pool.scope.toString(), aspUrl, key: minimumKey(asset) }] : [];
  }),
);

/**
 * The amounts of all deposits in every pool that can move, read once when the site loads like
 * useMinimums, whatever the user holds. The same query as useASP, so an open pool is not read twice.
 */
export const useAmounts = (): Amounts =>
  useQueries({
    queries: POOLS.map(({ chainId, scope, aspUrl }) => ({
      queryKey: ['asp_deposit_amounts', chainId, scope, aspUrl],
      queryFn: () => aspClient.fetchDepositAmounts(aspUrl, chainId, scope),
      enabled: V2_MOVE_ENABLED,
      staleTime: Infinity,
      gcTime: Infinity,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: false,
      retryOnMount: false,
    })),
    combine: collect,
  });

// Missing until it is read: then nothing is said about an amount.
const collect = (results: { data?: { amounts?: string[] } }[]): Amounts =>
  Object.fromEntries(
    results.flatMap(({ data }, index) => (Array.isArray(data?.amounts) ? [[POOLS[index].key, data.amounts]] : [])),
  );
