'use client';

// The last step: each deposit and how far it got. Then what is on v2, and what is still in v1.
import { type ReactNode } from 'react';
import { CheckmarkFilled, CircleDash, ErrorFilled } from '@carbon/icons-react';
import { Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { useAccount } from 'wagmi';
import { V2_APP_URL } from '~/utils/v2Link';
import { Footer, RunRow, Small, totalsText } from './FlowParts';
import { DestinationRow, DoneNote } from './MoveFields';
import { Card, Notice, Row, Rows, Text, Title } from './MoveParts';
import { depositName, v1Units } from './PickDeposits';
import { amountText } from './amount';
import { moveAsset } from './config';
import type { Ready, Stays, TooSmall } from './list';
import type { Queue, QueueItem } from './queue';

export type RowState = QueueItem['state'] | 'now';

const assetOf = ({ chainId, symbol }: QueueItem) => moveAsset(chainId, symbol)!;

const ROW_TEXT: Record<RowState, string> = {
  waiting: 'Waiting its turn',
  now: 'On its way',
  done: 'On v2, waiting for approval',
  failed: 'Did not go through. It is still in v1.',
  later: 'Left v1, not shielded yet',
  returned: 'Sent back to your wallet',
};

type QueueProps = {
  queue: Queue;
  inModal: boolean;
  /** The one on its way. */
  activeId: string | null;
  /** The card of that one, under its row. */
  active: ReactNode;
  /** The next ones start by themselves. */
  running: boolean;
  /** Nothing can be started now: something else runs, or the account is still loading. */
  held: boolean;
  /** The fee a failed one would have now. */
  feeOf: (item: QueueItem) => string | null;
  onRetry: (item: QueueItem) => void;
  onContinue: () => void;
  onStop: () => void;
  onLeave: () => void;
  onHide: () => void;
};

export const MoveQueue = ({
  queue: { items },
  inModal,
  activeId,
  active,
  running,
  held,
  feeOf,
  onRetry,
  onContinue,
  onStop,
  onLeave,
  onHide,
}: QueueProps) => {
  const stateOf = ({ id, state }: QueueItem): RowState => (id === activeId ? 'now' : state);
  const done = items.filter(({ state }) => state === 'done').length;
  const next = items.filter((item) => stateOf(item) === 'waiting').length;
  return (
    <>
      <Typography fontSize='1.6rem' fontWeight={600} role='status' data-testid='move-count'>
        {done} of {items.length} done
      </Typography>
      <Box width='100%' data-testid='move-queue'>
        {items.map((item) => {
          const state = stateOf(item);
          const fee = state === 'failed' ? feeOf(item) : null;
          return (
            <RunRow key={item.id} data-testid='move-queue-item' data-state={state} data-id={item.id}>
              <Stack direction='row' alignItems='center' flexWrap='wrap' gap='0.8rem 1.2rem' width='100%'>
                <StateIcon state={state} />
                <Box flex='1 1 14rem' minWidth={0}>
                  <Typography fontSize='1.6rem' fontWeight={600}>
                    {amountText(item.amount, assetOf(item))}
                  </Typography>
                  <Small>{depositName(item)}</Small>
                </Box>
                <Box
                  flex={{ xs: '1 1 100%', sm: '0 1 auto' }}
                  paddingLeft={{ xs: '3.2rem', sm: 0 }}
                  textAlign={{ xs: 'left', sm: 'right' }}
                >
                  <Typography fontSize='1.4rem' color={state === 'waiting' ? 'text.secondary' : 'text.primary'}>
                    {state === 'waiting' && !running ? 'Not started' : ROW_TEXT[state]}
                  </Typography>
                </Box>
                {state === 'failed' && (
                  <Button
                    size='small'
                    variant='outlined'
                    disabled={held}
                    onClick={() => onRetry(item)}
                    sx={{ flexShrink: 0, marginLeft: { xs: '3.2rem', sm: 0 } }}
                    data-testid='move-retry'
                  >
                    Try again
                  </Button>
                )}
              </Stack>
              {state === 'failed' && (item.text || fee) && (
                <Small sx={{ paddingLeft: '3.2rem' }}>
                  {item.text} {fee && `Relayer fee now: ${fee}.`}
                </Small>
              )}
              {state === 'now' && (
                <Stack width='100%' gap='1.2rem' paddingLeft={{ xs: 0, sm: '3.2rem' }} marginTop='1.2rem'>
                  {active}
                </Stack>
              )}
            </RunRow>
          );
        })}
      </Box>
      {running && (
        <Notice severity='info'>
          {inModal
            ? 'You can close this. The bar at the bottom brings it back. If you reload, sign in to v1 again and the list is still here.'
            : 'Stay on this page, it goes on by itself. If you reload, sign in to v1 again and the list is still here.'}
        </Notice>
      )}
      {running && next > 0 && (
        <Button size='small' variant='outlined' onClick={onStop} data-testid='move-stop'>
          Stop after this one
        </Button>
      )}
      <Footer>
        {running ? (
          <Small sx={{ flex: '1 1 20rem' }}>Keep this site open until every deposit shows done.</Small>
        ) : (
          <Button variant='outlined' disabled={activeId !== null} onClick={onLeave} data-testid='move-leave'>
            {next > 0 ? 'Leave the rest in v1' : 'Leave it in v1'}
          </Button>
        )}
        {!running && next > 0 && (
          <Button variant='contained' disabled={held} onClick={onContinue} data-testid='move-go-on'>
            Continue
          </Button>
        )}
        {running && inModal && (
          <Button variant='outlined' onClick={onHide} data-testid='move-hide'>
            Hide
          </Button>
        )}
      </Footer>
    </>
  );
};

const StateIcon = ({ state }: { state: RowState }) => {
  const color = { done: 'success.main', failed: 'error.main', later: 'warning.main' }[state as string];
  return (
    <Box display='flex' width='2rem' justifyContent='center' color={color ?? 'text.disabled'} aria-hidden>
      {state === 'done' && <CheckmarkFilled size={20} />}
      {state === 'now' && <CircularProgress size='1.8rem' />}
      {(state === 'failed' || state === 'later') && <ErrorFilled size={20} />}
      {(state === 'waiting' || state === 'returned') && <CircleDash size={20} />}
    </Box>
  );
};

type DoneProps = {
  queue: Queue;
  ready: Ready[];
  small: TooSmall[];
  stays: Stays[];
  /** The statuses are read again after a move. Until then nothing is said about the rest. */
  checking: boolean;
  onMore: () => void;
  onClose: (() => void) | null;
};

export const MoveDone = ({ queue: { items, setup }, ready, small, stays, checking, onMore, onClose }: DoneProps) => {
  const { address } = useAccount();
  const done = items.filter(({ state }) => state === 'done');
  const others = items.filter(({ state }) => state !== 'done');
  const { destination } = setup;
  const locked = small.length + stays.length;
  return (
    <Stack width='100%' gap='2rem' data-testid='move-done'>
      <Stack direction='row' alignItems='center' gap='1.2rem'>
        {done.length > 0 && (
          <Box display='flex' color='success.main'>
            <CheckmarkFilled size={32} />
          </Box>
        )}
        <Typography fontSize='2rem' fontWeight={600} role='status'>
          {done.length === 0
            ? 'Nothing is on v2 yet'
            : `${done.length} ${done.length === 1 ? 'deposit is' : 'deposits are'} on v2`}
        </Typography>
      </Stack>
      {done.length > 0 && (
        <>
          <Rows>
            <Row
              name='Now on v2'
              value={totalsText(done.map((item) => ({ asset: assetOf(item), amount: item.received })))}
            />
            <DestinationRow destination={destination} wallet={address} />
            <Row name='Status' value='Waiting for approval. v2 shows when each one is approved.' />
          </Rows>
          <DoneNote destination={destination.kind === 'wallet' ? undefined : destination} />
        </>
      )}
      {others.length > 0 && (
        <Rows>
          {others.map((item) => (
            <Row
              key={item.id}
              name={`${amountText(item.received, assetOf(item))}, ${depositName(item)}`}
              value={ROW_TEXT[item.state]}
            />
          ))}
        </Rows>
      )}
      {!checking && ready.length + locked > 0 && (
        <Card data-testid='move-still-in-v1'>
          <Title>Still in v1</Title>
          <Stack width='100%' gap='1rem'>
            {ready.map(({ id, deposit, pool }) => (
              <Row key={id} name={depositName(deposit)} value={amountText(deposit.balance, v1Units(pool))} />
            ))}
            {locked > 0 && (
              <Row name='Cannot migrate now' value={`${locked} ${locked === 1 ? 'deposit' : 'deposits'}`} />
            )}
          </Stack>
        </Card>
      )}
      {checking && <Text>Checking what is still in v1.</Text>}
      <Footer>
        <Button variant='outlined' onClick={onMore} data-testid='move-more'>
          {ready.length > 0 ? 'Migrate more' : 'Back to the list'}
        </Button>
        <Stack direction='row' gap='1.2rem' sx={{ '& > *': { height: '4.4rem' } }}>
          {onClose && (
            <Button variant='outlined' onClick={onClose} data-testid='move-close-done'>
              Close
            </Button>
          )}
          <Button variant='contained' href={V2_APP_URL} target='_blank' rel='noopener noreferrer'>
            Open v2
          </Button>
        </Stack>
      </Footer>
    </Stack>
  );
};
