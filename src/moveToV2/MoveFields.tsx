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
import { isAddressEqual, type Address } from 'viem';
import { useAccountContext } from '~/hooks';
import { useClipboard } from '~/utils/clipboard';
import { Choice } from './FlowParts';
import { shortAddress } from './amount';
import { accountKeyOf, v1KeyAccount } from './v1Key';
import type { Destination } from './destination';
import type { Shielded } from './saved';

const KINDS: { kind: Destination['kind']; name: string; text: string }[] = [
  { kind: 'wallet', name: 'My wallet', text: 'Open v2 with the same wallet to see it.' },
  { kind: 'v1-key', name: 'My v1 key', text: 'Sign in to v2 with your v1 account key. This page gives you the key.' },
  { kind: 'address', name: 'Another account', text: 'An address you type. Only it can spend the funds.' },
];

/** How many transactions the wallet is asked for depends on whose account it is. */
export const registerNote = ({ kind }: Destination): string =>
  kind === 'v1-key'
    ? 'This v2 account is not set up yet. Your wallet will ask for one small transaction, once, and will be public as the one that set it up.'
    : 'Your v2 account is not set up yet. Your wallet will ask for two small transactions, once.';

export const AddressField = ({ testId, ...props }: TextFieldProps & { testId: string }) => (
  <TextField
    fullWidth
    placeholder='0x…'
    slotProps={{ htmlInput: { 'data-testid': testId, spellCheck: false, autoComplete: 'off' } }}
    {...props}
  />
);

type DestinationFieldProps = {
  /** The connected wallet. */
  address: Address | undefined;
  kind: Destination['kind'];
  setKind: (kind: Destination['kind']) => void;
  typedAccount: string;
  setTypedAccount: (value: string) => void;
  destination: Destination | null;
};

export const DestinationField = ({
  address,
  kind,
  setKind,
  typedAccount,
  setTypedAccount,
  destination,
}: DestinationFieldProps) => {
  const wrong = typedAccount.trim() !== '' && !destination;
  return (
    <Stack width='100%' gap='0.8rem'>
      <RadioGroup value={kind} onChange={(event) => setKind(event.target.value as Destination['kind'])}>
        {KINDS.map((option) => (
          <FormControlLabel
            key={option.kind}
            value={option.kind}
            label={
              <Choice
                name={option.name}
                text={option.kind === 'wallet' && address ? `${shortAddress(address)}. ${option.text}` : option.text}
              />
            }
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
          helperText={wrong ? 'This is not a valid address.' : 'This address will own the funds.'}
        />
      )}
    </Stack>
  );
};

/** The whole address: it is the only thing that says who gets the funds. */
export const DestinationRow = ({ destination, wallet }: { destination: Destination; wallet?: Address }) => (
  <Stack direction='row' justifyContent='space-between' gap='1.6rem' data-testid='move-destination'>
    <Typography fontSize='1.4rem' color='text.secondary' whiteSpace='nowrap'>
      Goes to
    </Typography>
    <Box textAlign='right'>
      <Typography fontSize='1.4rem'>
        {KINDS.find(({ kind }) => kind === destination.kind)!.name}
        {destination.kind === 'wallet' && wallet && `, ${shortAddress(wallet)}`}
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
  // Which key is not kept, so the one of the open account is not shown as if it were that one.
  if (!destination.address) return <Small>Sign in to v2 with the key of the v1 account you moved it from.</Small>;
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
