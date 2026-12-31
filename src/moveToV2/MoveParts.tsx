'use client';

// Small pieces the move page and its steps share.
import { useMemo, type ReactNode } from 'react';
import { CheckmarkFilled, CircleDash, CircleFilled } from '@carbon/icons-react';
import { Alert, Box, Button, CircularProgress, Link, Stack, styled, Typography } from '@mui/material';
import { useAuthContext, useCustomConnect, useGoTo, useModal } from '~/hooks';
import { ModalType } from '~/types';
import { getUniqueConnectors, ROUTER } from '~/utils';
import { V2_APP_URL } from '~/utils/v2Link';
import { returnToMoveAfterSignIn } from '~/utils/v2Move';
import { MOVE_STEPS, type Step, type StepId } from './steps';
import type { Problem } from './useRun';

/** Where the move is, and what each step asks of the user. Always on screen. */
export const Steps = ({
  now,
  steps = MOVE_STEPS,
  count,
}: {
  now: StepId;
  steps?: readonly Step[];
  /** With several deposits: the one on its way, how many are done, and of how many. */
  count?: { at: number; done: number; total: number };
}) => {
  const at = steps.findIndex(({ id }) => id === now);
  return (
    <Card data-testid='move-steps' data-step={now}>
      {count && (
        <Typography fontSize='1.6rem' fontWeight={600} data-testid='move-count'>
          Deposit {count.at} of {count.total}. {count.done} done.
        </Typography>
      )}
      <Stack component='ol' width='100%' gap='0.8rem' margin={0} padding={0}>
        {steps.map(({ id, name, who, text }, index) => (
          <Stack
            component='li'
            key={id}
            direction='row'
            alignItems='flex-start'
            gap='1rem'
            aria-current={index === at ? 'step' : undefined}
          >
            <Box
              sx={{
                display: 'flex',
                paddingTop: '0.3rem',
                color: index < at ? 'success.main' : index === at ? 'text.primary' : 'text.disabled',
              }}
            >
              {index < at && <CheckmarkFilled size={16} />}
              {index === at && <CircleFilled size={16} />}
              {index > at && <CircleDash size={16} />}
            </Box>
            <Box>
              <Typography
                fontSize='1.4rem'
                fontWeight={index === at ? 600 : 400}
                color={index === at ? 'text.primary' : 'text.secondary'}
              >
                {name}
              </Typography>
              <Typography fontSize='1.2rem' color='text.secondary'>
                <strong>{who === 'you' ? 'You: ' : 'Only wait: '}</strong>
                {text}
              </Typography>
            </Box>
          </Stack>
        ))}
      </Stack>
    </Card>
  );
};

export const Notice = ({
  severity,
  children,
  ...rest
}: {
  severity: 'error' | 'warning' | 'info';
  children: ReactNode;
  'data-testid'?: string;
}) => (
  <Alert severity={severity} sx={{ width: '100%', fontSize: '1.3rem' }} data-testid={`move-${severity}`} {...rest}>
    {children}
  </Alert>
);

export const ProblemNotice = ({
  problem: { text, openV2 },
  href = V2_APP_URL,
}: {
  problem: Problem;
  href?: string;
}) => (
  <Notice severity='error'>
    {text}{' '}
    {openV2 && (
      <Link href={href} target='_blank' rel='noopener noreferrer' color='inherit'>
        Open v2
      </Link>
    )}
  </Notice>
);

export const Progress = ({ text }: { text: string }) => (
  <Stack alignItems='center' gap='1.6rem' padding='1.6rem 0' role='status' width='100%'>
    <CircularProgress size='3.2rem' />
    <Typography variant='body1' textAlign='center' data-testid='move-progress'>
      {text}
    </Typography>
  </Stack>
);

export const Amount = ({ label, value, testId }: { label: string; value: string; testId?: string }) => (
  <Stack alignItems='flex-start' gap='0.4rem' data-testid={testId}>
    <Text>{label}</Text>
    <Typography fontSize='2.4rem' fontWeight={600} data-testid='move-amount'>
      {value}
    </Typography>
  </Stack>
);

export const Row = ({ name, value }: { name: string; value: string }) => (
  <Stack direction='row' justifyContent='space-between' gap='1.6rem'>
    <Typography fontSize='1.4rem' color='text.secondary'>
      {name}
    </Typography>
    <Typography fontSize='1.4rem' textAlign='right' sx={{ overflowWrap: 'anywhere' }}>
      {value}
    </Typography>
  </Stack>
);

/** Opens v1's own sign-in, and comes back here after it. */
export const SignInButton = () => {
  const goTo = useGoTo();
  const { hasWallet } = useAuthContext();
  const { setModalOpen, closeModal } = useModal();
  const signIn = () => {
    returnToMoveAfterSignIn();
    if (hasWallet) {
      closeModal();
      goTo(ROUTER.account.base);
    } else setModalOpen(ModalType.CONNECT);
  };
  return (
    <Button fullWidth variant='contained' onClick={signIn} data-testid='move-sign-in'>
      Sign in to v1
    </Button>
  );
};

export const Wallets = ({ label }: { label: string }) => {
  const { availableConnectors, customConnect } = useCustomConnect();
  const connectors = useMemo(() => getUniqueConnectors(availableConnectors), [availableConnectors]);
  return (
    <Stack width='100%' gap='0.8rem'>
      <Text>{label}</Text>
      {connectors.map((connector) => (
        <Button
          key={connector.uid}
          fullWidth
          variant='outlined'
          sx={{ textTransform: 'none' }}
          onClick={() => customConnect(connector)}
          data-testid={`move-wallet-${connector.id}`}
        >
          {(connector as { rkDetails?: { name?: string } }).rkDetails?.name ?? connector.name}
        </Button>
      ))}
    </Stack>
  );
};

// The two wallet sign-ins open different accounts, so an empty one may just be the other one.
export const OTHER_ACCOUNTS =
  'Older accounts open with "Legacy wallet sign-in (12-word)". Deposits made inside Ambire open with the recovery phrase of that Ambire wallet.';

export const Card = styled(Box)<{ component?: string; open?: boolean }>(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '1.6rem',
  width: '100%',
  padding: '1.6rem',
  border: '1px solid',
  borderColor: theme.palette.grey[900],
  backgroundColor: theme.palette.background.default,
}));

/** For funds that left v1 and are not in v2 yet: nothing on the page is louder. */
export const LoudCard = styled(Card)(({ theme }) => ({
  borderWidth: '3px',
  borderColor: theme.palette.warning.main,
  backgroundColor: theme.palette.background.paper,
  boxShadow: theme.shadows[5],
}));

export const Title = styled(Typography)({ fontSize: '1.6rem', fontWeight: 600 });

export const Rows = styled(Box)(({ theme }) => ({
  display: 'flex',
  flexDirection: 'column',
  gap: '1rem',
  width: '100%',
  padding: '1.6rem',
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: theme.palette.background.paper,
}));

export const Text = styled(Typography)(({ theme }) => ({
  fontSize: '1.4rem',
  lineHeight: 1.6,
  color: theme.palette.text.secondary,
}));
