import { formatUnits, parseUnits } from 'viem';
import type { MoveAsset } from './config';

type Units = Pick<MoveAsset, 'decimals'> & { symbol: string };

/** Rounded down, so it never says more than there is. */
export const amountText = (value: bigint, { symbol, decimals }: Units): string => {
  const [whole, fraction = ''] = formatUnits(value, decimals).split('.');
  const short = fraction.slice(0, 6).replace(/0+$/, '');
  if (whole === '0' && short === '' && value > 0n) return `<0.000001 ${symbol}`;
  return `${whole.replace(/\B(?=(\d{3})+$)/g, ',')}${short ? `.${short}` : ''} ${symbol}`;
};

/** What the user typed, or why it cannot be moved. `balance` is the whole deposit. */
export const readAmount = (
  typed: string,
  balance: bigint,
  { symbol, decimals }: Units,
): { amount: bigint; problem?: undefined } | { amount?: undefined; problem: string } => {
  const text = typed.trim();
  if (text === '') return { problem: 'Enter an amount.' };
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) return { problem: 'Enter a number, like 0.5.' };
  // `parseUnits` rounds what does not fit, and this has to be exactly what was typed.
  if ((text.split('.')[1] ?? '').replace(/0+$/, '').length > decimals)
    return { problem: `${symbol} has ${decimals} decimals at most.` };
  const amount = parseUnits(text as `${number}`, decimals);
  if (amount === 0n) return { problem: 'Enter an amount above zero.' };
  if (amount > balance) return { problem: `This deposit holds ${amountText(balance, { symbol, decimals })}.` };
  return { amount };
};

/** What stays in v1 could not be moved later: v2 takes no deposit that small. */
export const leavesTooLittle = (balance: bigint, amount: bigint, minimum: bigint): boolean =>
  balance > amount && balance - amount < minimum;

export const shortAddress = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;
