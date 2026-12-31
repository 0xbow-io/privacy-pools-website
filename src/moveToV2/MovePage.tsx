'use client';

// Every v1 deposit of the open account in one place: choose, say where it goes, review once, then one
// after another. The page and the modal (MoveModal.tsx) both show it.
import { useEffect, useMemo, useState } from 'react';
import { Box, Button, Stack, styled, Typography } from '@mui/material';
import { formatUnits, type Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { chainData, type PoolInfo } from '~/config';
import { useAccountContext, useAuthContext, useChainContext, useModal } from '~/hooks';
import { ModalType } from '~/types';
import { V2_APP_URL } from '~/utils/v2Link';
import { V2_MOVE_URL } from '~/utils/v2Move';
import { FLOW_PADDING, FlowHeader, Footer } from './FlowParts';
import { DoneNote, registerNote, V1KeyAccount } from './MoveFields';
import {
  Card,
  LoudCard,
  OTHER_ACCOUNTS,
  ProblemNotice,
  Progress,
  Row,
  Rows,
  SignInButton,
  Text,
  Title,
  Wallets,
} from './MoveParts';
import { MoveDone, MoveQueue } from './MoveQueue';
import { feeText, isAgreed, MoveReview, type Agreed, type Reviewed } from './MoveReview';
import { MoveSetup, useMoveSetup, type Setup } from './MoveSetup';
import { NotShielded, OneMove, type Ending, type MoveState } from './OneMove';
import { PickDeposits, useChecking, type RareOf } from './PickDeposits';
import { amountText } from './amount';
import { rareAmount } from './commonAmount';
import { MOVE_CHAIN_ID, NATIVE_ASSET, V1_MIGRATOR } from './config';
import { listDeposits, minimumKey, splitTooSmall, type Ready } from './list';
import { useLive, writeLive } from './live';
import { loadMigratorDeployment } from './migrator';
import { OneStepUnavailable, quoteOneStep } from './oneStep';
import { encodePendingMove } from './pending';
import { CHANGED, isUnfinished, patchItem, readQueue, writeQueue, type QueueItem } from './queue';
import { MoveRefusal } from './refusal';
import { registerAccount } from './register';
import { isOneStep, receivedOf, reviewMove, reviewOneStep } from './review';
import { dropLater, shieldedAsset, shieldedStore, shieldNow, type Shielded } from './saved';
import { useAmounts } from './useAmounts';
import { useMinimums } from './useMinimums';
import { useMoveSession } from './useMoveSession';
import { usePendingMove } from './usePendingMove';
import { useList } from './useQueue';
import { useRun } from './useRun';
import { useLater, useShielded } from './useSaved';
import { deployMigrator, ethAtLeast, priceDeployment } from './wallet';
import type { Outcome } from './round';

type Stage =
  /** The choice, or the list once there is one. */
  | { name: 'pick' }
  | { name: 'setup'; picked: Ready[] }
  /** The one-step contract is not on chain: what putting it there will likely cost. */
  | { name: 'deploy'; picked: Ready[]; agreed: Setup; gasWei: bigint }
  /** The v2 account has to be created before anything can go to it in one step. */
  | { name: 'register'; picked: Ready[]; agreed: Setup }
  | { name: 'review'; picked: Ready[]; agreed: Setup; reviewed: Reviewed[] };

const PICK: Stage = { name: 'pick' };

export const MovePage = () => {
  const live = useLive();
  const { setModalOpen } = useModal();
  // Two of them would both act on the same move.
  if (!live?.working) return <MoveFlow />;
  return (
    <Page data-testid='move-elsewhere'>
      <Typography variant='h5' component='h1' fontWeight='bold'>
        Migrate to v2
      </Typography>
      <Card>
        <Text>Your deposits are on their way.</Text>
        <Button fullWidth variant='contained' onClick={() => setModalOpen(ModalType.MOVE_TO_V2)}>
          View
        </Button>
      </Card>
    </Page>
  );
};

export const MoveFlow = ({ inModal = false }: { inModal?: boolean }) => {
  const { closeModal } = useModal();
  const config = useConfig();
  const { address } = useAccount();
  const { isLogged } = useAuthContext();
  const { selectedRelayer } = useChainContext();
  const account = useAccountContext();
  const { poolAccountsByChainScope: accounts, seed } = account;
  const minimums = useMinimums();
  const amounts = useAmounts();
  const rareOf: RareOf = ({ asset, deposit: { balance } }, amount) =>
    rareAmount(amounts[minimumKey(asset)], { balance, amount, minimum: minimums[minimumKey(asset)] });
  const { ready, small, stays } = useMemo(() => {
    const { ready: approved, stays } = listDeposits(accounts, chainData);
    return { ...splitTooSmall(approved, minimums), stays };
  }, [accounts, minimums]);
  const checking = useChecking(ready);
  const pending = usePendingMove();
  const later = useLater();
  const shielded = useShielded();
  const { queue, locked } = useList();
  const session = useMoveSession();
  const setup = useMoveSetup(address, seed);
  const { busy, setBusy, problem, setProblem, run } = useRun();
  const [stage, setStage] = useState<Stage>(PICK);
  /** What the user confirmed on this page, by deposit. Only those go by themselves, never a saved list. */
  const [agreed, setAgreed] = useState<Record<string, Agreed>>({});
  /** A new number for each move that starts, also of the same deposit. */
  const [tries, setTries] = useState(0);

  /**
   * A move a reload found, with its deposit when the list has it. It stays on screen until it says how
   * it ended, even once nothing is saved.
   */
  const [following, setFollowing] = useState<{ id: string | null } | null>(null);
  const turn = queue?.items.find(({ id, state }) => state === 'waiting' && agreed[id]);
  const moving = !following && turn ? agreed[turn.id] : null;
  const savedId = queue?.items.find(({ published }) => published === pending?.published)?.id ?? null;
  if (pending && !moving && (!following || (following.id === null && savedId !== null))) {
    setFollowing({ id: savedId });
  }
  const activeId = moving?.ready.id ?? following?.id ?? null;

  /** The deposit on its way is being proved or sent. */
  const [moveState, setMoveState] = useState<MoveState>(null);
  /** The contract or the account is being made: the wallet may still ask, so it must not go away. */
  const [preparing, setPreparing] = useState(false);
  const moveBusy = moveState === 'busy' || preparing;
  const needsUser = moveState === 'user';
  const working = moving !== null || moveBusy;
  useEffect(() => {
    if (inModal) writeLive({ working, busy: moveBusy, needsUser });
  }, [inModal, working, moveBusy, needsUser]);
  useEffect(() => {
    if (inModal) return () => writeLive(null);
  }, [inModal]);
  // One that is finished was seen. The next time starts with the choice.
  useEffect(
    () => () => {
      const last = readQueue();
      if (last && !isUnfinished(last)) writeQueue(null);
    },
    [],
  );

  // What the move publishes is noted with its deposit: after a reload that says what became of it.
  useEffect(() => {
    if (!pending || activeId === null) return;
    const item = readQueue()?.items.find(({ id }) => id === activeId);
    if (!item || item.published === pending.published) return;
    const relayed = pending.recipient === null && !pending.sender;
    patchItem(activeId, {
      published: pending.published,
      received: pending.received,
      sent: relayed ? encodePendingMove(pending) : undefined,
    });
  }, [pending, activeId]);

  // A review is of one v1 account and one wallet. A move on its way checks both itself.
  const [shownFor, setShownFor] = useState({ seed, address });
  if (shownFor.seed !== seed || shownFor.address !== address) {
    setShownFor({ seed, address });
    if (shownFor.seed !== seed) {
      setStage(PICK);
      setAgreed({});
      setup.clear();
    } else if (stage.name === 'review' || stage.name === 'deploy') setStage({ name: 'setup', picked: stage.picked });
  }

  const relayerOf = (pool: PoolInfo): string => {
    const relayers = pool.relayersOverride?.length ? pool.relayersOverride : chainData[pool.chainId].relayers;
    return (relayers.find(({ url }) => url === selectedRelayer?.url) ?? relayers[0]).url;
  };

  const pick = (picked: Ready[]) => {
    setProblem(null);
    setStage({ name: 'setup', picked });
  };

  /** What a move in one step needs before any review. False when the user has something to do first. */
  const readyForOneStep = async (picked: Ready[], agreed: Setup): Promise<boolean> => {
    const direct = picked.filter((one) => agreed.sentBy(one) !== null);
    if (direct.length === 0) return true;
    const client = session.clientFor(MOVE_CHAIN_ID);
    const code = await client.getCode({ address: V1_MIGRATOR }).catch(() => {
      throw new MoveRefusal('Could not check v2 right now. Nothing was sent. Try again in a minute.');
    });
    if (!code || code === '0x') {
      if (!address) throw new MoveRefusal('Connect a wallet first.');
      const { likely } = await priceDeployment(client, address, await loadMigratorDeployment());
      setStage({ name: 'deploy', picked, agreed, gasWei: likely });
      return false;
    }
    const [{ asset }] = direct;
    if (agreed.sentBy(direct[0]) === 'relayer') {
      // The fee first: when the relayer cannot do this, the wallet is not asked for anything.
      setBusy('Getting the fee');
      await quoteOneStep(asset.token ?? NATIVE_ASSET, agreed.amountOf(direct[0]), V1_MIGRATOR).catch(
        (error: unknown) => {
          if (error instanceof OneStepUnavailable) setup.setOwnOffered(true);
          throw error;
        },
      );
    }
    const opened = await session.unlock(MOVE_CHAIN_ID, agreed.destination, setBusy);
    if ((await opened.missing()).length === 0) return true;
    setStage({ name: 'register', picked, agreed });
    return false;
  };

  const makeReview = async (picked: Ready[], agreed: Setup): Promise<void> => {
    if (!(await readyForOneStep(picked, agreed))) return;
    // What the wallet is asked for comes first, once for all of them.
    for (const chainId of new Set(picked.map(({ asset }) => asset.chainId))) {
      const here = picked.filter((one) => one.asset.chainId === chainId && agreed.sentBy(one) === null);
      if (here.length === 0) continue;
      const recipients = here.map(agreed.recipientOf);
      const oneTime = recipients.includes('one-time');
      if (oneTime) await session.openOneTime(chainId, setBusy);
      const own = address && recipients.includes(address);
      if (oneTime || own || agreed.destination.kind !== 'wallet') {
        await session.unlock(chainId, agreed.destination, setBusy);
      }
    }
    const reviewed: Reviewed[] = [];
    for (const [index, one] of picked.entries()) {
      const onStep = (text: string) => setBusy(picked.length > 1 ? `${text} (${index + 1} of ${picked.length})` : text);
      try {
        const by = agreed.sentBy(one);
        const shared = {
          amount: agreed.amountOf(one),
          destination: agreed.destination,
          address,
          session,
          onStep,
        };
        const review = by
          ? await reviewOneStep(one, { ...shared, by })
          : await reviewMove(one, {
              ...shared,
              recipient: agreed.recipientOf(one),
              relayerUrl: relayerOf(one.pool),
            });
        reviewed.push({ ready: one, review });
      } catch (error) {
        // One that cannot move does not hold up the others.
        if (!(error instanceof MoveRefusal) || picked.length === 1) throw error;
        reviewed.push({ ready: one, refused: error.message });
      }
    }
    const [first] = reviewed;
    if (!isAgreed(first) && !reviewed.some(isAgreed)) throw new MoveRefusal(first.refused);
    setStage({ name: 'review', picked, agreed, reviewed });
  };
  const review = (picked: Ready[], agreed: Setup) =>
    run('Checking v2', () => makeReview(picked, agreed), 'Something went wrong. Nothing was sent. Try again.');

  /** Something the connected wallet sends first. Then the review goes on. */
  const prepare = (picked: Ready[], agreed: Setup, send: (wallet: Address) => Promise<void>) =>
    run(
      'Preparing',
      async () => {
        if (!address) throw new MoveRefusal('Connect a wallet first.');
        setPreparing(true);
        try {
          await send(address);
        } finally {
          setPreparing(false);
        }
        await makeReview(picked, agreed);
      },
      'Something went wrong. Check your wallet, then try again.',
    );
  const deploy = (picked: Ready[], agreed: Setup) =>
    prepare(picked, agreed, async (wallet) =>
      deployMigrator(config, session.clientFor(MOVE_CHAIN_ID), wallet, await loadMigratorDeployment(), setBusy),
    );
  const register = (picked: Ready[], agreed: Setup) =>
    prepare(picked, agreed, async (wallet) =>
      registerAccount(
        config,
        session.clientFor(MOVE_CHAIN_ID),
        await session.unlock(MOVE_CHAIN_ID, agreed.destination, setBusy),
        wallet,
        setBusy,
      ),
    );

  const go = (reviewed: Reviewed[], { destination }: Setup) => {
    const confirmed = reviewed.filter(isAgreed);
    const items = confirmed.map(
      ({ ready: { id, asset, deposit }, review }): QueueItem => ({
        id,
        chainId: asset.chainId,
        symbol: asset.symbol,
        name: deposit.name,
        balance: deposit.balance,
        amount: review.amount,
        received: receivedOf(review),
        note: BigInt(deposit.lastCommitment.hash),
        state: 'waiting',
      }),
    );
    const { way, oneTime, typed, shieldEach } = setup.choices;
    // One that goes on keeps its rows, and only the confirmed ones start.
    const kept = isUnfinished(queue) ? queue!.items : [];
    writeQueue({
      setup: { destination, way, oneTime, typed, shieldEach },
      items: [
        ...kept.map((item) => items.find(({ id }) => id === item.id) ?? item),
        ...items.filter(({ id }) => !kept.some((item) => item.id === id)),
      ],
    });
    setAgreed(Object.fromEntries(confirmed.map((one) => [one.ready.id, one])));
    setProblem(null);
    setStage(PICK);
  };

  const onEnd = (outcome: Outcome, { problem: why, review: next, amount }: Ending = {}) => {
    if (activeId !== null) {
      const wasOneStep = agreed[activeId] && isOneStep(agreed[activeId].review);
      if (outcome === 'failed') {
        patchItem(activeId, { state: 'failed', text: why?.text, published: undefined, sent: undefined });
        if (wasOneStep) setup.setOwnOffered(true);
        // A fee that went up is shown with the row, and trying again agrees to it.
        if (next !== undefined) {
          setAgreed((all) => {
            const { [activeId]: old, ...rest } = all;
            return next && old ? { ...rest, [activeId]: { ...old, review: next } } : rest;
          });
        }
      } else {
        patchItem(activeId, { state: outcome, sent: undefined, ...(amount === undefined ? {} : { received: amount }) });
      }
    } else if (outcome === 'failed' && why) setProblem(why);
    setTries((count) => count + 1);
    setFollowing(null);
  };

  /** Rows that this page did not review: they are reviewed again, as the list was started. */
  const reviewAgain = (items: QueueItem[]) => {
    const found: Ready[] = [];
    const parts: Record<string, string> = {};
    for (const { id, note, amount } of items) {
      const one = ready.find((other) => other.id === id);
      if (one && BigInt(one.deposit.lastCommitment.hash) === note) {
        found.push(one);
        parts[id] = formatUnits(amount, one.asset.decimals);
      } else patchItem(id, { state: 'failed', text: CHANGED });
    }
    if (!queue || found.length === 0) return;
    setProblem(null);
    const complete = setup.restore(queue.setup, found, parts);
    setStage({ name: 'setup', picked: found });
    if (complete) void review(found, complete);
  };
  const retry = (item: QueueItem) => {
    if (!agreed[item.id]) {
      reviewAgain([item]);
      return;
    }
    const { review: again } = agreed[item.id];
    patchItem(item.id, { state: 'waiting', text: undefined, received: receivedOf(again) });
  };
  /** What did not start stays in v1, and is not in the list any more. */
  const leave = () => {
    if (!queue) return;
    const items = queue.items.filter(({ state }) => state !== 'waiting' && state !== 'failed');
    startOver(items.length > 0 ? { ...queue, items } : null);
  };
  const startOver = (next: typeof queue) => {
    writeQueue(next);
    setAgreed({});
    setup.clear();
    setProblem(null);
  };

  const underWay = moving !== null || pending !== null || following !== null;
  const one = underWay && (
    <OneMove
      key={`${activeId ?? 'saved'}-${tries}`}
      ready={moving?.ready ?? null}
      review={moving?.review ?? null}
      relayerUrl={moving ? relayerOf(moving.ready.pool) : ''}
      session={session}
      shieldEach={queue?.setup.shieldEach ?? true}
      listed={activeId !== null}
      onState={setMoveState}
      onEnd={onEnd}
    />
  );
  const finished = queue !== null && !isUnfinished(queue) && !underWay;
  let at = 0;
  if (stage.name === 'review') at = 2;
  else if (stage.name !== 'pick') at = 1;
  else if (finished) at = 4;
  else if (queue || underWay) at = 3;

  const ids = setup.ids ?? ready.map(({ id }) => id);
  const showPick = isLogged && !busy && stage.name === 'pick' && !queue && !underWay;
  const waiting = shielded.length > 0 && !queue && stage.name === 'pick' && <Waiting shielded={shielded} />;

  return (
    <Page data-testid={inModal ? 'move-in-modal' : 'move-page'} inModal={inModal}>
      <FlowHeader at={at} inModal={inModal} />

      {later.map((move) => (
        <LoudCard key={move.published.toString()} data-testid='move-not-shielded'>
          <NotShielded pending={move}>
            <Stack direction={{ xs: 'column', sm: 'row' }} width='100%' gap='0.8rem'>
              <Button
                fullWidth
                variant='contained'
                disabled={underWay}
                onClick={() => shieldNow(move)}
                data-testid='move-shield-now'
              >
                Shield now
              </Button>
              <Button fullWidth variant='outlined' onClick={() => dropLater(move)} data-testid='move-dismiss'>
                I will not shield it
              </Button>
            </Stack>
            {move.oneTime && (
              <Text>Only the wallet that made this address can open it again, with the same v1 account.</Text>
            )}
          </NotShielded>
        </LoudCard>
      ))}

      {/* One that is not in the list, or whose list is still locked. */}
      {activeId === null && one}

      {!isLogged && !underWay && <SignIn locked={locked} />}
      {isLogged && busy && (
        <Card>
          <Progress text={busy} />
        </Card>
      )}
      {problem && !busy && <ProblemNotice problem={problem} href={V2_MOVE_URL} />}

      {ready.length === 0 && waiting}
      {showPick && (
        <PickDeposits
          ready={ready}
          small={small}
          stays={stays}
          minimums={minimums}
          ids={ids}
          setIds={setup.setIds}
          amounts={setup.amounts}
          setAmount={setup.setAmount}
          rareOf={rareOf}
          onContinue={pick}
        />
      )}
      {ready.length > 0 && waiting}

      {isLogged && queue && stage.name === 'pick' && !finished && (
        <MoveQueue
          queue={queue}
          inModal={inModal}
          activeId={activeId}
          active={one}
          running={moving !== null}
          held={underWay && moving === null ? true : checking}
          feeOf={({ id }) => {
            const again = agreed[id];
            return again ? feeText(again.review, again.ready.asset) : null;
          }}
          onRetry={retry}
          onContinue={() => reviewAgain(queue.items.filter(({ state }) => state === 'waiting'))}
          onStop={() => setAgreed((all) => (activeId && all[activeId] ? { [activeId]: all[activeId] } : {}))}
          onLeave={leave}
          onHide={closeModal}
        />
      )}
      {isLogged && queue && stage.name === 'pick' && finished && (
        <MoveDone
          queue={queue}
          ready={ready}
          small={small}
          stays={stays}
          checking={checking}
          onMore={() => startOver(null)}
          onClose={inModal ? closeModal : null}
        />
      )}

      {isLogged && !busy && stage.name === 'setup' && (
        <MoveSetup
          setup={setup}
          picked={stage.picked}
          address={address}
          onReview={(complete) => review(stage.picked, complete)}
          onBack={() => {
            setProblem(null);
            setStage(PICK);
          }}
        />
      )}
      {isLogged && !busy && stage.name === 'deploy' && (
        <>
          <Card data-testid='move-deploy-step'>
            <Text>
              One transaction needs a contract that is not deployed yet. Anyone can deploy it, once for everyone. Your
              wallet pays the gas.
            </Text>
            <Rows>
              <Row name='Gas, about' value={`${ethAtLeast(stage.gasWei)} ETH`} />
            </Rows>
          </Card>
          <Footer>
            <Button
              variant='outlined'
              onClick={() => {
                setProblem(null);
                setup.choose({ way: 'two-steps' });
                setStage({ name: 'setup', picked: stage.picked });
              }}
            >
              Use two steps instead
            </Button>
            <Button variant='contained' onClick={() => deploy(stage.picked, stage.agreed)} data-testid='move-deploy'>
              Deploy contract
            </Button>
          </Footer>
        </>
      )}
      {isLogged && !busy && stage.name === 'register' && (
        <>
          <Card>
            <Text>{registerNote(stage.agreed.destination)}</Text>
            {!address && <Wallets label='Connect the wallet that sets it up' />}
          </Card>
          <Footer>
            <Button
              variant='outlined'
              onClick={() => {
                setProblem(null);
                setStage({ name: 'setup', picked: stage.picked });
              }}
            >
              Back
            </Button>
            <Button
              variant='contained'
              disabled={!address}
              onClick={() => register(stage.picked, stage.agreed)}
              data-testid='move-register'
            >
              Set up v2 account
            </Button>
          </Footer>
        </>
      )}
      {isLogged && !busy && stage.name === 'review' && (
        <MoveReview
          reviewed={stage.reviewed}
          rareOf={rareOf}
          shieldEach={setup.choices.shieldEach}
          onGo={() => go(stage.reviewed, stage.agreed)}
          onBack={() => setStage({ name: 'setup', picked: stage.picked })}
        />
      )}

      {seed !== null && showPick && <V1KeyAccount />}
    </Page>
  );
};

const Waiting = ({ shielded }: { shielded: Shielded[] }) => (
  <Card data-testid='move-shielded'>
    <Title>Waiting for approval</Title>
    <Text>v2 shows when each one is approved. Then it can be spent privately.</Text>
    {shielded.map((one, index) => (
      <Box key={index} width='100%'>
        <Row name='Shielded on v2' value={amountText(one.amount, shieldedAsset(one))} />
        <DoneNote destination={one.destination} />
      </Box>
    ))}
    <Stack direction='row' width='100%' gap='0.8rem'>
      <Button fullWidth variant='contained' href={V2_APP_URL} target='_blank' rel='noopener noreferrer'>
        Open v2
      </Button>
      <Button fullWidth variant='outlined' onClick={() => shieldedStore.write([])}>
        Clear
      </Button>
    </Stack>
  </Card>
);

const SignIn = ({ locked }: { locked: boolean }) => (
  <Card>
    <Text>
      {locked ? 'You have a list that is not finished. Sign in to go on.' : 'Sign in to see your v1 deposits.'}
    </Text>
    <SignInButton />
    <Text>{OTHER_ACCOUNTS}</Text>
  </Card>
);

const Page = styled(Stack, { shouldForwardProp: (prop) => prop !== 'inModal' })<{ inModal?: boolean }>(
  ({ inModal }) => ({
    width: '100%',
    maxWidth: '82rem',
    alignItems: 'flex-start',
    gap: '2rem',
    padding: inModal ? `${FLOW_PADDING} ${FLOW_PADDING} 0` : `0 ${FLOW_PADDING} 4rem`,
  }),
);
