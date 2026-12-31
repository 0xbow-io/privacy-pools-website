'use client';

import { useEffect, useMemo } from 'react';
import { Button, styled } from '@mui/material';
import { chainData } from '~/config';
import { useAccountContext, useModal } from '~/hooks';
import { ModalType } from '~/types';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';
import { listDeposits } from './list';

/** Next to Deposit and Withdraw. There whenever v1 holds something: the modal says why it cannot move. */
export const MoveButton = () => {
  const { poolAccountsByChainScope: accounts } = useAccountContext();
  const { setModalOpen } = useModal();
  const hasDeposits = useMemo(() => {
    const { ready, stays } = listDeposits(accounts, chainData);
    return ready.length + stays.length > 0;
  }, [accounts]);
  const shown = V2_MOVE_ENABLED && hasDeposits;

  // Our own files, so the modal opens at once.
  useEffect(() => {
    if (shown) void import('./MoveModal').catch(() => undefined);
  }, [shown]);

  if (!shown) return null;
  return (
    <BlackButton fullWidth onClick={() => setModalOpen(ModalType.MOVE_TO_V2)} data-testid='move-button'>
      Move to v2
    </BlackButton>
  );
};

/** As Deposit and Withdraw have it. */
const BlackButton = styled(Button)(({ theme }) => ({
  minWidth: '140px',
  backgroundColor: theme.palette.common.black,
  color: theme.palette.common.white,
  fontWeight: 500,
  height: '40px',
  borderRadius: '4px',
  border: 'none',
  '&:hover': {
    backgroundColor: theme.palette.grey[900],
  },
}));
