'use client';

// The frame of the flow: its four steps, its rows, and the bar at its bottom.
import type { ReactNode } from 'react';
import { CheckmarkFilled } from '@carbon/icons-react';
import { Box, Stack, styled, Typography } from '@mui/material';
import { Text } from './MoveParts';
import { amountText } from './amount';
import type { MoveAsset } from './config';

const FLOW_STEPS = ['Choose', 'Where it goes', 'Review', 'Migrate'];

/** `at` past the last one: all of them are done. */
export const FlowHeader = ({ at, inModal }: { at: number; inModal: boolean }) => (
  <Stack gap='1.2rem' width='100%' paddingRight={inModal ? '3.2rem' : 0}>
    <Typography component={inModal ? 'h2' : 'h1'} fontSize='2.4rem' fontWeight={600} lineHeight={1.2}>
      Migrate to v2
    </Typography>
    <Stack
      component='ol'
      direction='row'
      flexWrap='wrap'
      gap='0.4rem 2rem'
      margin={0}
      padding={0}
      data-testid='move-flow-steps'
      data-at={at}
    >
      {FLOW_STEPS.map((name, index) => (
        <Stack
          component='li'
          key={name}
          direction='row'
          alignItems='center'
          gap='0.6rem'
          aria-current={index === at ? 'step' : undefined}
        >
          {index < at ? (
            <Box display='flex' color='success.main'>
              <CheckmarkFilled size={16} />
            </Box>
          ) : (
            <StepNumber data-on={index === at}>{index + 1}</StepNumber>
          )}
          <Typography
            fontSize='1.4rem'
            fontWeight={index === at ? 600 : 400}
            color={index === at ? 'text.primary' : 'text.secondary'}
          >
            {name}
          </Typography>
        </Stack>
      ))}
    </Stack>
  </Stack>
);

/** One sum for each token. */
export const totalsText = (list: { asset: Pick<MoveAsset, 'symbol' | 'decimals'>; amount: bigint }[]): string => {
  const sums = new Map<string, { decimals: number; amount: bigint }>();
  for (const { asset, amount } of list) {
    // USDT has 18 decimals on BNB Chain and 6 elsewhere.
    const sum = sums.get(asset.symbol) ?? { decimals: 18, amount: 0n };
    sums.set(asset.symbol, { ...sum, amount: sum.amount + amount * 10n ** BigInt(18 - asset.decimals) });
  }
  return [...sums]
    .filter(([, { amount }]) => amount > 0n)
    .map(([symbol, { decimals, amount }]) => amountText(amount, { symbol, decimals }))
    .join(' · ');
};

export const Choice = ({ name, text }: { name: string; text: string }) => (
  <Box padding='0.4rem 0'>
    <Typography fontSize='1.4rem' fontWeight={500}>
      {name}
    </Typography>
    <Small>{text}</Small>
  </Box>
);

export const Small = styled(Text)({ fontSize: '1.3rem' });

const StepNumber = styled('span')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '1.6rem',
  height: '1.6rem',
  borderRadius: '50%',
  fontSize: '1.1rem',
  fontWeight: 600,
  border: `1px solid ${theme.palette.text.disabled}`,
  color: theme.palette.text.disabled,
  '&[data-on="true"]': {
    backgroundColor: theme.palette.text.primary,
    borderColor: theme.palette.text.primary,
    color: theme.palette.background.paper,
  },
}));

/** Stays in reach however long the list is. As wide as the modal, whose sides are `FLOW_PADDING`. */
export const FLOW_PADDING = '2.4rem';
const FooterBar = styled(Stack)(({ theme }) => ({
  position: 'sticky',
  bottom: 0,
  zIndex: 1,
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: '1.2rem',
  width: `calc(100% + 2 * ${FLOW_PADDING})`,
  margin: `0 -${FLOW_PADDING}`,
  padding: `1.6rem ${FLOW_PADDING}`,
  borderTop: `1px solid ${theme.palette.grey[900]}`,
  backgroundColor: theme.palette.background.paper,
  '& > button, & > a': { minWidth: '12rem', height: '4.4rem' },
  '& > button.MuiButton-contained, & > a.MuiButton-contained': { minWidth: '16rem' },
  // Side by side, or each as wide as the window.
  '@media (max-width: 600px)': { '& > button, & > a': { flexGrow: 1 } },
}));

export const Footer = ({ children }: { children: ReactNode }) => <FooterBar data-footer>{children}</FooterBar>;

/** The footer closes the modal off by itself. Anything else that is last must not touch the edge. */
export const NOT_CLOSED_OFF = '&:not(:has([data-footer])), &:has([data-below-footer])';

export const HeadRow = styled(Stack)(({ theme }) => ({
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '0.4rem 0 0.8rem',
  borderBottom: `1px solid ${theme.palette.grey[900]}`,
}));

export const GroupTitle = styled(Typography)(({ theme }) => ({
  fontSize: '1.3rem',
  fontWeight: 600,
  color: theme.palette.text.secondary,
  padding: '1.6rem 0 0.4rem',
}));

export const PickRow = styled(Box)(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr) minmax(0, 26rem)',
  alignItems: 'center',
  gap: '0.4rem 1.2rem',
  padding: '1rem 0 0.6rem',
  borderBottom: `1px solid ${theme.palette.divider}`,
  '& .wide': { gridColumn: '1 / -1' },
  '& .MuiFormHelperText-root': { fontSize: '1.2rem', marginLeft: 0 },
  '& .MuiInputBase-input': { fontSize: '1.5rem' },
  '@media (max-width: 600px)': {
    gridTemplateColumns: 'auto minmax(0, 1fr)',
    '& .amount': { gridColumn: '1 / -1' },
  },
}));

export const ReviewRow = styled(Box)(({ theme }) => ({
  display: 'grid',
  // The last one also says "About" when gas comes out of it.
  gridTemplateColumns: 'minmax(0, 1.2fr) repeat(2, minmax(0, 1fr)) minmax(0, 1.2fr)',
  alignItems: 'center',
  gap: '0.4rem 1.2rem',
  padding: '1rem 0',
  borderBottom: `1px solid ${theme.palette.divider}`,
  '&[data-head]': { borderBottomColor: theme.palette.grey[900], padding: '0 0 0.8rem' },
  '& > .figure': { textAlign: 'right' },
  // The table head gives each figure its name. On a phone the figure says it itself.
  '& .name': { display: 'none' },
  '& > .wide': { gridColumn: '1 / -1' },
  '@media (max-width: 600px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
    '&[data-head]': { display: 'none' },
    '& > .figure': { display: 'flex', justifyContent: 'space-between' },
    '& .name': { display: 'inline' },
  },
}));

export const RunRow = styled(Box)(({ theme }) => ({
  width: '100%',
  padding: '1.2rem 0',
  borderBottom: `1px solid ${theme.palette.divider}`,
}));
