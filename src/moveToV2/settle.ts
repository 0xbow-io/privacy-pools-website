// What a withdrawal that landed means for the open v1 account and for the move on screen. In memory
// only: after a reload the account is read from the chain, which already knows.
import type { addWithdrawal } from '~/utils';
import { amountText } from './amount';
import { sameDestination } from './destination';
import { destinationOf, type PendingMove } from './pending';
import type { MoveAsset } from './config';
import type { Landed } from './landing';

type AddWithdrawal = (withdrawal: Parameters<typeof addWithdrawal>[1]) => unknown;

/** What the withdrawal of a deposit spends, whatever its amount, and the note of what stays. */
export type Spend = Pick<Parameters<typeof addWithdrawal>[1], 'parentCommitment' | 'secret' | 'nullifier'> & {
  /** The nullifier the pool publishes. */
  spent: bigint;
};

type Try = { move: PendingMove; spend: Spend };

/**
 * Every try to move the same note. Each amount publishes another commitment, but only one can land:
 * they all spend that note.
 */
let tries: Try[] = [];
/** The notes already taken out of the v1 account. */
const settled = new Set<bigint>();

export const rememberTry = (move: PendingMove, spend: Spend): void => {
  tries = [...tries.filter((other) => other.spend.spent === spend.spent), { move, spend }];
};

/** For a try that certainly was not sent. */
export const forgetTry = (move: PendingMove): void => {
  tries = tries.filter((other) => other.move !== move);
};

export const spendOf = (published: bigint): Spend | undefined =>
  tries.find(({ move }) => move.published === published)?.spend;

/** When what landed is not the move on screen, or cannot be told apart from an earlier one. */
export const overtakenText = (value: bigint, asset: Pick<MoveAsset, 'symbol' | 'decimals'>): string =>
  `An earlier withdrawal of ${amountText(value, asset)} from this deposit went through. Check where you sent it before you go on.`;

const sameTarget = (a: PendingMove, b: PendingMove): boolean =>
  a.recipient === b.recipient && sameDestination(destinationOf(a), destinationOf(b));

/** The try that landed. Null when it was not made here, or when two that differ would look the same. */
const moveBehind = (landed: Landed, current: PendingMove | null): PendingMove | null => {
  const same = tries.map(({ move }) => move).filter(({ published }) => published === landed.published);
  if (current?.published === landed.published) {
    // In two steps the address on screen is kept: what it holds shows whether the funds are there.
    const sure = current.recipient !== null || current.moveTx === landed.transactionHash;
    return sure || same.every((other) => sameTarget(other, current)) ? current : null;
  }
  const [first, ...others] = same;
  return first && others.every((other) => sameTarget(first, other)) ? first : null;
};

/**
 * Takes the withdrawal out of the v1 account, which keeps the rest of the deposit, and returns the
 * move it belongs to. Null when that is not known: the funds left, but not with a move we can name.
 */
export const settleLanding = (
  landed: Landed,
  current: PendingMove | null,
  add: AddWithdrawal,
  spend = spendOf(landed.published) ?? (current ? spendOf(current.published) : undefined),
): PendingMove | null => {
  const move = moveBehind(landed, current);
  // The page can hear of the same withdrawal twice: from the watcher, and from a relayer that says no.
  if (spend && !settled.has(spend.spent)) {
    settled.add(spend.spent);
    tries = [];
    add({
      parentCommitment: spend.parentCommitment,
      value: spend.parentCommitment.value - landed.value,
      nullifier: spend.nullifier,
      secret: spend.secret,
      blockNumber: landed.blockNumber,
      txHash: landed.transactionHash,
    });
  }
  return move && { ...move, landed: true, expired: undefined };
};
