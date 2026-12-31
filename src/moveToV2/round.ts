// What happens next in a round of moves. Pure: the page does it, one deposit after another.
import type { PendingMove } from './pending';

export type NextAction = 'withdraw' | 'open' | 'shield' | 'later' | 'direct' | 'finish' | 'fail' | null;

type Now = {
  /** Something runs, or went wrong and the user has to look. */
  busy: boolean;
  problem: boolean;
  /** The user confirmed this one in a review. A move found after a reload waits for the user. */
  confirmed: boolean;
  /** It has a row in the list, which says that it failed and offers another try. The others go on. */
  listed: boolean;
  /** Whether the user chose to shield each one as it arrives. */
  shieldEach: boolean;
  pending: (Pick<PendingMove, 'landed' | 'shieldTx' | 'expired'> & { recipient?: PendingMove['recipient'] }) | null;
  needsRegistration: boolean;
  shieldReady: boolean;
  done: boolean;
  /** Each is started once. A second try is the user's. */
  tried: { withdraw: boolean; open: boolean; shield: boolean };
};

export const nextAction = (now: Now): NextAction => {
  const { busy, problem, confirmed, listed, shieldEach, pending, needsRegistration, shieldReady, done, tried } = now;
  if (busy) return null;
  if (done) return 'finish';
  // In one transaction: landed is shielded, whoever started it.
  if (pending?.landed && pending.recipient === null) return 'direct';
  // Nothing left v1. With funds at an address it is never this: that waits for the user.
  if (listed && (pending ? !pending.landed && pending.expired : problem)) return 'fail';
  if (!confirmed || problem) return null;
  if (!pending) return tried.withdraw ? null : 'withdraw';
  if (!pending.landed || pending.shieldTx) return null;
  if (!shieldEach) return 'later';
  if (needsRegistration) return null;
  if (shieldReady) return tried.shield ? null : 'shield';
  return tried.open ? null : 'open';
};

export type Outcome = 'done' | 'later' | 'returned' | 'failed';
