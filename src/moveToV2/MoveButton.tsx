'use client';

import { useEffect, useMemo } from 'react';
import { Button, styled } from '@mui/material';
import { chainData } from '~/config';
import { useAccountContext, useModal } from '~/hooks';
import { ModalType } from '~/types';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';
import { listDeposits, minimumKey, splitTooSmall } from './list';
import { useMinimums } from './useMinimums';

/** Between Deposit and Withdraw, and bigger. There whenever v1 holds something: the modal says why it cannot move. */
export const MoveButton = () => {
  const { poolAccountsByChainScope: accounts } = useAccountContext();
  const { setModalOpen } = useModal();
  const minimums = useMinimums();
  const { can, has } = useMemo(() => {
    const { ready, stays } = listDeposits(accounts, chainData);
    // Not counted before its minimum is known.
    const known = ready.filter(({ asset }) => minimums[minimumKey(asset)] !== undefined);
    return { can: splitTooSmall(known, minimums).ready.length, has: ready.length + stays.length };
  }, [accounts, minimums]);
  const shown = V2_MOVE_ENABLED && has > 0;

  // Our own files, so the modal opens at once.
  useEffect(() => {
    if (shown) void import('./MoveModal').catch(() => undefined);
  }, [shown]);

  if (!shown) return null;
  return (
    <BigButton onClick={() => setModalOpen(ModalType.MOVE_TO_V2)} data-testid='move-button'>
      <span>Migrate</span>
      <small>{can > 0 ? `${can} ${can === 1 ? 'deposit' : 'deposits'} can move to v2` : 'to v2'}</small>
    </BigButton>
  );
};

const BigButton = styled(Button)(({ theme }) => ({
  minWidth: 'max-content',
  height: '64px',
  padding: '0 2.4rem',
  whiteSpace: 'nowrap',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.2rem',
  backgroundColor: theme.palette.common.black,
  color: theme.palette.common.white,
  borderRadius: '4px',
  border: 'none',
  '& span': { fontSize: '1.8rem', fontWeight: 600, lineHeight: 1.1 },
  '& small': { fontSize: '1.2rem', fontWeight: 400, opacity: 0.85, textTransform: 'none' },
  '&:hover': { backgroundColor: theme.palette.grey[900] },
  // First on a phone, on a row of its own.
  '&&': { flex: '1.6 1 200px' },
  '@media (max-width: 600px)': { '&&': { flexBasis: '100%', order: -1 } },
}));
