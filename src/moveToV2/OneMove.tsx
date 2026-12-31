'use client';

// One deposit on its way: from the withdrawal the user confirmed, or from what a reload found.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, TextField } from '@mui/material';
import { formatUnits, isAddressEqual } from 'viem';
import { useDisconnect } from 'wagmi';
import { V2_MOVE_URL } from '~/utils/v2Move';
import { DestinationRow, registerNote } from './MoveFields';
import {
  Amount,
  Card,
  LoudCard,
  Notice,
  ProblemNotice,
  Progress,
  Row,
  Rows,
  SignInButton,
  Steps,
  Text,
  Wallets,
} from './MoveParts';
import { amountText, shortAddress } from './amount';
import { assetOf, destinationOf, PENDING_LIMIT_MS, writePendingMove, type PendingMove } from './pending';
import { isOneStep, receivedOf, type AnyReview } from './review';
import { nextAction, type Outcome } from './round';
import { shieldLater } from './saved';
import { overtakenText } from './settle';
import { currentStep, MOVE_STEPS, ONE_STEP_STEPS, type Step } from './steps';
import { useMoveToV2 } from './useMoveToV2';
import { ethAtLeast } from './wallet';
import type { Ready } from './list';
import type { MoveSession } from './useMoveSession';
import type { Problem } from './useRun';

type Move = ReturnType<typeof useMoveToV2>;

type Props = {
  ready: Ready | null;
  review: AnyReview | null;
  relayerUrl: string;
  session: MoveSession;
  shieldEach: boolean;
  /** It has a row in the list above it. */
  listed: boolean;
  /** 'busy' while something is proved, sent or asked of the wallet, 'user' when only the user can go on. */
  onState: (state: MoveState) => void;
  onEnd: End;
};

/** How it ended, and for one that failed: why, and the review with the fee it would have now. */
export type Ending = { problem?: Problem; review?: AnyReview | null; amount?: bigint };
type End = (outcome: Outcome, ending?: Ending) => void;

export type MoveState = 'busy' | 'user' | null;

export const OneMove = ({ ready, review, relayerUrl, session, shieldEach, listed, onState, onEnd }: Props) => {
  const move = useMoveToV2({ ready, review, relayerUrl, session });
  const { busy, problem, pending, needsRegistration, shield, done } = move;
  const tried = useRef({ withdraw: false, open: false, shield: false });
  const ended = useRef(false);
  const end: End = (outcome, ending) => {
    if (ended.current) return;
    ended.current = true;
    onEnd(outcome, ending);
  };

  const next = nextAction({
    busy: busy !== null,
    problem: problem !== null,
    confirmed: review !== null,
    listed,
    shieldEach,
    pending,
    needsRegistration,
    shieldReady: shield !== null,
    done: done !== null,
    tried: tried.current,
  });
  let state: MoveState = null;
  if (busy !== null) state = 'busy';
  else if (next === null && !pending) state = 'user';
  useEffect(() => {
    onState(state);
    return () => onState(null);
  }, [state, onState]);
  useEffect(() => {
    if (next === 'withdraw') {
      tried.current.withdraw = true;
      void move.withdraw();
    } else if (next === 'open') {
      tried.current.open = true;
      void move.continueToShield();
    } else if (next === 'shield') {
      tried.current.shield = true;
      void move.confirmShield();
    } else if (next === 'later') {
      shieldLater();
      end('later');
    } else if (next === 'direct') {
      const amount = pending?.received;
      move.finishDirect();
      end('done', { amount });
    } else if (next === 'finish') end('done', { amount: done?.amount });
    else if (next === 'fail') {
      const text = pending ? expiredText(pending) : problem?.text;
      if (pending) writePendingMove(null);
      end('failed', {
        problem: { text: text ?? 'It did not go through.', openV2: !pending && !!problem?.openV2 },
        // After it was sent there is none, and the one that was agreed still holds.
        review: pending ? undefined : move.review,
      });
    }
    // Only what comes next decides. The functions are the ones of this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next]);

  const now = currentStep({
    signedIn: move.signedIn,
    proving: busy !== null || review !== null,
    pending,
    shielding: busy !== null || shield !== null,
    shielded: done !== null,
  });
  // What is saved decides, then what was reviewed.
  const direct = pending ? !pending.recipient : review !== null && isOneStep(review);
  const loud = !!pending?.landed && !direct;
  const Frame = loud ? LoudCard : Card;
  return (
    <>
      <Frame data-testid={loud ? 'move-not-shielded' : 'move-one'}>
        <Body move={move} listed={listed} onEnd={end} />
        {problem && <ProblemNotice problem={problem} href={pending ? undefined : V2_MOVE_URL} />}
      </Frame>
      <Steps now={now} steps={listed ? moving(direct) : direct ? ONE_STEP_STEPS : MOVE_STEPS} />
    </>
  );
};

/** The sign-in and the review are the modal's own steps by then. */
const moving = (direct: boolean): Step[] =>
  (direct ? ONE_STEP_STEPS : MOVE_STEPS).filter(({ id }) => id !== 'sign-in' && id !== 'review');

const expiredText = (pending: PendingMove): string =>
  pending.overtakenBy === undefined
    ? `Your ${amountText(pending.received, assetOf(pending))} ${pending.recipient ? 'withdrawal' : 'move'} did not go through. It is still in v1.`
    : overtakenText(pending.overtakenBy, assetOf(pending));

const Body = ({ move, listed, onEnd }: { move: Move; listed: boolean; onEnd: End }) => {
  const { pending, busy, review, done, ready, problem } = move;
  if (done) return <Progress text='Shielded on v2' />;
  if (busy && !pending?.landed) return <Progress text={busy} />;
  if (pending) return <Pending move={move} pending={pending} listed={listed} onEnd={onEnd} />;
  if (ready && review) {
    return (
      <>
        <Amount
          label={isOneStep(review) ? 'You shield' : 'You receive'}
          value={amountText(receivedOf(review), ready.asset)}
        />
        <Rows>
          <Row name='You move' value={amountText(review.amount, ready.asset)} />
          {isOneStep(review) && review.ownGasWei !== null ? (
            <Row name='Gas, about' value={`${ethAtLeast(review.ownGasWei)} ETH`} />
          ) : (
            <Row name='Relayer fee' value={amountText(review.amount - receivedOf(review), ready.asset)} />
          )}
          {!isOneStep(review) && <Row name='Withdraw to' value={review.recipient} />}
        </Rows>
        <Button fullWidth variant='contained' onClick={move.withdraw} data-testid='move-withdraw'>
          {problem ? 'Try again' : isOneStep(review) ? 'Shield' : 'Withdraw'}
        </Button>
        <Button fullWidth onClick={() => onEnd('failed')} data-testid='move-skip'>
          Skip this deposit
        </Button>
      </>
    );
  }
  return (
    <>
      <Text>{ready ? 'This deposit was not moved by this try.' : 'Nothing is under way here any more.'}</Text>
      <Button fullWidth variant='contained' onClick={() => onEnd('failed')} data-testid='move-skip'>
        Continue
      </Button>
    </>
  );
};

type PendingProps = { move: Move; pending: PendingMove; listed: boolean; onEnd: End };

const Pending = ({ move, pending, listed, onEnd }: PendingProps) => {
  const amount = amountText(pending.received, assetOf(pending));
  if (!pending.landed && pending.expired) {
    const close = () => {
      writePendingMove(null);
      onEnd('failed');
    };
    return (
      <>
        <Notice severity='warning'>{expiredText(pending)}</Notice>
        <Button fullWidth variant='contained' onClick={close}>
          OK
        </Button>
      </>
    );
  }
  if (!pending.landed) {
    return (
      <>
        <Progress text={`Waiting for ${amount} to arrive${pending.recipient ? '' : ' on v2'}`} />
        {/* The list says it for all of them. */}
        {!listed && (
          <Text>
            {pending.recipient || pending.sender
              ? 'You can close this page. It will be here when you come back.'
              : 'This page does not save it. If you close it, look for the deposit on v2.'}
          </Text>
        )}
        {pending.sender && <OwnWaiting pending={pending} onEnd={onEnd} />}
      </>
    );
  }
  if (!pending.recipient) return <Progress text='Shielded on v2' />;
  if (pending.shieldTx) {
    return (
      <>
        {move.unconfirmed ? (
          <Text>Your shield is not confirmed yet.</Text>
        ) : (
          <Progress text={`Shielding ${amountText(pending.shieldAmount ?? pending.received, assetOf(pending))}`} />
        )}
        {move.busy === null && (
          <Button fullWidth variant='contained' onClick={move.checkShield}>
            Check again
          </Button>
        )}
        {move.unconfirmed && move.busy === null && (
          <Button fullWidth onClick={move.shieldAgain}>
            {pending.oneTime ? 'Shield again' : 'It was cancelled, shield again'}
          </Button>
        )}
      </>
    );
  }
  const giveBack = async () => {
    if (await move.giveBack()) onEnd('returned');
  };
  const later = () => {
    shieldLater();
    onEnd('later');
  };
  return (
    <>
      <NotShielded pending={pending} />
      {move.busy ? (
        <Progress text={move.busy} />
      ) : (
        <>
          <ShieldStep move={move} pending={pending} />
          <Button fullWidth variant='outlined' onClick={later} data-testid='move-later'>
            Shield later
          </Button>
          {pending.oneTime && move.address && (
            <>
              <Button fullWidth variant='outlined' onClick={giveBack} data-testid='move-give-back'>
                Send to {shortAddress(move.address)} instead
              </Button>
              <Text>Sending it there shows that wallet owns this move.</Text>
            </>
          )}
        </>
      )}
    </>
  );
};

/** True once the limit has passed, also when it passes while this is on screen. */
const useIsLate = (startedAt: number): boolean => {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const left = startedAt + PENDING_LIMIT_MS - Date.now();
    setLate(left <= 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setLate(true), left);
    return () => clearTimeout(timer);
  }, [startedAt]);
  return late;
};

/** The user's own wallet sends this one, and only the wallet knows what became of it. */
const OwnWaiting = ({ pending, onEnd }: { pending: PendingMove; onEnd: End }) => {
  const late = useIsLate(pending.startedAt);
  if (pending.moveTx && !late) return null;
  const startOver = () => {
    writePendingMove(null);
    onEnd('failed', { problem: { text: 'Not followed any more. Check your wallet first.', openV2: false } });
  };
  return (
    <>
      <Text data-testid='move-own-waiting'>
        {pending.moveTx
          ? 'Not confirmed yet. Check the transaction in your wallet.'
          : 'Confirm in your wallet. If you already did, it shows here once it lands.'}
      </Text>
      <Button fullWidth variant='outlined' onClick={startOver} data-testid='move-start-over'>
        Start over
      </Button>
    </>
  );
};

/** The amount and the address, for as long as the funds are in neither v1 nor v2. */
export const NotShielded = ({ pending, children }: { pending: PendingMove; children?: ReactNode }) => (
  <>
    <Amount label='Not shielded yet' value={amountText(pending.received, assetOf(pending))} />
    <Rows>
      <Row name={pending.oneTime ? 'At your one-time address' : 'At'} value={pending.recipient ?? ''} />
      <DestinationRow destination={destinationOf(pending)} />
    </Rows>
    {children}
  </>
);

const ShieldStep = ({ move, pending }: { move: Move; pending: PendingMove }) => {
  const { address, shield, needsRegistration, typedShield, setTypedShield } = move;
  const { disconnect } = useDisconnect();
  const asset = assetOf(pending);
  if (shield) {
    return (
      <>
        <Rows>
          <Row name='You shield' value={amountText(shield.amount, asset)} />
          {shield.keptForGas > 0n && <Row name='Kept for gas' value={amountText(shield.keptForGas, asset)} />}
        </Rows>
        <Button fullWidth variant='contained' onClick={move.confirmShield} data-testid='move-shield'>
          Shield
        </Button>
        <Button fullWidth onClick={move.clearShield}>
          Back
        </Button>
      </>
    );
  }
  const recipient = pending.recipient!;
  const right = !!address && (pending.oneTime || isAddressEqual(address, recipient));
  if (pending.oneTime && !move.signedIn) {
    return (
      <>
        <Text>Sign in to the v1 account this move started from. Your wallet then signs again to open the address.</Text>
        <SignInButton />
      </>
    );
  }
  if (!right) {
    return address ? (
      <>
        <Text>
          {shortAddress(address)} is connected. Switch to {shortAddress(recipient)} in your wallet.
        </Text>
        <Button fullWidth variant='contained' onClick={() => disconnect()}>
          Connect another wallet
        </Button>
      </>
    ) : (
      <Wallets
        label={
          pending.oneTime ? 'Connect the wallet that made the one-time address' : `Connect ${shortAddress(recipient)}`
        }
      />
    );
  }
  return (
    <>
      {pending.oneTime ? (
        <Text>After a reload your wallet signs again to open this address.</Text>
      ) : (
        <TextField
          fullWidth
          label={`Amount to shield in ${asset.symbol}`}
          placeholder={formatUnits(pending.received, asset.decimals)}
          value={typedShield}
          onChange={(event) => setTypedShield(event.target.value)}
          helperText='Another amount is harder to match with the withdrawal. The rest stays in your wallet.'
          slotProps={{
            htmlInput: { 'data-testid': 'move-shield-amount', inputMode: 'decimal', autoComplete: 'off' },
            inputLabel: { shrink: true },
          }}
        />
      )}
      {needsRegistration ? (
        <>
          <Text>{registerNote(destinationOf(pending))}</Text>
          <Button fullWidth variant='contained' onClick={move.register} data-testid='move-register'>
            Set up v2 account
          </Button>
        </>
      ) : (
        <Button fullWidth variant='contained' onClick={move.continueToShield} data-testid='move-open-account'>
          Shield now
        </Button>
      )}
    </>
  );
};
