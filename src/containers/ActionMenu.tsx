'use client';

import { Stack } from '@mui/material';
import { DepositAssetSelect, WithdrawAssetSelect } from '~/components';
import { MoveButton } from '~/moveToV2/MoveButton';

export const ActionMenu = ({ withMove = false }: { withMove?: boolean }) => {
  return (
    <Stack
      direction='row'
      gap={2}
      flexWrap='wrap'
      justifyContent='center'
      padding='0 1.6rem'
      // Side by side where they fit. On a phone the third takes a row of its own.
      sx={{ '& > *': { flex: '1 1 140px' } }}
      data-testid='action-menu'
    >
      <DepositAssetSelect />
      <WithdrawAssetSelect />
      {withMove && <MoveButton />}
    </Stack>
  );
};
