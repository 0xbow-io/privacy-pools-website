'use client';

import { useQueries } from '@tanstack/react-query';
import { useConfig } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';
import { MOVE_CHAINS } from './config';
import { readMinimums } from './route';
import type { Minimums } from './list';
import type { PublicClient } from 'viem';

const CHAIN_IDS = Object.keys(MOVE_CHAINS).map(Number);

/**
 * The least v2 takes of each asset, so a deposit that is too small says so before it is picked.
 *
 * Every asset on every chain, read once when the site loads (MoveResume is on every page), with or
 * without an account. So it says nothing about the user, and the modal has it by the time it opens.
 */
export const useMinimums = (): Minimums => {
  const config = useConfig();
  return useQueries({
    queries: CHAIN_IDS.map((chainId) => ({
      queryKey: ['v2_move_minimums', chainId],
      queryFn: () => readMinimums(getPublicClient(config, { chainId }) as PublicClient, chainId),
      enabled: V2_MOVE_ENABLED,
      staleTime: Infinity,
      gcTime: Infinity,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retryOnMount: false,
    })),
    combine: collect,
  });
};

// Missing until it is read: then the deposit can be picked, and the review still checks it.
const collect = (results: { data?: Minimums }[]): Minimums => Object.assign({}, ...results.map(({ data }) => data));
