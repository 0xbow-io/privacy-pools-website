'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { Box, Button, styled, Typography } from '@mui/material';
import { usePublicClient } from 'wagmi';
import { useAccountContext, useModal } from '~/hooks';
import { ModalType } from '~/types';
import { ROUTER, zIndex } from '~/utils';
import { amountText } from './amount';
import { MOVE_CHAIN_ID } from './config';
import { blocksIn, findPublished, relayedBlocks } from './landing';
import { useLive } from './live';
import { assetOf, isOver, readPendingMove, writePendingMove, type PendingMove } from './pending';
import { isUnfinished } from './queue';
import { settleLanding, spendOf } from './settle';
import { useAmounts } from './useAmounts';
import { useMinimums } from './useMinimums';
import { usePendingMove } from './usePendingMove';
import { useSavedList } from './useQueue';
import { useLater } from './useSaved';
import { failedMoveBlock } from './wallet';

const WAIT_MS = 6_000;
/** Read again each time: recent blocks can still change. In Ethereum blocks. */
const RECENT = 100n;

/** Watches for the withdrawal, whatever page is open. */
const useWatchPendingMove = () => {
  const pending = usePendingMove();
  const client = usePublicClient({ chainId: pending?.chainId ?? MOVE_CHAIN_ID });
  const { accountService, addWithdrawal } = useAccountContext();
  const waiting = pending && !pending.landed && !pending.expired ? pending.published : null;
  const moveTx = pending?.moveTx;
  /** The block where our own wallet's transaction failed or was replaced. */
  const failedIn = useRef<bigint | null>(null);

  useEffect(() => {
    failedIn.current = null;
    if (!moveTx || !client) return;
    let stopped = false;
    const follow = async () => {
      while (!stopped) {
        const block = await failedMoveBlock(client, moveTx);
        if (stopped) return;
        failedIn.current = block;
        if (block !== null) return;
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      }
    };
    void follow();
    return () => {
      stopped = true;
    };
  }, [moveTx, client]);

  useEffect(() => {
    if (waiting === null || !client) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let from: bigint | undefined;
    const look = async () => {
      const move = readPendingMove();
      if (stopped || !move || move.published !== waiting) return;
      // Undefined when the read itself failed: that says nothing about the withdrawal.
      // A relayed one lands soon or never. The user's own can land however late it is.
      const last = move.sender ? undefined : move.fromBlock + relayedBlocks(move.chainId);
      // Any withdrawal of the same deposit ends the wait: a second one cannot land.
      const sought = { published: move.published, spent: spendOf(move.published)?.spent };
      const history = await findPublished(client, assetOf(move), sought, from ?? move.fromBlock, last).catch(
        () => undefined,
      );
      const found = history?.landed;
      const now = readPendingMove();
      if (stopped || now?.published !== waiting) return;
      if (found) {
        const landed = settleLanding(found, now, (withdrawal) => {
          if (accountService) addWithdrawal(accountService, withdrawal);
        });
        writePendingMove(landed ?? { ...now, expired: true, overtakenBy: found.value });
        return;
      }
      if (history) {
        const back = history.upTo - blocksIn(now.chainId, RECENT);
        from = back > now.fromBlock ? back : now.fromBlock;
      }
      if (history && isOver(now, history.upTo, failedIn.current)) {
        writePendingMove({ ...now, expired: true });
        return;
      }
      timer = setTimeout(look, WAIT_MS);
    };
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, client, accountService, addWithdrawal]);

  return pending;
};

/** The way back to a move that is not finished. It needs neither the v1 account nor a wallet. */
export const MoveResume = () => {
  const pending = useWatchPendingMove();
  const [later] = useLater();
  const { queue, locked } = useSavedList();
  const pathname = usePathname();
  const { modalOpen, setModalOpen } = useModal();
  const live = useLive();
  // Read here, on every page, so it is not the user who times it.
  useMinimums();
  useAmounts();
  const working = !pending && !!live?.working;
  const move = pending ?? (working ? null : later);
  const unfinished = locked || isUnfinished(queue);
  let text = 'Your migration to v2 is not finished';
  if (move) text = textOf(move);
  else if (working) text = live?.needsUser ? 'Your migration needs you' : 'Migrating to v2';
  else if (queue) {
    text = `${queue.items.filter(({ state }) => state === 'done').length} of ${queue.items.length} deposits are on v2`;
  }
  const goOn = move ? move.landed && move.recipient !== null && !move.shieldTx : !working && !locked;
  // The move page shows all of this itself.
  if ((!move && !working && !unfinished) || modalOpen !== ModalType.NONE || pathname === ROUTER.moveToV2.base)
    return null;

  return (
    <Bar role='status' data-testid='move-resume'>
      <Typography variant='body2'>{text}</Typography>
      <Button
        size='small'
        variant='contained'
        onClick={() => setModalOpen(ModalType.MOVE_TO_V2)}
        data-testid='move-resume-button'
      >
        {goOn ? 'Continue' : 'View'}
      </Button>
    </Bar>
  );
};

const textOf = (move: PendingMove): string => {
  const amount = amountText(move.received, assetOf(move));
  const direct = move.recipient === null;
  if (move.shieldTx) return `Shielding ${amount} on v2`;
  if (move.landed) return `${amount} ${direct ? 'is shielded on v2' : 'left v1 and is not shielded yet'}`;
  if (move.expired) return `Your ${amount} ${direct ? 'move' : 'withdrawal'} did not go through`;
  return `Migrating ${amount} to v2`;
};

const Bar = styled(Box)(({ theme }) => ({
  position: 'fixed',
  left: '50%',
  bottom: '1.6rem',
  transform: 'translateX(-50%)',
  zIndex: zIndex.HEADER,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '1.6rem',
  width: 'max-content',
  maxWidth: 'calc(100% - 3.2rem)',
  padding: '1rem 1.2rem 1rem 1.6rem',
  backgroundColor: theme.palette.background.paper,
  border: theme.palette.border.main,
  boxShadow: theme.shadows[5],
}));
