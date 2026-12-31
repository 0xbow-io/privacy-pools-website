'use client';

// The third step: everything that will move, in one table.
import { Box, Button, Typography } from '@mui/material';
import { useAccount } from 'wagmi';
import { Footer, ReviewRow, Small, totalsText } from './FlowParts';
import { DestinationRow } from './MoveFields';
import { Notice, Row, Rows, Text } from './MoveParts';
import { OWN_NOTE } from './MoveSetup';
import { depositName, type RareOf } from './PickDeposits';
import { amountText } from './amount';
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

/** What is there in the end. Gas for the shield from a one-time address comes out of what arrives. */
const endsWith = (review: AnyReview): bigint =>
  receivedOf(review) + (!isOneStep(review) && review.spareGas !== null && review.spareGas < 0n ? review.spareGas : 0n);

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
  const twoSteps = agreed.filter(({ review }) => !isOneStep(review)).length;
  const rare = agreed.filter(({ ready, review }) => rareOf(ready, review.amount) !== null).length;
  const own = agreed.some(({ review }) => isOneStep(review) && review.ownGasWei !== null);
  const onlyWithdraws = twoSteps === agreed.length && !shieldEach;
  // Some of it stops at an address, so it is not said to be on v2.
  const getName = twoSteps > 0 && !shieldEach ? 'You receive' : 'You get on v2';
  const feeName = own ? 'Fee' : 'Relayer fee';
  const getsOf = (review: AnyReview) => (shieldEach ? endsWith(review) : receivedOf(review));
  return (
    <>
      <Box width='100%' data-testid='move-review'>
        <ReviewRow data-head>
          <Small>Deposit</Small>
          <Small className='figure'>You migrate</Small>
          <Small className='figure'>{feeName}</Small>
          <Small className='figure'>{getName}</Small>
        </ReviewRow>
        {reviewed.map((one) => (
          <ReviewRow key={one.ready.id} data-testid='move-review-item'>
            <Box minWidth={0}>
              <Typography fontSize='1.4rem' fontWeight={600}>
                {amountText(one.ready.deposit.balance, one.ready.asset)}
              </Typography>
              <Small>{depositName(one.ready.deposit)}</Small>
            </Box>
            {isAgreed(one) ? (
              <Figures {...one} gets={getsOf(one.review)} names={[feeName, getName]} />
            ) : (
              <Box className='wide'>
                <Refused text={one.refused} />
              </Box>
            )}
          </ReviewRow>
        ))}
      </Box>
      <Rows>
        <Row
          name={getName}
          value={totalsText(agreed.map(({ ready: { asset }, review }) => ({ asset, amount: getsOf(review) })))}
        />
        <DestinationRow destination={agreed[0].review.destination} wallet={address} />
        {rest.some(({ amount }) => amount > 0n) && <Row name='Stays in v1' value={totalsText(rest)} />}
      </Rows>
      {agreed.length < reviewed.length && <Text>The ones that cannot move stay in v1.</Text>}
      {rare > 0 && (
        <Notice severity='warning' data-testid='move-review-rare'>
          Few v1 deposits have {agreed.length === 1 ? 'this amount' : `${rare} of these amounts`}, so{' '}
          {rare === 1 ? 'it is' : 'they are'} easier to trace back to yours.
        </Notice>
      )}
      {own && <Text data-testid='move-own-note'>{OWN_NOTE}</Text>}
      {twoSteps > 0 && (
        <Text>
          {shieldEach
            ? 'What goes through an address is shielded once it arrives. Gas for that comes on top of the fee.'
            : 'What goes to an address stays there. You shield it later, from here.'}
        </Text>
      )}
      {agreed.length > 1 && <Text>They move one after another. You can close this while it runs.</Text>}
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

const Refused = ({ text }: { text: string }) => <Notice severity='warning'>{text}</Notice>;

type FiguresProps = Agreed & { gets: bigint; names: [string, string] };

const Figures = ({ ready: { asset }, review, gets, names: [feeName, getName] }: FiguresProps) => {
  const figures = [
    { name: 'You migrate', value: amountText(review.amount, asset) },
    { name: feeName, value: feeText(review, asset) },
    { name: getName, value: amountText(gets, asset) },
  ];
  return (
    <>
      {figures.map(({ name, value }, index) => (
        <Typography key={name} className='figure' fontSize='1.4rem' fontWeight={index === 2 ? 600 : 400}>
          <span className='name'>{name}</span>
          <span>{value}</span>
        </Typography>
      ))}
      {!isOneStep(review) && (
        <>
          <Small className='wide' sx={{ overflowWrap: 'anywhere' }}>
            {review.oneTime ? 'Through your one-time address' : 'Through'} {review.recipient}
            {review.oneTime &&
              review.spareGas !== null &&
              `. About ${amountText(-review.spareGas, asset)} stays there for gas`}
          </Small>
          {isBelowMinimum(review) && (
            <Box className='wide'>
              <Notice severity='warning'>
                After gas this is below the {amountText(review.minimum, asset)} v2 minimum, so you will not be able to
                shield it on its own.
              </Notice>
            </Box>
          )}
          {review.needsGas && (
            <Box className='wide'>
              <Notice severity='warning'>
                This wallet will need more {MOVE_CHAINS[asset.chainId].gasCoin} for gas to shield it.
              </Notice>
            </Box>
          )}
        </>
      )}
    </>
  );
};
