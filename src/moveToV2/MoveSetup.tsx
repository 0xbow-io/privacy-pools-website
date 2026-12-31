'use client';

// The second step: the v2 account, and how the deposits get there. One choice for all of them.
import { useMemo, useState } from 'react';
import { Button, FormControlLabel, Radio, RadioGroup } from '@mui/material';
import { getAddress, isAddressEqual, type Address } from 'viem';
import { Footer } from './FlowParts';
import { AddressField, DestinationField } from './MoveFields';
import { Card, Notice, Row, Rows, Text, Title, Wallets } from './MoveParts';
import { readPart, shortAddress } from './amount';
import { hasOneStep } from './config';
import { isUsableAddress, MY_WALLET, type Destination } from './destination';
import { hasOneTime } from './oneTime';
import { v1KeyAccount } from './v1Key';
import type { Ready } from './list';
import type { QueueSetup } from './queue';
import type { SentBy } from './review';

/** A complete choice. */
export type Setup = {
  /** What leaves v1, of each deposit. */
  amountOf: (ready: Ready) => bigint;
  destination: Destination;
  /** Null when it goes in two steps, through an address. */
  sentBy: (ready: Ready) => SentBy | null;
  /** In two steps only. */
  recipientOf: (ready: Ready) => Address | 'one-time';
};

/** What the user picked, complete or not. */
export type Choices = {
  way: SentBy | 'two-steps';
  /** For the native coins of other chains, and on Ethereum in two steps. */
  oneTime: boolean;
  /** The address in between, when it is not a one-time one. */
  typed: string;
  shieldEach: boolean;
  kind: Destination['kind'];
  typedAccount: string;
};
type Amounts = Record<string, string>;

const FIRST: Choices = {
  way: 'relayer',
  oneTime: true,
  typed: '',
  shieldEach: true,
  kind: 'wallet',
  typedAccount: '',
};

const sentByOf =
  (way: Choices['way']) =>
  ({ asset }: Ready): SentBy | null =>
    hasOneStep(asset) && way !== 'two-steps' ? way : null;

const destinationOf = ({ kind, typedAccount }: Choices, seed: string | null): Destination | null => {
  if (kind === 'wallet') return MY_WALLET;
  if (kind === 'v1-key') return seed === null ? null : { kind, address: v1KeyAccount(seed).address };
  const value = typedAccount.trim();
  return isUsableAddress(value) ? { kind, address: getAddress(value) } : null;
};

/** Null while something is missing. */
const completeSetup = (
  choices: Choices,
  amounts: Amounts,
  picked: Ready[],
  { address, seed }: { address: Address | undefined; seed: string | null },
): Setup | null => {
  const destination = destinationOf(choices, seed);
  const value = choices.typed.trim();
  const recipient = isUsableAddress(value) ? getAddress(value) : null;
  const sentBy = sentByOf(choices.way);
  const usesOneTime = ({ asset }: Ready) => choices.oneTime && hasOneTime(asset);
  if (!destination || picked.length === 0) return null;
  const twoSteps = picked.filter((one) => sentBy(one) === null);
  if (twoSteps.some((one) => !usesOneTime(one)) && !recipient) return null;
  const needsWallet =
    twoSteps.some(usesOneTime) ||
    picked.some((one) => sentBy(one) === 'own' || (sentBy(one) !== null && destination.kind === 'wallet'));
  if (needsWallet && !address) return null;
  const parts = new Map<string, bigint>();
  for (const { id, deposit, asset } of picked) {
    const { amount } = readPart(amounts[id], deposit.balance, asset, undefined);
    if (amount === undefined) return null;
    parts.set(id, amount);
  }
  return {
    amountOf: ({ id }) => parts.get(id)!,
    destination,
    sentBy,
    recipientOf: (one) => (usesOneTime(one) ? 'one-time' : recipient!),
  };
};

/** Kept by the page, so a rejected signature or an error does not clear what was typed. */
export const useMoveSetup = (address: Address | undefined, seed: string | null) => {
  /** Null until the user changes it: then all of them. */
  const [ids, setIds] = useState<string[] | null>(null);
  const [amounts, setAmounts] = useState<Amounts>({});
  const [choices, setChoices] = useState(FIRST);
  /** Once the relayer could not do it. The wallet that sends it is public, so it is not the first offer. */
  const [ownOffered, setOwnOffered] = useState(false);
  const destination = useMemo(() => destinationOf(choices, seed), [choices, seed]);

  return {
    ids,
    setIds,
    amounts,
    setAmount: (id: string, value: string) => setAmounts({ ...amounts, [id]: value }),
    choices,
    choose: (change: Partial<Choices>) => setChoices({ ...choices, ...change }),
    ownOffered,
    setOwnOffered,
    sentBy: sentByOf(choices.way),
    destination,
    /** Another account, or a new list: what was picked is not of these deposits. */
    clear: () => {
      setIds(null);
      setAmounts({});
      // Two rounds to one address would show they belong together, so it is typed again.
      setChoices((all) => ({ ...all, typed: '' }));
    },
    complete: (picked: Ready[]) => completeSetup(choices, amounts, picked, { address, seed }),
    /** Back to what a saved list was started with. Null when it lacks something now, like a wallet. */
    restore: (saved: QueueSetup, picked: Ready[], parts: Amounts): Setup | null => {
      const { destination: to, ...rest } = saved;
      const next: Choices = {
        ...rest,
        kind: to.kind,
        typedAccount: to.kind === 'address' ? to.address : '',
      };
      setChoices(next);
      setIds(picked.map(({ id }) => id));
      setAmounts(parts);
      if (next.way === 'own') setOwnOffered(true);
      return completeSetup(next, parts, picked, { address, seed });
    },
  };
};

export const OWN_NOTE = 'This wallet pays the gas and will be public as the sender.';

type Props = {
  setup: ReturnType<typeof useMoveSetup>;
  picked: Ready[];
  address: Address | undefined;
  onReview: (setup: Setup) => void;
  onBack: () => void;
};

export const MoveSetup = ({ setup, picked, address, onReview, onBack }: Props) => {
  const { choices, choose } = setup;
  const { way, oneTime, typed, shieldEach, kind } = choices;
  const [opened, setOpened] = useState(false);
  // What the relayer could not do is behind it.
  const changing = opened || setup.ownOffered;
  const value = typed.trim();
  const valid = isUsableAddress(value);
  const twoSteps = picked.filter((one) => setup.sentBy(one) === null);
  const direct = picked.length - twoSteps.length;
  const native = twoSteps.filter(({ asset }) => hasOneTime(asset));
  const tokens = twoSteps.filter(({ asset }) => !hasOneTime(asset));
  const toTyped = oneTime ? tokens : twoSteps;
  const toOneTime = twoSteps.length - toTyped.length;
  const agreed = setup.complete(picked);
  return (
    <>
      <Card>
        <Title>Which v2 account gets it</Title>
        <DestinationField
          address={address}
          kind={kind}
          setKind={(next) => choose({ kind: next })}
          typedAccount={choices.typedAccount}
          setTypedAccount={(next) => choose({ typedAccount: next })}
          destination={setup.destination}
        />
      </Card>

      <Card>
        <Title>How it moves</Title>
        <Rows data-testid='move-how'>
          {direct > 0 && (
            <Row
              name={`Ethereum (${direct})`}
              value={way === 'own' ? 'One transaction, sent from your wallet' : 'One transaction, sent by the relayer'}
            />
          )}
          {toOneTime > 0 && (
            <Row name={`${placeOf(native)} (${toOneTime})`} value='Two steps, through a one-time address' />
          )}
          {toTyped.length > 0 && (
            <Row name={`${placeOf(toTyped)} (${toTyped.length})`} value='Two steps, through a wallet you pick' />
          )}
        </Rows>
        <Text>
          The amounts are public.{direct > 0 && ' On Ethereum no address sits in between.'}
          {twoSteps.length > 0 &&
            ' In two steps the address in between is public too. It is linked to your v1 deposit and to your new v2 balance.'}
        </Text>
        {direct > 0 && way === 'own' && <Text>{OWN_NOTE}</Text>}
        {toOneTime > 0 && (
          <Text>
            A one-time address is new for each deposit and made by your wallet. It signs twice, to check it can make the
            same address again. Gas is paid from what arrives.
          </Text>
        )}
        {toOneTime > 0 && agreed && native.some((one) => agreed.amountOf(one) < one.deposit.balance) && (
          <Notice severity='warning'>
            The rest of a deposit would get the same one-time address later, which ties both moves together.
          </Notice>
        )}

        {toTyped.length > 0 && (
          <>
            {oneTime && (
              <Text data-testid='move-no-one-time'>
                USDC and USDT cannot use a one-time address: it would hold nothing to pay gas with.
              </Text>
            )}
            <AddressField
              testId='move-recipient'
              label={oneTime ? 'Wallet for USDC and USDT' : 'Wallet for the move'}
              value={typed}
              onChange={(event) => choose({ typed: event.target.value })}
              error={value !== '' && !valid}
              helperText={
                value !== '' && !valid
                  ? 'This is not a valid address.'
                  : 'Gets the funds from v1, then sends them to v2. Use a wallet you control.'
              }
            />
            {address && value === '' && (
              <Button
                fullWidth
                variant='outlined'
                onClick={() => choose({ typed: address })}
                data-testid='move-use-wallet'
              >
                Use {shortAddress(address)}
              </Button>
            )}
            {valid && address && isAddressEqual(value, address) && (
              <Notice severity='warning'>If this wallet made your v1 deposit, anyone can tie the two together.</Notice>
            )}
            {toTyped.length > 1 && (
              <Notice severity='warning'>One address for several deposits also ties them to each other.</Notice>
            )}
          </>
        )}

        {!changing && (
          <Button size='small' variant='outlined' onClick={() => setOpened(true)} data-testid='move-change'>
            Change how it moves
          </Button>
        )}
        {changing && picked.some(({ asset }) => hasOneStep(asset)) && (
          <>
            <Text>On Ethereum</Text>
            <RadioGroup value={way} onChange={(event) => choose({ way: event.target.value as Choices['way'] })}>
              <FormControlLabel
                value='relayer'
                label='One transaction'
                control={<Radio size='small' />}
                data-testid='move-way-relayer'
              />
              {setup.ownOffered && (
                <FormControlLabel
                  value='own'
                  label='One transaction, sent from my wallet'
                  control={<Radio size='small' />}
                  data-testid='move-way-own'
                />
              )}
              <FormControlLabel
                value='two-steps'
                label='Two steps, through an address'
                control={<Radio size='small' />}
                data-testid='move-way-two-steps'
              />
            </RadioGroup>
          </>
        )}
        {changing && native.length > 0 && (
          <>
            <Text>Address in between</Text>
            <RadioGroup
              value={oneTime ? 'one-time' : 'typed'}
              onChange={(event) => choose({ oneTime: event.target.value !== 'typed' })}
            >
              <FormControlLabel
                value='one-time'
                label='A one-time address'
                control={<Radio size='small' />}
                data-testid='move-to-one-time'
              />
              <FormControlLabel
                value='typed'
                label='An address I type'
                control={<Radio size='small' />}
                data-testid='move-to-typed'
              />
            </RadioGroup>
          </>
        )}
        {changing && twoSteps.length > 0 && (
          <>
            <Text>Once it is there</Text>
            <RadioGroup
              value={shieldEach ? 'shield' : 'stop'}
              onChange={(event) => choose({ shieldEach: event.target.value === 'shield' })}
            >
              <FormControlLabel
                value='shield'
                label='Shield on v2'
                control={<Radio size='small' />}
                data-testid='move-then-shield'
              />
              <FormControlLabel
                value='stop'
                label='Stop there. I shield later'
                control={<Radio size='small' />}
                data-testid='move-then-stop'
              />
            </RadioGroup>
            {!shieldEach && <Text>Waiting, or shielding another amount, makes the link harder to see.</Text>}
          </>
        )}
      </Card>

      {!address && (
        <Card>
          <Wallets
            label={
              direct > 0 && kind === 'wallet'
                ? 'Connect the wallet for your v2 account'
                : direct > 0 && way === 'own'
                  ? 'Connect the wallet that sends it'
                  : toOneTime > 0
                    ? 'Connect the wallet that makes the one-time address'
                    : 'Or connect a wallet'
            }
          />
        </Card>
      )}

      <Footer>
        <Button variant='outlined' onClick={onBack} data-testid='move-back'>
          Back
        </Button>
        <Button
          variant='contained'
          disabled={!agreed}
          onClick={() => agreed && onReview(agreed)}
          data-testid='move-continue'
        >
          Continue
        </Button>
      </Footer>
    </>
  );
};

const placeOf = (list: Ready[]): string => {
  const here = list.filter(({ asset }) => hasOneStep(asset)).length;
  if (here === 0) return 'Other chains';
  return here === list.length ? 'Ethereum' : 'All chains';
};
