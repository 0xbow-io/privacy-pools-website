'use client';

// The first step: every deposit by token, each with its own amount. What cannot move is below.
import Link from 'next/link';
import {
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  InputAdornment,
  Stack,
  styled,
  TextField,
  Typography,
} from '@mui/material';
import { formatUnits } from 'viem';
import { chainData, type PoolInfo } from '~/config';
import { useAccountContext, useModal } from '~/hooks';
import { Footer, GroupTitle, HeadRow, PickRow, Small, totalsText } from './FlowParts';
import { Card, Notice, OTHER_ACCOUNTS, Progress, Text } from './MoveParts';
import { amountText, readPart } from './amount';
import { hasOneStep } from './config';
import { minimumKey, STAY_TEXT, type Minimums, type Ready, type Stays, type TooSmall } from './list';
import type { RareAmount } from './commonAmount';

/** Null when the amount is common, or nothing is known about it. */
export type RareOf = (ready: Ready, amount: bigint) => RareAmount | null;

export const chainName = ({ chainId }: { chainId: number }): string => chainData[chainId]?.name ?? '';
export const depositName = ({ chainId, name }: { chainId: number; name: number }): string =>
  `${chainName({ chainId })} · PA-${name}`;

/** Right after a move every status is read again: until then none of them says why a deposit cannot move. */
export const useChecking = (ready: Ready[]): boolean => {
  const { hasProcessedInitialDeposits, isLoading, poolAccountsByChainScope } = useAccountContext();
  const hasAny = Object.values(poolAccountsByChainScope).some((accounts) => accounts.length > 0);
  return hasAny && (!hasProcessedInitialDeposits || (isLoading && ready.length === 0));
};

type PickProps = {
  ready: Ready[];
  small: TooSmall[];
  stays: Stays[];
  minimums: Minimums;
  /** Which are picked. */
  ids: string[];
  setIds: (ids: string[]) => void;
  /** What was typed for each. Nothing typed is all of it. */
  amounts: Record<string, string>;
  setAmount: (id: string, value: string) => void;
  rareOf: RareOf;
  onContinue: (picked: Ready[]) => void;
};

export const PickDeposits = ({
  ready,
  small,
  stays,
  minimums,
  ids,
  setIds,
  amounts,
  setAmount,
  rareOf,
  onContinue,
}: PickProps) => {
  const { incompleteScopes } = useAccountContext();
  const checking = useChecking(ready);
  const picked = ready.filter(({ id }) => ids.includes(id));
  const partOf = ({ id, deposit: { balance }, asset }: Ready) =>
    readPart(amounts[id], balance, asset, minimums[minimumKey(asset)]);
  const all = picked.length === ready.length;
  const nothing = stays.length === 0 && small.length === 0;
  const symbols = [...new Set([...ready, ...small].map(({ asset }) => asset.symbol))];
  const toggle = (id: string) => setIds(ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);
  const missing = incompleteScopes.length > 0 && (
    <Notice severity='warning'>Some pools did not load, so deposits may be missing here. Refresh to try again.</Notice>
  );
  if (checking) {
    return (
      <>
        {missing}
        <Progress text='Checking your deposits' />
      </>
    );
  }
  return (
    <Stack width='100%' gap='2rem' data-testid='move-list'>
      {missing}
      <Text>
        {ready.length > 0
          ? 'Every v1 deposit that can move, from all your pools and chains. Change an amount to move only part of a deposit.'
          : nothing
            ? `No deposits in this account. ${OTHER_ACCOUNTS}`
            : 'No deposit is ready to move.'}
      </Text>
      {symbols.length > 0 && (
        <Box width='100%'>
          {ready.length > 0 && (
            <HeadRow>
              <FormControlLabel
                sx={{ margin: 0, gap: '0.4rem' }}
                control={
                  <Checkbox
                    size='small'
                    checked={all}
                    indeterminate={!all && picked.length > 0}
                    onChange={() => setIds(all ? [] : ready.map(({ id }) => id))}
                  />
                }
                label={
                  <Typography fontSize='1.4rem' fontWeight={600}>
                    Select all {ready.length}
                  </Typography>
                }
                data-testid='move-all'
              />
              <Text sx={{ display: { xs: 'none', sm: 'block' } }}>Amount to migrate</Text>
            </HeadRow>
          )}
          {symbols.map((symbol) => (
            <Box key={symbol} width='100%' data-testid={`move-group-${symbol}`}>
              <GroupTitle>{symbol}</GroupTitle>
              {ready
                .filter(({ asset }) => asset.symbol === symbol)
                .map((one) => (
                  <Pick
                    key={one.id}
                    one={one}
                    on={ids.includes(one.id)}
                    typed={amounts[one.id]}
                    part={partOf(one)}
                    rareOf={rareOf}
                    onToggle={() => toggle(one.id)}
                    onType={(value) => setAmount(one.id, value)}
                  />
                ))}
              {small
                .filter(({ asset }) => asset.symbol === symbol)
                .map(({ id, deposit, asset, minimum }) => (
                  <PickRow key={id} data-testid='move-too-small' aria-disabled>
                    <Checkbox size='small' disabled />
                    <Box minWidth={0}>
                      <Balance color='text.disabled'>{amountText(deposit.balance, asset)}</Balance>
                      <Small>
                        {depositName(deposit)} · Too small. The minimum is {amountText(minimum, asset)}.
                      </Small>
                    </Box>
                  </PickRow>
                ))}
            </Box>
          ))}
        </Box>
      )}
      {stays.length > 0 && <Staying stays={stays} open={ready.length === 0} />}
      {ready.length > 0 && (
        <Footer>
          <Box>
            <Typography fontSize='1.4rem' fontWeight={600} data-testid='move-picked'>
              {picked.length} of {ready.length} selected
            </Typography>
            <Small>
              {totalsText(picked.map((one) => ({ asset: one.asset, amount: partOf(one).amount ?? 0n }))) ||
                'Nothing picked yet'}
            </Small>
          </Box>
          <Button
            variant='contained'
            disabled={picked.length === 0 || picked.some((one) => partOf(one).problem !== undefined)}
            onClick={() => onContinue(picked)}
            data-testid='move-next'
          >
            Continue
          </Button>
        </Footer>
      )}
    </Stack>
  );
};

type PickOneProps = {
  one: Ready;
  on: boolean;
  typed: string | undefined;
  part: ReturnType<typeof readPart>;
  rareOf: RareOf;
  onToggle: () => void;
  onType: (value: string) => void;
};

const Pick = ({ one, on, typed, part, rareOf, onToggle, onType }: PickOneProps) => {
  const { asset, deposit } = one;
  const { balance } = deposit;
  const whole = formatUnits(balance, asset.decimals);
  const { amount, problem } = part;
  const rest = amount === undefined ? 0n : balance - amount;
  const rare = on && amount !== undefined ? rareOf(one, amount) : null;
  const instead = rare?.instead ?? null;
  const name = `${amountText(balance, asset)}, ${depositName(deposit)}`;
  return (
    <PickRow data-testid='move-pick' data-id={one.id}>
      <Checkbox size='small' checked={on} onChange={onToggle} inputProps={{ 'aria-label': name }} />
      <Box minWidth={0} onClick={onToggle} sx={{ cursor: 'pointer' }}>
        <Balance>{amountText(balance, asset)}</Balance>
        <Small>
          {depositName(deposit)} · {hasOneStep(asset) ? 'One transaction' : 'Two steps'}
        </Small>
      </Box>
      <Box className='amount'>
        <TextField
          size='small'
          fullWidth
          disabled={!on}
          value={typed ?? whole}
          onChange={(event) => onType(event.target.value)}
          error={on && problem !== undefined}
          helperText={on ? (problem ?? (rest > 0n ? `${amountText(rest, asset)} stays in v1` : undefined)) : undefined}
          slotProps={{
            htmlInput: {
              'data-testid': 'move-amount-input',
              'aria-label': `Amount to migrate of ${name}`,
              inputMode: 'decimal',
              autoComplete: 'off',
            },
            input: {
              sx: { paddingRight: '0.6rem' },
              endAdornment: (
                <InputAdornment position='end'>
                  <Typography fontSize='1.3rem' color='text.secondary' marginRight='0.8rem'>
                    {asset.symbol}
                  </Typography>
                  <Button
                    size='small'
                    disabled={!on}
                    onClick={() => onType(whole)}
                    sx={{ minWidth: 0, fontSize: '1.2rem', padding: '0.2rem 0.6rem' }}
                    data-testid='move-max'
                  >
                    Max
                  </Button>
                </InputAdornment>
              ),
            },
          }}
        />
      </Box>
      {rare && (
        <Stack className='wide' direction='row' flexWrap='wrap' alignItems='center' gap='0.4rem 1.2rem'>
          <Small sx={{ color: 'warning.dark' }} data-testid='move-rare'>
            Few v1 deposits have this amount, so it is easier to trace back to yours.
          </Small>
          {instead !== null && (
            <Button
              size='small'
              onClick={() => onType(formatUnits(instead, asset.decimals))}
              sx={{ minWidth: 0, fontSize: '1.2rem', padding: '0.2rem 0.6rem' }}
              data-testid='move-common'
            >
              Use {formatUnits(instead, asset.decimals)} {asset.symbol}
            </Button>
          )}
        </Stack>
      )}
    </PickRow>
  );
};

/** Folded, unless there is nothing else to show. */
const Staying = ({ stays, open }: { stays: Stays[]; open: boolean }) => (
  <Card component='details' open={open} data-testid='move-staying' sx={{ display: 'block' }}>
    <Summary>Cannot migrate now ({stays.length})</Summary>
    {stays.map(({ id, deposit, pool, reason }) => (
      <Stack
        key={id}
        direction='row'
        flexWrap='wrap'
        justifyContent='space-between'
        alignItems='center'
        gap='0.8rem 1.6rem'
        marginTop='1.2rem'
        data-reason={reason}
      >
        <Box flex='1 1 22rem'>
          <Typography fontSize='1.4rem' fontWeight={500}>
            {amountText(deposit.balance, v1Units(pool))} on {chainName(pool)}
          </Typography>
          <Small>
            <strong>{STAY_TEXT[reason].title}.</strong> {STAY_TEXT[reason].text}
          </Small>
        </Box>
        <OpenPool pool={pool} />
      </Stack>
    ))}
  </Card>
);

const OpenPool = ({ pool }: { pool: PoolInfo }) => {
  const { closeModal } = useModal();
  return (
    <Button
      size='small'
      variant='outlined'
      component={Link}
      href={`/pools/${pool.chainId}/${pool.asset.toLowerCase()}`}
      onClick={closeModal}
      sx={{ flexShrink: 0 }}
    >
      Open pool
    </Button>
  );
};

/** What v1 calls the asset of a pool, also of one that v2 does not have. */
export const v1Units = (pool: PoolInfo) => ({
  symbol: pool.asset === 'BSCUSD' ? 'USDT' : pool.asset,
  decimals: pool.assetDecimals ?? 18,
});

const Balance = styled(Typography)({ fontSize: '1.6rem', fontWeight: 600 });

const Summary = styled('summary')({ fontSize: '1.4rem', fontWeight: 600, cursor: 'pointer' });
