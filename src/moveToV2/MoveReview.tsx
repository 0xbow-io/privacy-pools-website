'use client';

// The third step: what arrives, what it is made of, and where it goes. Every figure is said once.
import type { ReactNode } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { useAccount } from 'wagmi';
import { Footer, ReviewRow, Small, totalsText } from './FlowParts';
import { DestinationRow } from './MoveFields';
import { Notice, Row, Rows } from './MoveParts';
import { OWN_NOTE } from './MoveSetup';
import { depositName, type RareOf } from './PickDeposits';
import { amountText, shortAddress } from './amount';
import { MOVE_CHAINS } from './config';
import { isBelowMinimum, isOneStep, receivedOf, type AnyReview } from './review';
import { ethAtLeast } from './wallet';
import type { Ready } from './list';

export type Agreed = { ready: Ready; review: AnyReview };
export type Reviewed = Agreed | { ready: Ready; review?: undefined; refused: string };
export const isAgreed = (one: Reviewed): one is Agreed => one.review !== undefined;

export const feeText = (review: AnyReview, asset: Ready['asset']): string =>
  isOneStep(review) && review.ownGasWei !== null
    ? `Gas, about ${ethAtLeast(review.ownGasWei)} ETH`
    : amountText(review.amount - receivedOf(review), asset);

/** Gas for the shield, when it comes out of what arrives at the address. */
const gasOf = (review: AnyReview, shieldEach: boolean): bigint =>
  !isOneStep(review) && shieldEach && review.spareGas !== null && review.spareGas < 0n ? -review.spareGas : 0n;

/** What ends up on v2, or at the address when nothing is shielded from it. */
const landsOf = (review: AnyReview, shieldEach: boolean): bigint => receivedOf(review) - gasOf(review, shieldEach);

/** The user's own wallet pays the gas, apart from the amount. */
const paysOwnGas = (review: AnyReview): boolean => isOneStep(review) && review.ownGasWei !== null;

const MINUS = '\u2212';

type Props = {
  reviewed: Reviewed[];
  rareOf: RareOf;
  shieldEach: boolean;
  onGo: () => void;
  onBack: () => void;
};

export const MoveReview = ({ reviewed, rareOf, shieldEach, onGo, onBack }: Props) => {
  const { address } = useAccount();
  const agreed = reviewed.filter(isAgreed);
  const rest = agreed.map(({ ready: { asset, deposit }, review }) => ({
    asset,
    amount: deposit.balance - review.amount,
  }));
  const twoSteps = agreed.filter(({ review }) => !isOneStep(review));
  const rare = agreed.filter(({ ready, review }) => rareOf(ready, review.amount) !== null).length;
  const own = agreed.some(({ review }) => paysOwnGas(review));
  const onlyWithdraws = twoSteps.length === agreed.length && !shieldEach;
  // Some of it stops at an address, so it is not said to be on v2.
  const label = twoSteps.length > 0 && !shieldEach ? 'You receive' : 'You get on v2';
  const feeName = own ? 'Fee' : 'Relayer fee';
  // An estimate of gas is in the figure.
  const about = agreed.some(({ review }) => gasOf(review, shieldEach) > 0n);
  const total = totalsText(
    agreed.map(({ ready: { asset }, review }) => ({ asset, amount: landsOf(review, shieldEach) })),
  );
  // The wallet that shields pays its gas itself, so no figure here shows it.
  const gasApart = shieldEach && twoSteps.some(({ review }) => gasOf(review, shieldEach) === 0n);
  const single = reviewed.length === 1 && agreed.length === 1 ? agreed[0] : null;

  return (
    <>
      {single ? (
        <One {...single} label={label} shieldEach={shieldEach} wallet={address} />
      ) : (
        <>
          <Box width='100%' data-testid='move-review'>
            <ReviewRow data-head>
              <Small>Deposit</Small>
              <Small className='figure'>You migrate</Small>
              <Small className='figure'>{feeName}</Small>
              <Small className='figure'>{label}</Small>
            </ReviewRow>
            {reviewed.map((one) => (
              <ReviewRow key={one.ready.id} data-testid='move-review-item'>
                <Box minWidth={0}>
                  <Typography fontSize='1.4rem' fontWeight={600}>
                    {amountText(one.ready.deposit.balance, one.ready.asset)}
                  </Typography>
                  <Small>{depositName(one.ready.deposit)}</Small>
                  {isAgreed(one) && !isOneStep(one.review) && (
                    <Small title={one.review.recipient}>Via {shortAddress(one.review.recipient)}</Small>
                  )}
                </Box>
                {isAgreed(one) ? (
                  <Figures {...one} label={label} feeName={feeName} shieldEach={shieldEach} />
                ) : (
                  <Box className='wide'>
                    <Notice severity='warning'>{one.refused}</Notice>
                  </Box>
                )}
              </ReviewRow>
            ))}
          </Box>
          <Rows>
            <Row name={label} value={`${about ? 'About ' : ''}${total}`} />
            <DestinationRow destination={agreed[0].review.destination} wallet={address} />
            {rest.some(({ amount }) => amount > 0n) && <Row name='Stays in v1' value={totalsText(rest)} />}
          </Rows>
        </>
      )}
      {(rare > 0 || own) && (
        <Notice severity='warning'>
          {rare > 0 && (
            <span data-testid='move-review-rare'>
              Few v1 deposits have {agreed.length === 1 ? 'this amount' : `${rare} of these amounts`}, so{' '}
              {rare === 1 ? 'it is' : 'they are'} easier to trace back to yours.{' '}
            </span>
          )}
          {own && <span data-testid='move-own-note'>{OWN_NOTE}</span>}
        </Notice>
      )}
      {agreed.length < reviewed.length && <Small>The ones that cannot move stay in v1.</Small>}
      {twoSteps.length > 0 && !shieldEach && (
        <Small>What goes to an address stays there. You shield it later, from here.</Small>
      )}
      {gasApart && <Small>The wallet that shields from an address pays the gas for it.</Small>}
      <Footer>
        <Button variant='outlined' onClick={onBack} data-testid='move-back'>
          Back
        </Button>
        <Button variant='contained' onClick={onGo} data-testid='move-confirm'>
          {onlyWithdraws ? 'Withdraw' : 'Migrate'} {agreed.length} {agreed.length === 1 ? 'deposit' : 'deposits'}
        </Button>
      </Footer>
    </>
  );
};

type Shown = Agreed & { label: string; shieldEach: boolean };

/** One deposit: the figure that matters, then how it comes about, then where it goes. No table. */
const One = ({ ready: { asset, deposit }, review, label, shieldEach, wallet }: Shown & { wallet?: `0x${string}` }) => {
  const gas = gasOf(review, shieldEach);
  const left = deposit.balance - review.amount;
  return (
    <>
      <Stack width='100%' gap='0.4rem' data-testid='move-review'>
        <Small>{label}</Small>
        <Typography
          fontSize={{ xs: '2.2rem', sm: '2.8rem' }}
          fontWeight={600}
          lineHeight={1.2}
          data-testid='move-review-total'
        >
          {gas > 0n && 'About '}
          {amountText(landsOf(review, shieldEach), asset)}
        </Typography>
      </Stack>
      <Rows data-testid='move-review-item'>
        <Fact name='From' value={depositName(deposit)} />
        <Fact name='You migrate' value={amountText(review.amount, asset)} />
        {paysOwnGas(review) ? (
          <Fact name='Gas, paid by this wallet' value={feeText(review, asset).replace('Gas, about', 'About')} />
        ) : (
          <Fact name='Relayer fee' value={`${MINUS} ${feeText(review, asset)}`} />
        )}
        {gas > 0n && <Fact name='Kept for gas' value={`${MINUS} about ${amountText(gas, asset)}`} />}
        <Line />
        <DestinationRow destination={review.destination} wallet={wallet} />
        {!isOneStep(review) && (
          <Fact
            name={review.oneTime ? 'Via one-time address' : 'Via'}
            value={shortAddress(review.recipient)}
            title={review.recipient}
          />
        )}
        {left > 0n && <Fact name='Stays in v1' value={amountText(left, asset)} />}
      </Rows>
      <Warnings asset={asset} review={review} />
    </>
  );
};

const Figures = ({ ready: { asset }, review, label, feeName, shieldEach }: Shown & { feeName: string }) => {
  const gas = gasOf(review, shieldEach);
  return (
    <>
      <Typography className='figure' fontSize='1.4rem'>
        <span className='name'>You migrate</span>
        <span>{amountText(review.amount, asset)}</span>
      </Typography>
      <Typography className='figure' fontSize='1.4rem'>
        <span className='name'>{feeName}</span>
        <span>
          {feeText(review, asset)}
          {gas > 0n && <Extra>+ gas {amountText(gas, asset)}</Extra>}
        </span>
      </Typography>
      <Typography className='figure' fontSize='1.4rem' fontWeight={600}>
        <span className='name'>{label}</span>
        <span>
          {gas > 0n && 'About '}
          {amountText(landsOf(review, shieldEach), asset)}
        </span>
      </Typography>
      {!isOneStep(review) && (isBelowMinimum(review) || review.needsGas) && (
        <Box className='wide'>
          <Warnings asset={asset} review={review} />
        </Box>
      )}
    </>
  );
};

/** What can still go wrong with one deposit. Rare, so it is not part of the rows. */
const Warnings = ({ asset, review }: { asset: Ready['asset']; review: AnyReview }) => {
  if (isOneStep(review)) return null;
  return (
    <>
      {isBelowMinimum(review) && (
        <Notice severity='warning'>
          After gas this is below the {amountText(review.minimum, asset)} v2 minimum, so you will not be able to shield
          it on its own.
        </Notice>
      )}
      {review.needsGas && (
        <Notice severity='warning'>
          This wallet will need more {MOVE_CHAINS[asset.chainId].gasCoin} for gas to shield it.
        </Notice>
      )}
    </>
  );
};

/** A row whose value stays in one piece. The name gives way on a narrow screen. */
const Fact = ({ name, value, title }: { name: string; value: string; title?: string }) => (
  <Stack direction='row' justifyContent='space-between' gap='1.6rem'>
    <Typography fontSize='1.4rem' color='text.secondary'>
      {name}
    </Typography>
    <Typography fontSize='1.4rem' textAlign='right' whiteSpace='nowrap' title={title}>
      {value}
    </Typography>
  </Stack>
);

const Line = () => <Box sx={{ borderTop: '1px solid', borderColor: 'divider' }} />;

const Extra = ({ children }: { children: ReactNode }) => (
  <Typography component='span' display='block' fontSize='1.2rem' color='text.secondary'>
    {children}
  </Typography>
);
