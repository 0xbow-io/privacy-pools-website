'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { Box, Button, styled, Typography } from '@mui/material';
import { chainData } from '~/config';
import { useAccountContext, useAuthContext } from '~/hooks';
import { ROUTER } from '~/utils';
import { isMovablePool, V2_MOVE_ENABLED } from '~/utils/v2Move';
import { listDeposits, splitTooSmall } from './list';
import { useMinimums } from './useMinimums';

/**
 * The one entry on a pool's page. It leads to the move page and says how many deposits are ready
 * there. It reads the account that is already loaded and asks nobody anything.
 */
export const MoveEntry = ({ chainId, asset }: { chainId: number; asset: string }) => {
  const { isLogged } = useAuthContext();
  const { poolAccountsByChainScope } = useAccountContext();
  const minimums = useMinimums();
  const { ready } = useMemo(
    () => splitTooSmall(listDeposits(poolAccountsByChainScope, chainData).ready, minimums),
    [poolAccountsByChainScope, minimums],
  );

  if (!V2_MOVE_ENABLED) return null;
  let text = 'Migrate your deposits to v2 without leaving this site.';
  if (!isMovablePool(chainId, asset)) text = 'v2 has no pool for this one. Your other deposits can migrate.';
  else if (isLogged && ready.length > 0)
    text = `${ready.length} ${ready.length === 1 ? 'deposit' : 'deposits'} can migrate to v2.`;

  return (
    <Bar data-testid='move-entry'>
      <Typography variant='body2'>{text}</Typography>
      <Button
        size='small'
        variant='contained'
        component={Link}
        href={ROUTER.moveToV2.base}
        data-testid='move-entry-button'
      >
        Migrate
      </Button>
    </Bar>
  );
};

const Bar = styled(Box)(({ theme }) => ({
  width: '100%',
  borderTop: '1px solid',
  borderColor: theme.palette.grey[900],
  padding: '1.2rem 1.6rem',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '1.2rem',
  '& > p': { flexGrow: 1 },
}));
