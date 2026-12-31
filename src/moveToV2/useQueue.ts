'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { useAccountContext } from '~/hooks';
import { createWithdrawalSecrets } from '~/utils';
import { spentHash } from '~/utils/ambire';
import { MOVE_CHAIN_ID } from './config';
import { readPendingMove, writePendingMove } from './pending';
import { lockList, patchItem, readList, subscribeList, unlockList, whatBecameOf } from './queue';
import { laterStore } from './saved';
import { rememberTry } from './settle';

const CLOSED = { queue: null, locked: false };
export const useList = () => useSyncExternalStore(subscribeList, readList, () => CLOSED);

/** On every page: opens the saved list with the v1 account, and takes up what was on its way. */
export const useSavedList = () => {
  const {
    accountService,
    hasProcessedInitialDeposits,
    isScopeComplete,
    poolAccountsByChainScope: accounts,
    seed,
  } = useAccountContext();
  const list = useList();
  const { queue } = list;

  useEffect(() => {
    if (seed === null) lockList();
    else void unlockList(seed);
  }, [seed]);

  useEffect(() => {
    if (!queue || !hasProcessedInitialDeposits || !accountService) return;
    let stopped = false;
    for (const item of queue.items) {
      if (!isScopeComplete(item.id.split('-')[1])) continue;
      const found = whatBecameOf(item, accounts, {
        pending: readPendingMove(),
        later: laterStore.read(),
        inTwoSteps: item.chainId !== MOVE_CHAIN_ID || queue.setup.way === 'two-steps',
      });
      if (found.change) {
        // The list changes, and this runs again for the others.
        patchItem(item.id, found.change);
        return;
      }
      if (!found.follow) continue;
      const { move, deposit } = found.follow;
      const { lastCommitment } = deposit;
      void createWithdrawalSecrets(accountService, lastCommitment)
        .then((secrets) => {
          if (stopped || readPendingMove()) return;
          rememberTry(move, { parentCommitment: lastCommitment, ...secrets, spent: spentHash(lastCommitment) });
          writePendingMove(move);
        })
        // Not known, so it does not say that it failed. Continue looks for it before it sends anything.
        .catch(() => undefined);
      return () => {
        stopped = true;
      };
    }
  }, [accountService, accounts, hasProcessedInitialDeposits, isScopeComplete, queue]);

  return list;
};
