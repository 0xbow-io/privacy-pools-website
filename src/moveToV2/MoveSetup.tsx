'use client';

// What the user picks for a round: the v2 account, the address in between, and whether to stop there.
import { useMemo, useState } from 'react';
import { Button, FormControlLabel, Radio, RadioGroup } from '@mui/material';
import { formatUnits, getAddress, isAddressEqual, type Address } from 'viem';
import { AddressField, AmountField, DestinationField, type RareOf } from './MoveFields';
import { Notice, Text, Title, Wallets } from './MoveParts';
import { readAmount, shortAddress } from './amount';
import { hasOneStep } from './config';
import { isUsableAddress, MY_WALLET, type Destination } from './destination';
import { hasOneTime } from './oneTime';
import { v1KeyAccount } from './v1Key';
import type { Ready } from './list';
import type { SentBy } from './review';

/** A complete choice. */
export type Setup = {
  /** Of the only deposit. Several move whole. */
  amount: bigint;
  destination: Destination;
  /** Null when it goes in two steps, through an address. */
  sentBy: (ready: Ready) => SentBy | null;
  /** In two steps only. */
  recipientOf: (ready: Ready) => Address | 'one-time';
};

/** Kept by the page, so a rejected signature or an error does not clear what was typed. */
export const useMoveSetup = (address: Address | undefined, seed: string | null) => {
  const [typed, setTyped] = useState('');
  const [typedAmount, setTypedAmount] = useState('');
  const [way, setWay] = useState<SentBy | 'two-steps'>('relayer');
  /** Once the relayer could not do it. The wallet that sends it is public, so it is not the first offer. */
  const [ownOffered, setOwnOffered] = useState(false);
  const [oneTime, setOneTime] = useState(false);
  const [shieldEach, setShieldEach] = useState(true);
  const [kind, setKind] = useState<Destination['kind']>('wallet');
  const [typedAccount, setTypedAccount] = useState('');
  /** Null until it is complete. */
  const destination = useMemo((): Destination | null => {
    if (kind === 'wallet') return MY_WALLET;
    if (kind === 'v1-key') return seed === null ? null : { kind, address: v1KeyAccount(seed).address };
    const value = typedAccount.trim();
    return isUsableAddress(value) ? { kind, address: getAddress(value) } : null;
  }, [kind, seed, typedAccount]);

  const reset = ([first]: Ready[]) =>
    setTypedAmount(first ? formatUnits(first.deposit.balance, first.asset.decimals) : '');

  const sentBy = ({ asset }: Ready): SentBy | null => (hasOneStep(asset) && way !== 'two-steps' ? way : null);

  /** Null while something is missing. */
  const complete = (picked: Ready[]): Setup | null => {
    const value = typed.trim();
    const recipient = isUsableAddress(value) ? getAddress(value) : null;
    const usesOneTime = ({ asset }: Ready) => oneTime && hasOneTime(asset);
    if (!destination || picked.length === 0) return null;
    const twoSteps = picked.filter((one) => sentBy(one) === null);
    if (twoSteps.some((one) => !usesOneTime(one)) && !recipient) return null;
    const needsWallet =
      twoSteps.some(usesOneTime) ||
      picked.some((one) => sentBy(one) === 'own' || (sentBy(one) !== null && destination.kind === 'wallet'));
    if (needsWallet && !address) return null;
    const [first] = picked;
    const { amount } = readAmount(typedAmount, first.deposit.balance, first.asset);
    if (picked.length === 1 && amount === undefined) return null;
    return {
      amount: amount ?? first.deposit.balance,
      destination,
      sentBy,
      recipientOf: (one) => (usesOneTime(one) ? 'one-time' : recipient!),
    };
  };

  return {
    way,
    setWay,
    ownOffered,
    setOwnOffered,
    sentBy,
    typed,
    setTyped,
    typedAmount,
    setTypedAmount,
    oneTime,
    setOneTime,
    shieldEach,
    setShieldEach,
    kind,
    setKind,
    typedAccount,
    setTypedAccount,
    destination,
    reset,
    complete,
  };
};

export const OWN_NOTE = 'This wallet pays the gas and will be public as the sender.';

type Props = {
  setup: ReturnType<typeof useMoveSetup>;
  picked: Ready[];
  address: Address | undefined;
  rareOf: RareOf;
  onReview: (setup: Setup) => void;
  onBack: () => void;
};

export const MoveSetup = ({ setup, picked, address, rareOf, onReview, onBack }: Props) => {
  const { typed, setTyped, oneTime, setOneTime, shieldEach, setShieldEach } = setup;
  const value = typed.trim();
  const valid = isUsableAddress(value);
  const twoSteps = picked.filter((one) => setup.sentBy(one) === null);
  const direct = picked.length - twoSteps.length;
  const native = twoSteps.filter(({ asset }) => hasOneTime(asset));
  const tokens = twoSteps.filter(({ asset }) => !hasOneTime(asset));
  const toTyped = oneTime ? tokens : twoSteps;
  const needsAddress = toTyped.length > 0;
  const agreed = setup.complete(picked);
  return (
    <>
      <Title>{picked.length > 1 ? `Move ${picked.length} deposits` : 'Move a deposit'}</Title>
      {picked.length === 1 && (
        <AmountField ready={picked[0]} value={setup.typedAmount} rareOf={rareOf} onChange={setup.setTypedAmount} />
      )}
      <DestinationField {...setup} />

      {picked.some(({ asset }) => hasOneStep(asset)) && (
        <>
          <Text>On Ethereum</Text>
          <RadioGroup value={setup.way} onChange={(event) => setup.setWay(event.target.value as typeof setup.way)}>
            <FormControlLabel
              value='relayer'
              label='In one step'
              control={<Radio size='small' />}
              data-testid='move-way-relayer'
            />
            {setup.ownOffered && (
              <FormControlLabel
                value='own'
                label='In one step, sent from my wallet'
                control={<Radio size='small' />}
                data-testid='move-way-own'
              />
            )}
            <FormControlLabel
              value='two-steps'
              label='In two steps, through an address'
              control={<Radio size='small' />}
              data-testid='move-way-two-steps'
            />
          </RadioGroup>
          {setup.way === 'relayer' && <Text>No address in between. The amount is public.</Text>}
          {setup.way === 'own' && <Text>{OWN_NOTE}</Text>}
          {direct > 0 && twoSteps.length > 0 && <Text>Your deposits on other chains move in two steps:</Text>}
        </>
      )}

      {twoSteps.length > 0 && (
        <>
          <Text>Withdraw to</Text>
          {native.length > 0 && (
            <RadioGroup
              value={oneTime ? 'one-time' : 'typed'}
              onChange={(event) => setOneTime(event.target.value !== 'typed')}
            >
              <FormControlLabel
                value='typed'
                label='An address I type'
                control={<Radio size='small' />}
                data-testid='move-to-typed'
              />
              <FormControlLabel
                value='one-time'
                label='A one-time address'
                control={<Radio size='small' />}
                data-testid='move-to-one-time'
              />
            </RadioGroup>
          )}
          {oneTime && native.length > 0 && (
            <Text>
              A new address for each deposit, made by your wallet. It signs twice, to check it can make the same address
              again. Gas is paid from what arrives.
            </Text>
          )}
          {oneTime &&
            native.length === 1 &&
            picked.length === 1 &&
            agreed &&
            agreed.amount < picked[0].deposit.balance && (
              <Notice severity='warning'>
                The rest of this deposit would get the same address, which ties both moves together.
              </Notice>
            )}
          {(oneTime || native.length === 0) && tokens.length > 0 && (
            <Text data-testid='move-no-one-time'>
              USDC and USDT cannot use a one-time address: it would hold nothing to pay gas with.
            </Text>
          )}
          {needsAddress && (
            <>
              <AddressField
                testId='move-recipient'
                label={oneTime && tokens.length > 0 ? 'Wallet for USDC and USDT' : 'Wallet for the move'}
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                error={value !== '' && !valid}
                helperText={
                  value !== '' && !valid
                    ? 'This is not a valid address.'
                    : 'Gets the funds from v1, then sends them to v2. Use a wallet you control.'
                }
              />
              {address && value === '' && (
                <Button fullWidth variant='outlined' onClick={() => setTyped(address)} data-testid='move-use-wallet'>
                  Use {shortAddress(address)}
                </Button>
              )}
            </>
          )}
          {!address && (
            <Wallets label={needsAddress ? 'Or connect the wallet to use' : 'Connect the wallet that makes it'} />
          )}
          <Text>Amounts and this address are public. It is linked to your v1 deposit and to your new v2 balance.</Text>
          {needsAddress && valid && address && isAddressEqual(value, address) && (
            <Notice severity='warning'>If this wallet made your v1 deposit, anyone can tie the two together.</Notice>
          )}
          {needsAddress && toTyped.length > 1 && (
            <Notice severity='warning'>One address for several deposits also ties them to each other.</Notice>
          )}

          <Text>Then</Text>
          <RadioGroup
            value={shieldEach ? 'shield' : 'stop'}
            onChange={(event) => setShieldEach(event.target.value === 'shield')}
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
      {direct > 0 && !address && twoSteps.length === 0 && (
        <Wallets
          label={
            setup.kind === 'wallet'
              ? 'Connect the wallet for your v2 account'
              : setup.way === 'own'
                ? 'Connect the wallet that sends it'
                : 'Or connect a wallet'
          }
        />
      )}

      <Button
        fullWidth
        variant='contained'
        disabled={!agreed}
        onClick={() => agreed && onReview(agreed)}
        data-testid='move-continue'
      >
        Review
      </Button>
      <Button fullWidth onClick={onBack}>
        Back
      </Button>
    </>
  );
};
