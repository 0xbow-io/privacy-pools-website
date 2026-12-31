'use client';

// The pick: every deposit by token, with its chain. What cannot move is folded away below.
import { useState } from 'react';
import Link from 'next/link';
import { Box, Button, Checkbox, Stack, styled, Typography } from '@mui/material';
import { chainData, type PoolInfo } from '~/config';
import { useAccountContext } from '~/hooks';
import { Card, Notice, OTHER_ACCOUNTS, Progress, Text, Title } from './MoveParts';
import { amountText } from './amount';
import { STAY_TEXT, type Ready, type Stays, type TooSmall } from './list';

export const chainName = ({ chainId }: PoolInfo): string => chainData[chainId]?.name ?? '';

/** Right after a move every status is read again: until then none of them says why a deposit cannot move. */
export const useChecking = (ready: Ready[]): boolean => {
  const { hasProcessedInitialDeposits, isLoading, poolAccountsByChainScope } = useAccountContext();
  const hasAny = Object.values(poolAccountsByChainScope).some((accounts) => accounts.length > 0);
  return hasAny && (!hasProcessedInitialDeposits || (isLoading && ready.length === 0));
};

type PickProps = { ready: Ready[]; small: TooSmall[]; stays: Stays[]; onPick: (picked: Ready[]) => void };

export const PickDeposits = ({ ready, small, stays, onPick }: PickProps) => {
  const { incompleteScopes } = useAccountContext();
  const checking = useChecking(ready);
  const [ids, setIds] = useState<string[]>([]);
  const picked = ready.filter(({ id }) => ids.includes(id));
  const toggle = (id: string) => setIds(ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);
  const nothing = stays.length === 0 && small.length === 0;
  const symbols = [...new Set([...ready, ...small].map(({ asset }) => asset.symbol))];
  return (
    <Card data-testid='move-list'>
      {incompleteScopes.length > 0 && (
        <Notice severity='warning'>
          Some pools did not load, so deposits may be missing here. Refresh to try again.
        </Notice>
      )}
      {checking && <Progress text='Checking your deposits' />}
      {!checking && ready.length === 0 && (
        <Text>
          {nothing ? 'No deposits in this account.' : 'No deposit is ready to move.'} {nothing && OTHER_ACCOUNTS}
        </Text>
      )}
      {!checking &&
        symbols.map((symbol) => (
          <Box key={symbol} width='100%' data-testid={`move-group-${symbol}`}>
            <Title>{symbol}</Title>
            {ready
              .filter(({ asset }) => asset.symbol === symbol)
              .map((one) => (
                <PickRow key={one.id} component='label' data-testid='move-pick'>
                  <Checkbox size='small' checked={ids.includes(one.id)} onChange={() => toggle(one.id)} />
                  <Label>{amountText(one.deposit.balance, one.asset)}</Label>
                  <Text>{chainName(one.pool)}</Text>
                </PickRow>
              ))}
            {small
              .filter(({ asset }) => asset.symbol === symbol)
              .map(({ id, deposit, asset, pool, minimum }) => (
                <PickRow key={id} data-testid='move-too-small' aria-disabled sx={{ cursor: 'default' }}>
                  <Checkbox size='small' disabled />
                  <Box flexGrow={1}>
                    <Label color='text.disabled'>{amountText(deposit.balance, asset)}</Label>
                    <Text sx={{ fontSize: '1.2rem' }}>Too small. The minimum is {amountText(minimum, asset)}.</Text>
                  </Box>
                  <Text>{chainName(pool)}</Text>
                </PickRow>
              ))}
          </Box>
        ))}
      {!checking && ready.length > 0 && (
        <>
          <Actions>
            {ready.length > 1 && (
              <Button fullWidth variant='contained' onClick={() => onPick(ready)} data-testid='move-all'>
                Move all {ready.length}
              </Button>
            )}
            <Button
              fullWidth
              variant={ready.length > 1 ? 'outlined' : 'contained'}
              disabled={ready.length > 1 && picked.length === 0}
              onClick={() => onPick(ready.length > 1 ? picked : ready)}
              data-testid='move-picked'
            >
              {ready.length > 1 ? `Move picked (${picked.length})` : 'Move it'}
            </Button>
          </Actions>
          {ready.length > 1 && <Text>To move only a part of a deposit, pick that one alone.</Text>}
        </>
      )}
    </Card>
  );
};

/** Folded, unless there is nothing else to show. */
export const Staying = ({ stays, open, onLeave }: { stays: Stays[]; open: boolean; onLeave?: () => void }) => (
  <Card component='details' open={open} data-testid='move-staying' sx={{ display: 'block' }}>
    <Summary>Cannot move now ({stays.length})</Summary>
    {stays.map(({ id, deposit, pool, reason }) => (
      <Box key={id} width='100%' marginTop='1.6rem' data-reason={reason}>
        <Stack direction='row' justifyContent='space-between' alignItems='center' gap='1.6rem'>
          <Label>
            {amountText(deposit.balance, { symbol: v1Name(pool), decimals: pool.assetDecimals ?? 18 })} on{' '}
            {chainName(pool)}
          </Label>
          <Button
            size='small'
            variant='outlined'
            component={Link}
            href={`/pools/${pool.chainId}/${pool.asset.toLowerCase()}`}
            onClick={onLeave}
          >
            Open pool
          </Button>
        </Stack>
        <Text>
          <strong>{STAY_TEXT[reason].title}.</strong> {STAY_TEXT[reason].text}
        </Text>
      </Box>
    ))}
  </Card>
);

const v1Name = (pool: PoolInfo): string => (pool.asset === 'BSCUSD' ? 'USDT' : pool.asset);

/** Stays in reach however long the list is. */
const Actions = styled(Stack)(({ theme }) => ({
  position: 'sticky',
  bottom: 0,
  zIndex: 1,
  flexDirection: 'row',
  gap: '0.8rem',
  width: '100%',
  padding: '0.8rem 0',
  '& > button': { padding: '0 0.8rem', whiteSpace: 'nowrap' },
  backgroundColor: theme.palette.background.default,
}));

const PickRow = styled(Stack)<{ component?: string }>(({ theme }) => ({
  flexDirection: 'row',
  alignItems: 'center',
  gap: '0.8rem',
  padding: '0.6rem 0',
  borderBottom: `1px solid ${theme.palette.divider}`,
  cursor: 'pointer',
}));

const Label = styled(Typography)({ fontSize: '1.4rem', fontWeight: 500, flexGrow: 1 });

const Summary = styled('summary')({ fontSize: '1.4rem', fontWeight: 600, cursor: 'pointer' });
