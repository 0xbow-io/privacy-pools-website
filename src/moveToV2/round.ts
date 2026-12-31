// What happens next in a round of moves. Pure: the page does it, one deposit after another.
import type { PendingMove } from './pending';
import type { Progress } from './saved';

export type NextAction = 'withdraw' | 'open' | 'shield' | 'later' | 'direct' | 'finish' | null;

type Now = {
  /** Something runs, or went wrong and the user has to look. */
  busy: boolean;
  problem: boolean;
  /** The user confirmed this one in a review. A move found after a reload waits for the user. */
  confirmed: boolean;
  /** Whether the user chose to shield each one as it arrives. */
  shieldEach: boolean;
  pending: (Pick<PendingMove, 'landed' | 'shieldTx'> & { recipient?: PendingMove['recipient'] }) | null;
  needsRegistration: boolean;
  shieldReady: boolean;
  done: boolean;
  /** Each is started once. A second try is the user's. */
  tried: { withdraw: boolean; open: boolean; shield: boolean };
};

export const nextAction = (now: Now): NextAction => {
  const { busy, problem, confirmed, shieldEach, pending, needsRegistration, shieldReady, done, tried } = now;
  if (busy) return null;
  if (done) return 'finish';
  // In one transaction: landed is shielded, whoever started it.
  if (pending?.landed && pending.recipient === null) return 'direct';
  if (!confirmed || problem) return null;
  if (!pending) return tried.withdraw ? null : 'withdraw';
  if (!pending.landed || pending.shieldTx) return null;
  if (!shieldEach) return 'later';
  if (needsRegistration) return null;
  if (shieldReady) return tried.shield ? null : 'shield';
  return tried.open ? null : 'open';
};

export type Outcome = 'done' | 'later' | 'skipped';

/** A round goes on where an unfinished one stopped, so its count does not start over. */
export const startProgress = (saved: Progress | null, picked: number): Progress | null => {
  const done = saved?.done ?? 0;
  return done + picked > 1 ? { done, total: done + picked } : null;
};

/** After one deposit. Null once nothing is left, or when there was only one. */
export const advance = (progress: Progress | null, outcome: Outcome): Progress | null => {
  if (!progress) return null;
  const done = progress.done + (outcome === 'skipped' ? 0 : 1);
  const total = progress.total - (outcome === 'skipped' ? 1 : 0);
  return done < total && total > 1 ? { done, total } : null;
};
