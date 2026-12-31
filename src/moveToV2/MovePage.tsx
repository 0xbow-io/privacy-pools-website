'use client';

// Every v1 deposit of the open account in one place: pick, review once, then one after another. The
// page and the modal (MoveModal.tsx) both show it.
import { useEffect, useMemo, useState } from 'react';
import { Box, Button, Stack, styled, Typography } from '@mui/material';
import { type Address } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { chainData, type PoolInfo } from '~/config';
import { useAccountContext, useAuthContext, useChainContext, useModal } from '~/hooks';
import { ModalType } from '~/types';
import { V2_APP_URL } from '~/utils/v2Link';
import { V2_MOVE_URL } from '~/utils/v2Move';
import { DestinationRow, DoneNote, RARE_AMOUNT, registerNote, V1KeyAccount, type RareOf } from './MoveFields';
import {
  Card,
  LoudCard,
  Notice,
  OTHER_ACCOUNTS,
  ProblemNotice,
  Progress,
  Row,
  Rows,
  SignInButton,
  Steps,
  Text,
  Title,
  Wallets,
} from './MoveParts';
import { MoveSetup, OWN_NOTE, useMoveSetup, type Setup } from './MoveSetup';
import { NotShielded, OneMove, type MoveState } from './OneMove';
import { chainName, PickDeposits, Staying, useChecking } from './PickDeposits';
import { amountText, leavesTooLittle } from './amount';
import { rareAmount } from './commonAmount';
import { MOVE_CHAIN_ID, MOVE_CHAINS, NATIVE_ASSET, V1_MIGRATOR } from './config';
import { listDeposits, minimumKey, splitTooSmall, type Ready } from './list';
import { useLive, writeLive } from './live';
import { loadMigratorDeployment } from './migrator';
import { OneStepUnavailable, quoteOneStep } from './oneStep';
import { MoveRefusal } from './refusal';
import { registerAccount } from './register';
import { isBelowMinimum, isOneStep, receivedOf, reviewMove, reviewOneStep, type AnyReview } from './review';
import { advance, startProgress, type Outcome } from './round';
import { dropLater, progressStore, shieldedAsset, shieldedStore, shieldNow, type Shielded } from './saved';
import { currentStep, MOVE_STEPS, ONE_STEP_STEPS } from './steps';
import { useAmounts } from './useAmounts';
import { useMinimums } from './useMinimums';
import { useMoveSession } from './useMoveSession';
import { usePendingMove } from './usePendingMove';
import { useRun } from './useRun';
import { useLater, useProgress, useShielded } from './useSaved';
import { deployMigrator, ethAtLeast, priceDeployment } from './wallet';

type Reviewed = { ready: Ready } & (
  | { review: AnyReview; refused?: undefined }
  | { review?: undefined; refused: string }
);
type Agreed = { ready: Ready; review: AnyReview };
type Stage =
  | { name: 'pick' }
  | { name: 'setup'; picked: Ready[] }
  /** The one-step contract is not on chain: what putting it there will likely cost. */
  | { name: 'deploy'; picked: Ready[]; agreed: Setup; gasWei: bigint }
  /** The v2 account has to be created before anything can go to it in one step. */
  | { name: 'register'; picked: Ready[]; agreed: Setup }
  | { name: 'review'; picked: Ready[]; reviewed: Reviewed[] }
  | { name: 'moving'; agreed: Agreed[]; at: number };

const PICK: Stage = { name: 'pick' };
const isAgreed = (one: Reviewed): one is Reviewed & Agreed => one.review !== undefined;

export const MovePage = () => {
  const live = useLive();
  const { setModalOpen } = useModal();
  // Two of them would both act on the same move.
  if (!live?.working) return <MoveFlow />;
  return (
    <Page data-testid='move-elsewhere'>
      <Typography variant='h5' component='h1' fontWeight='bold'>
        Move to v2
      </Typography>
      <Card>
        <Text>A move is under way.</Text>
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
  const progress = useProgress();
  const session = useMoveSession();
  const setup = useMoveSetup(address, seed);
  const { busy, setBusy, problem, setProblem, run } = useRun();
  const [stage, setStage] = useState<Stage>(PICK);
  const [justShielded, setJustShielded] = useState(false);
  /** A new number for each move that is taken up without a review. */
  const [resumed, setResumed] = useState(0);

  /** A move a reload found stays on screen until it says how it ended, even once nothing is saved. */
  const [following, setFollowing] = useState(false);
  if (pending && stage.name !== 'moving' && !following) setFollowing(true);

  /** The deposit on its way is being proved or sent. */
  const [moveState, setMoveState] = useState<MoveState>(null);
  /** The contract or the account is being made: the wallet may still ask, so it must not go away. */
  const [preparing, setPreparing] = useState(false);
  const moveBusy = moveState === 'busy' || preparing;
  const needsUser = moveState === 'user';
  const working = stage.name === 'moving' || moveBusy;
  useEffect(() => {
    if (inModal) writeLive({ working, busy: moveBusy, needsUser });
  }, [inModal, working, moveBusy, needsUser]);
  useEffect(() => {
    if (inModal) return () => writeLive(null);
  }, [inModal]);

  // A review is of one v1 account and one wallet. A move on its way checks both itself.
  const [shownFor, setShownFor] = useState({ isLogged, address });
  if (shownFor.isLogged !== isLogged || shownFor.address !== address) {
    setShownFor({ isLogged, address });
    if (shownFor.isLogged !== isLogged && stage.name !== 'moving') setStage(PICK);
    else if (stage.name === 'review' || stage.name === 'deploy') setStage({ name: 'setup', picked: stage.picked });
  }

  const relayerOf = (pool: PoolInfo): string => {
    const relayers = pool.relayersOverride?.length ? pool.relayersOverride : chainData[pool.chainId].relayers;
    return (relayers.find(({ url }) => url === selectedRelayer?.url) ?? relayers[0]).url;
  };

  const pick = (picked: Ready[]) => {
    setProblem(null);
    setup.reset(picked);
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
    const [{ asset, deposit }] = direct;
    if (agreed.sentBy(direct[0]) === 'relayer') {
      // The fee first: when the relayer cannot do this, the wallet is not asked for anything.
      setBusy('Getting the fee');
      const amount = picked.length > 1 ? deposit.balance : agreed.amount;
      await quoteOneStep(asset.token ?? NATIVE_ASSET, amount, V1_MIGRATOR).catch((error: unknown) => {
        if (error instanceof OneStepUnavailable) setup.setOwnOffered(true);
        throw error;
      });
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
          amount: picked.length > 1 ? one.deposit.balance : agreed.amount,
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
    const refused = reviewed.find(({ refused }) => refused);
    if (refused?.refused && !reviewed.some(isAgreed)) throw new MoveRefusal(refused.refused);
    setStage({ name: 'review', picked, reviewed });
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

  const go = (reviewed: Reviewed[]) => {
    const agreed = reviewed.filter(isAgreed).map(({ ready, review }) => ({ ready, review }));
    progressStore.write(startProgress(progressStore.read(), agreed.length));
    setJustShielded(false);
    setStage({ name: 'moving', agreed, at: 0 });
  };

  const moving = stage.name === 'moving' ? stage.agreed[stage.at] : null;

  const onEnd = (outcome: Outcome) => {
    progressStore.write(advance(progressStore.read(), outcome));
    if (outcome === 'done') setJustShielded(true);
    if (outcome === 'skipped' && moving && isOneStep(moving.review)) setup.setOwnOffered(true);
    setResumed((count) => count + 1);
    setFollowing(false);
    setStage((now) => (now.name === 'moving' && now.at + 1 < now.agreed.length ? { ...now, at: now.at + 1 } : PICK));
  };

  const picked = 'picked' in stage ? stage.picked : [];
  // Before a pick, the steps of what could be moved. One step is the usual way, so it also shows when that is nothing.
  const oneStep = (one: Ready) => setup.sentBy(one) !== null;
  const direct = picked.length > 0 ? picked.every(oneStep) : ready.length === 0 || ready.some(oneStep);
  const count = progress ? { at: progress.done + 1, ...progress } : undefined;
  const left = stage.name === 'moving' ? stage.agreed.length - stage.at - 1 : 0;

  const steps = (
    <Steps
      steps={direct ? ONE_STEP_STEPS : MOVE_STEPS}
      now={currentStep({
        signedIn: isLogged,
        proving: false,
        pending: null,
        shielding: false,
        shielded: stage.name === 'pick' && shielded.length > 0 && (justShielded || ready.length === 0),
      })}
    />
  );
  const waiting = shielded.length > 0 && <Waiting shielded={shielded} />;
  // In the modal what was just done comes first, then the pick. On the page the steps do.
  const doneFirst = inModal && (justShielded || ready.length === 0);

  return (
    <Page data-testid={inModal ? 'move-in-modal' : 'move-page'} inModal={inModal}>
      <Typography variant='h5' component={inModal ? 'h2' : 'h1'} fontWeight='bold'>
        Move to v2
      </Typography>

      {later.map((move) => (
        <LoudCard key={move.published.toString()} data-testid='move-not-shielded'>
          <NotShielded pending={move}>
            <Stack direction={{ xs: 'column', sm: 'row' }} width='100%' gap='0.8rem'>
              <Button
                fullWidth
                variant='contained'
                disabled={pending !== null || moving !== null}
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

      {(moving || pending || following) && (
        <OneMove
          key={moving ? `${moving.ready.id}-${resumed}` : `saved-${resumed}`}
          ready={moving?.ready ?? null}
          review={moving?.review ?? null}
          relayerUrl={moving ? relayerOf(moving.ready.pool) : ''}
          session={session}
          shieldEach={setup.shieldEach}
          count={count}
          onState={setMoveState}
          onEnd={onEnd}
        />
      )}
      {left > 0 && stage.name === 'moving' && (
        <Card>
          <Text>{left} more after this. Keep this page open, it goes on by itself.</Text>
          <Button
            size='small'
            variant='outlined'
            onClick={() => setStage({ ...stage, agreed: stage.agreed.slice(0, stage.at + 1) })}
            data-testid='move-stop'
          >
            Stop after this one
          </Button>
        </Card>
      )}

      {!moving && !pending && !following && (
        <>
          {!inModal && steps}
          {doneFirst && waiting}
          {progress && stage.name === 'pick' && (
            <Card data-testid='move-round'>
              <Text>
                {progress.done} of {progress.total} done. Pick the others below to go on.
              </Text>
              <Button size='small' variant='outlined' onClick={() => progressStore.write(null)}>
                Dismiss
              </Button>
            </Card>
          )}
          {!isLogged && <SignIn />}
          {isLogged && busy && (
            <Card>
              <Progress text={busy} />
            </Card>
          )}
          {isLogged && !busy && stage.name === 'pick' && (
            <PickDeposits ready={ready} small={small} stays={stays} onPick={pick} />
          )}
          {isLogged && !busy && stage.name === 'setup' && (
            <Card>
              <MoveSetup
                setup={setup}
                picked={stage.picked}
                address={address}
                rareOf={rareOf}
                onReview={(agreed) => review(stage.picked, agreed)}
                onBack={() => {
                  setProblem(null);
                  setStage(PICK);
                }}
              />
            </Card>
          )}
          {isLogged && !busy && stage.name === 'deploy' && (
            <Card data-testid='move-deploy-step'>
              <Text>
                One step needs a contract that is not deployed yet. Anyone can deploy it, once for everyone. Your wallet
                pays the gas.
              </Text>
              <Rows>
                <Row name='Gas, about' value={`${ethAtLeast(stage.gasWei)} ETH`} />
              </Rows>
              <Button
                fullWidth
                variant='contained'
                onClick={() => deploy(stage.picked, stage.agreed)}
                data-testid='move-deploy'
              >
                Deploy contract
              </Button>
              <Button
                fullWidth
                variant='outlined'
                onClick={() => {
                  setProblem(null);
                  setup.setWay('two-steps');
                  setStage({ name: 'setup', picked: stage.picked });
                }}
              >
                Move in two steps instead
              </Button>
            </Card>
          )}
          {isLogged && !busy && stage.name === 'register' && (
            <Card>
              <Text>{registerNote(stage.agreed.destination)}</Text>
              {address ? (
                <Button
                  fullWidth
                  variant='contained'
                  onClick={() => register(stage.picked, stage.agreed)}
                  data-testid='move-register'
                >
                  Set up v2 account
                </Button>
              ) : (
                <Wallets label='Connect the wallet that sets it up' />
              )}
              <Button
                fullWidth
                onClick={() => {
                  setProblem(null);
                  setStage({ name: 'setup', picked: stage.picked });
                }}
              >
                Back
              </Button>
            </Card>
          )}
          {isLogged && !busy && stage.name === 'review' && (
            <Review
              reviewed={stage.reviewed}
              rareOf={rareOf}
              shieldEach={setup.shieldEach}
              onGo={() => go(stage.reviewed)}
              onBack={() => setStage({ name: 'setup', picked: stage.picked })}
            />
          )}
          {problem && <ProblemNotice problem={problem} href={V2_MOVE_URL} />}
          {inModal && stage.name !== 'pick' && steps}
        </>
      )}

      {isLogged && !checking && stays.length > 0 && (!inModal || stage.name === 'pick') && (
        <Staying stays={stays} open={ready.length === 0} onLeave={inModal ? closeModal : undefined} />
      )}

      {!(doneFirst && !moving && !pending && !following) && waiting}

      {seed !== null && !moving && !pending && <V1KeyAccount />}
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

const SignIn = () => {
  return (
    <Card>
      <Text>Sign in to see your v1 deposits.</Text>
      <SignInButton />
      <Text>{OTHER_ACCOUNTS}</Text>
    </Card>
  );
};

type ReviewProps = {
  reviewed: Reviewed[];
  rareOf: RareOf;
  shieldEach: boolean;
  onGo: () => void;
  onBack: () => void;
};

const Review = ({ reviewed, rareOf, shieldEach, onGo, onBack }: ReviewProps) => {
  const agreed = reviewed.filter(isAgreed);
  const twoSteps = agreed.filter(({ review }) => !isOneStep(review)).length;
  const verb = twoSteps === agreed.length && !shieldEach ? 'Withdraw' : 'Move';
  return (
    <Card data-testid='move-review'>
      <Title>Review</Title>
      {reviewed.map((one) => (
        <Rows key={one.ready.id} data-testid='move-review-item'>
          <Row name={chainName(one.ready.pool)} value={amountText(one.ready.deposit.balance, one.ready.asset)} />
          {one.review ? (
            <Figures ready={one.ready} review={one.review} rare={rareOf(one.ready, one.review.amount) !== null} />
          ) : (
            <Notice severity='warning'>{one.refused}</Notice>
          )}
        </Rows>
      ))}
      {agreed.length < reviewed.length && <Text>The others stay in v1.</Text>}
      {agreed.length > 1 && <Text>They move one after another.</Text>}
      {twoSteps > 0 && (
        <Text>
          {shieldEach
            ? 'What goes through an address is shielded once it arrives.'
            : 'What goes to an address stays there. You shield it later, from this page.'}
        </Text>
      )}
      <Button fullWidth variant='contained' onClick={onGo} data-testid='move-confirm'>
        {verb} {agreed.length} {agreed.length === 1 ? 'deposit' : 'deposits'}
      </Button>
      <Button fullWidth onClick={onBack}>
        Back
      </Button>
    </Card>
  );
};

const Figures = ({ ready: { asset, deposit }, review, rare }: Agreed & { rare: boolean }) => {
  const { amount, minimum, destination } = review;
  const { balance } = deposit;
  const received = receivedOf(review);
  return (
    <>
      {amount < balance && (
        <>
          <Row name='You move' value={amountText(amount, asset)} />
          <Row name='Stays in v1' value={amountText(balance - amount, asset)} />
        </>
      )}
      {isOneStep(review) && review.ownGasWei !== null ? (
        <Row name='Gas, about' value={`${ethAtLeast(review.ownGasWei)} ETH`} />
      ) : (
        <Row name='Relayer fee' value={amountText(amount - received, asset)} />
      )}
      <Row name={isOneStep(review) ? 'You shield' : 'You receive'} value={amountText(received, asset)} />
      {!isOneStep(review) && (
        <>
          {review.oneTime && review.spareGas !== null && (
            <Row name='Kept there for gas, about' value={amountText(-review.spareGas, asset)} />
          )}
          <Row name={review.oneTime ? 'One-time address' : 'Withdraw to'} value={review.recipient} />
        </>
      )}
      <DestinationRow destination={destination} />
      {isOneStep(review) && review.ownGasWei !== null && <Text data-testid='move-own-note'>{OWN_NOTE}</Text>}
      {rare && (
        <Notice severity='warning' data-testid='move-review-rare'>
          {RARE_AMOUNT}
        </Notice>
      )}
      {leavesTooLittle(balance, amount, minimum) && (
        <Notice severity='warning'>
          What stays in v1 is below the {amountText(minimum, asset)} v2 minimum. You could not move it on its own later.
        </Notice>
      )}
      {!isOneStep(review) && isBelowMinimum(review) && (
        <Notice severity='warning'>
          After gas this is below the {amountText(minimum, asset)} v2 minimum, so you will not be able to shield it on
          its own.
        </Notice>
      )}
      {!isOneStep(review) && review.needsGas && (
        <Notice severity='warning'>
          This wallet will need more {MOVE_CHAINS[asset.chainId].gasCoin} for gas to shield it.
        </Notice>
      )}
    </>
  );
};

const Page = styled(Stack, { shouldForwardProp: (prop) => prop !== 'inModal' })<{ inModal?: boolean }>(
  ({ inModal }) => ({
    width: '100%',
    maxWidth: '62rem',
    alignItems: 'flex-start',
    gap: '1.6rem',
    padding: inModal ? '1.6rem' : '0 0 4rem',
  }),
);
