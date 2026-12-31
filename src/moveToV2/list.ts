// Every v1 deposit of the open account: what can move, and why the rest cannot. Read from the account
// that is already loaded. It asks nobody anything.
import type { PoolInfo } from '~/config';
import { type PoolAccount, ReviewStatus } from '~/types';
import { v1MoveAsset, type MoveAsset } from './config';

export type StayReason = 'review' | 'declined' | 'no-pool' | 'unknown';

export type Ready = { id: string; deposit: PoolAccount; pool: PoolInfo; asset: MoveAsset };
export type Stays = { id: string; deposit: PoolAccount; pool: PoolInfo; reason: StayReason };
/** It could move, but v2 takes no deposit that small. */
export type TooSmall = Ready & { minimum: bigint };

/** The least v2 takes, in the asset itself, by `minimumKey`. */
export type Minimums = Record<string, bigint>;
export const minimumKey = ({ chainId, symbol }: MoveAsset): string => `${chainId}-${symbol}`;

export const STAY_TEXT: Record<StayReason, { title: string; text: string }> = {
  review: { title: 'Under review', text: 'You can migrate it here once it is approved.' },
  declined: { title: 'Declined', text: 'It cannot move while it is declined. Open its pool to see your options.' },
  'no-pool': { title: 'No pool on v2', text: 'v2 has no pool for this. You can still withdraw it in v1.' },
  unknown: { title: 'Status not available', text: 'Its approval could not be read. Refresh to try again.' },
};

const reasonOf = (deposit: PoolAccount, asset: MoveAsset | null): StayReason | null => {
  const { reviewStatus } = deposit;
  if (reviewStatus === ReviewStatus.DECLINED) return 'declined';
  if (!asset) return 'no-pool';
  if (reviewStatus === ReviewStatus.PENDING || reviewStatus === ReviewStatus.POI_REQUIRED) return 'review';
  // An old account's deposit is listed for its status only, v1 cannot withdraw it.
  if (reviewStatus !== ReviewStatus.APPROVED || deposit.isLegacy) return 'unknown';
  return null;
};

/** `accounts` is keyed by `chainId-scope`. */
export const listDeposits = (
  accounts: Record<string, PoolAccount[]>,
  chains: Record<number, { poolInfo: PoolInfo[] }>,
): { ready: Ready[]; stays: Stays[] } => {
  const ready: Ready[] = [];
  const stays: Stays[] = [];
  for (const [chainId, { poolInfo }] of Object.entries(chains)) {
    for (const pool of poolInfo) {
      const asset = v1MoveAsset(Number(chainId), pool.asset);
      const seen = new Set<string>();
      for (const deposit of accounts[`${chainId}-${pool.scope}`] ?? []) {
        const { reviewStatus, balance, label } = deposit;
        if (balance === 0n || reviewStatus === ReviewStatus.EXITED || reviewStatus === ReviewStatus.SPENT) continue;
        const id = `${chainId}-${pool.scope}-${label}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const reason = reasonOf(deposit, asset);
        if (reason) stays.push({ id, deposit, pool, reason });
        else ready.push({ id, deposit, pool, asset: asset! });
      }
    }
  }
  return { ready, stays };
};

/** Takes out what is too small. One whose minimum is not known stays in: the review checks it too. */
export const splitTooSmall = (all: Ready[], minimums: Minimums): { ready: Ready[]; small: TooSmall[] } => {
  const ready: Ready[] = [];
  const small: TooSmall[] = [];
  for (const one of all) {
    const minimum = minimums[minimumKey(one.asset)];
    if (minimum !== undefined && one.deposit.balance < minimum) small.push({ ...one, minimum });
    else ready.push(one);
  }
  return { ready, small };
};
