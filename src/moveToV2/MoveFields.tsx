'use client';

// What the user picks before anything is quoted, and what each v2 account is called on screen.
import { useState } from 'react';
import {
  Box,
  Button,
  FormControlLabel,
  Radio,
  RadioGroup,
  Stack,
  styled,
  TextField,
  Typography,
  type TextFieldProps,
} from '@mui/material';
import { formatUnits, isAddressEqual, type Address } from 'viem';
import { useAccountContext } from '~/hooks';
import { useClipboard } from '~/utils/clipboard';
import { Notice } from './MoveParts';
import { amountText, readAmount } from './amount';
import { accountKeyOf, v1KeyAccount } from './v1Key';
import type { RareAmount } from './commonAmount';
import type { Destination } from './destination';
import type { Ready } from './list';
import type { Shielded } from './saved';

const KINDS: { kind: Destination['kind']; label: string }[] = [
  { kind: 'wallet', label: 'My wallet' },
  { kind: 'address', label: 'Another account' },
  { kind: 'v1-key', label: 'My v1 key' },
];

/** How many transactions the wallet is asked for depends on whose account it is. */
export const registerNote = ({ kind }: Destination): string =>
  kind === 'v1-key'
    ? 'This v2 account is not set up yet. Your wallet will ask for one small transaction, once, and will be public as the one that set it up.'
    : 'Your v2 account is not set up yet. Your wallet will ask for two small transactions, once.';

export const RARE_AMOUNT = 'Few v1 deposits have this amount, so it is easier to trace back to yours.';

/** Null when the amount is common, or nothing is known about it. */
export type RareOf = (ready: Ready, amount: bigint) => RareAmount | null;

type AmountFieldProps = { ready: Ready; value: string; rareOf: RareOf; onChange: (value: string) => void };

/** Any part of a deposit can move. The rest stays in v1. */
export const AmountField = ({ ready, value, rareOf, onChange }: AmountFieldProps) => {
  const { asset } = ready;
  const { balance } = ready.deposit;
  const { amount, problem } = readAmount(value, balance, asset);
  const rest = amount !== undefined && amount < balance ? balance - amount : 0n;
  const rare = amount === undefined ? null : rareOf(ready, amount);
  const instead = rare?.instead ?? null;
  let help = `Of ${amountText(balance, asset)}`;
  if (rest > 0n) help = `${amountText(rest, asset)} stays in v1. You can move it later.`;
  return (
    <>
      <TextField
        fullWidth
        label={`Amount in ${asset.symbol}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        error={problem !== undefined}
        helperText={problem ?? help}
        slotProps={{
          htmlInput: { 'data-testid': 'move-amount-input', inputMode: 'decimal', autoComplete: 'off' },
          input: {
            endAdornment: (
              <Button
                size='small'
                onClick={() => onChange(formatUnits(balance, asset.decimals))}
                data-testid='move-max'
              >
                Max
              </Button>
            ),
          },
        }}
      />
      {rare && (
        <Notice severity='warning' data-testid='move-rare'>
          {RARE_AMOUNT}
        </Notice>
      )}
      {instead !== null && (
        <Button
          fullWidth
          variant='outlined'
          onClick={() => onChange(formatUnits(instead, asset.decimals))}
          data-testid='move-common'
        >
          Move {formatUnits(instead, asset.decimals)} {asset.symbol} instead
        </Button>
      )}
    </>
  );
};

export const AddressField = ({ testId, ...props }: TextFieldProps & { testId: string }) => (
  <TextField
    fullWidth
    placeholder='0x…'
    slotProps={{ htmlInput: { 'data-testid': testId, spellCheck: false, autoComplete: 'off' } }}
    {...props}
  />
);

type DestinationFieldProps = {
  kind: Destination['kind'];
  setKind: (kind: Destination['kind']) => void;
  typedAccount: string;
  setTypedAccount: (value: string) => void;
  destination: Destination | null;
};

export const DestinationField = ({
  kind,
  setKind,
  typedAccount,
  setTypedAccount,
  destination,
}: DestinationFieldProps) => {
  const wrong = typedAccount.trim() !== '' && !destination;
  return (
    <Stack width='100%' gap='0.8rem'>
      <Small>Shield to</Small>
      <RadioGroup value={kind} onChange={(event) => setKind(event.target.value as Destination['kind'])}>
        {KINDS.map((option) => (
          <FormControlLabel
            key={option.kind}
            value={option.kind}
            label={option.label}
            control={<Radio size='small' />}
            data-testid={`move-dest-${option.kind}`}
          />
        ))}
      </RadioGroup>
      {kind === 'address' && (
        <AddressField
          testId='move-dest-input'
          label='Owner on v2'
          value={typedAccount}
          onChange={(event) => setTypedAccount(event.target.value)}
          error={wrong}
          helperText={
            wrong ? 'This is not a valid address.' : 'This address will own the funds. Only it can spend them.'
          }
        />
      )}
      {kind === 'v1-key' && (
        <Small>
          A v2 account made from your v1 phrase. You sign in to v2 with an account key, not with your wallet. This page
          gives you the key.
        </Small>
      )}
    </Stack>
  );
};

/** The whole address: it is the only thing that says who gets the funds. */
export const DestinationRow = ({ destination }: { destination: Destination }) => (
  <Stack direction='row' justifyContent='space-between' gap='1.6rem' data-testid='move-destination'>
    <Typography fontSize='1.4rem' color='text.secondary' whiteSpace='nowrap'>
      Shield to
    </Typography>
    <Box textAlign='right'>
      <Typography fontSize='1.4rem'>
        {destination.kind === 'wallet' && 'Your v2 account'}
        {destination.kind === 'address' && 'Another account'}
        {destination.kind === 'v1-key' && 'Your v1 key'}
      </Typography>
      {destination.kind !== 'wallet' && (
        <Typography fontSize='1.2rem' sx={{ overflowWrap: 'anywhere' }}>
          {destination.address}
        </Typography>
      )}
    </Box>
  </Stack>
);

/** Said once the funds are there: how to get to them. */
export const DoneNote = ({ destination }: { destination: Shielded['destination'] }) => {
  if (!destination) return <Small>Open v2 with the same wallet to see it.</Small>;
  if (destination.kind === 'address') {
    return (
      <Small sx={{ overflowWrap: 'anywhere' }}>
        It belongs to {destination.address ?? 'the account you picked'}. Only its owner can see and spend it.
      </Small>
    );
  }
  return <V1KeyAccount owner={destination.address} />;
};

/** The way back to an account made from the phrase, whether or not anything is left to move. */
export const V1KeyAccount = ({ owner }: { owner?: Address }) => {
  const { seed } = useAccountContext();
  const [open, setOpen] = useState(false);
  // Signed out, or in to another account: a key on screen is not theirs any more.
  const [shownFor, setShownFor] = useState(seed);
  if (shownFor !== seed) {
    setShownFor(seed);
    setOpen(false);
  }
  /** Made when asked for, and handed to the screen only. */
  const read = async (): Promise<string | null> =>
    seed === null || (owner && !isAddressEqual(v1KeyAccount(seed).address, owner)) ? null : accountKeyOf(seed);
  if (open) return <AccountKey read={read} />;
  return (
    <Button size='small' variant='outlined' onClick={() => setOpen(true)} data-testid='move-v1-key-account'>
      Open my v1 key account
    </Button>
  );
};

/** The secret stays in this component, and only while it is on screen. */
const AccountKey = ({ read }: { read: () => Promise<string | null> }) => {
  const [key, setKey] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const { copied, copyToClipboard } = useClipboard();
  const use = async (then: (key: string) => unknown) => {
    const value = key ?? (await read().catch(() => null));
    setMissing(value === null);
    if (value !== null) await then(value);
  };
  return (
    <Stack width='100%' gap='0.8rem'>
      <Small>
        Sign in to v2 with this account key. Anyone who has it can spend your funds. Your v1 phrase also gives it back.
      </Small>
      {key !== null && <Secret data-testid='move-account-key'>{key}</Secret>}
      <Stack direction='row' gap='0.8rem'>
        <Button
          fullWidth
          variant='outlined'
          onClick={() => (key === null ? use(setKey) : setKey(null))}
          data-testid='move-key-reveal'
        >
          {key === null ? 'Show account key' : 'Hide'}
        </Button>
        <Button
          fullWidth
          variant='outlined'
          onClick={() => use((value) => copyToClipboard(value).catch(() => setKey(value)))}
          data-testid='move-key-copy'
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </Stack>
      {missing && <Small>Sign in to the same v1 account to see it.</Small>}
    </Stack>
  );
};

const Small = styled(Typography)(({ theme }) => ({
  fontSize: '1.4rem',
  lineHeight: 1.6,
  color: theme.palette.text.secondary,
}));

const Secret = styled(Box)(({ theme }) => ({
  width: '100%',
  padding: '1.2rem',
  fontFamily: 'monospace',
  fontSize: '1.2rem',
  overflowWrap: 'anywhere',
  border: `1px solid ${theme.palette.divider}`,
}));
