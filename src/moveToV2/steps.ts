import type { PendingMove } from './pending';

export type StepId = 'sign-in' | 'review' | 'prove' | 'sent' | 'wallet' | 'shield' | 'approval' | 'done';
export type Step = {
  id: StepId;
  name: string;
  /** Whether the user has something to do, or only waits. */
  who: 'you' | 'wait';
  text: string;
};

export const MOVE_STEPS: readonly Step[] = [
  { id: 'sign-in', name: 'Sign in to v1', who: 'you', text: 'Open the account that holds your deposits.' },
  { id: 'review', name: 'Review', who: 'you', text: 'Pick deposits, check the amounts and confirm.' },
  { id: 'prove', name: 'Prove', who: 'wait', text: 'Keep this page open.' },
  { id: 'sent', name: 'Withdrawal sent', who: 'wait', text: 'You can close this page.' },
  { id: 'wallet', name: 'Funds in wallet', who: 'you', text: 'Not shielded yet. Shield now or later.' },
  { id: 'shield', name: 'Shield', who: 'you', text: 'Confirm if your wallet asks. Keep this page open.' },
  { id: 'approval', name: 'Waiting for approval', who: 'wait', text: 'v2 shows when it is approved.' },
  { id: 'done', name: 'Done', who: 'wait', text: 'Once approved, you can spend it privately on v2.' },
];

/** The withdrawal and the shield are one transaction, so nothing is ever in between. */
export const ONE_STEP_STEPS: readonly Step[] = MOVE_STEPS.flatMap((step) => {
  if (step.id === 'wallet' || step.id === 'shield') return [];
  if (step.id !== 'sent') return [step];
  return [{ ...step, name: 'Move sent', text: 'It lands on v2 in one transaction. Keep this page open to see it.' }];
});

type Now = {
  signedIn: boolean;
  /** The withdrawal is being made. */
  proving: boolean;
  pending: (Pick<PendingMove, 'landed' | 'expired' | 'shieldTx'> & { recipient?: PendingMove['recipient'] }) | null;
  /** The shield is being made. */
  shielding: boolean;
  shielded: boolean;
};

/** The step on screen. After a reload the saved record alone decides, so it needs no sign-in. */
export const currentStep = ({ signedIn, proving, pending, shielding, shielded }: Now): StepId => {
  // One with no address in between is shielded once it lands.
  if (pending?.landed && pending.recipient === null) return 'approval';
  if (pending?.landed) return shielding || pending.shieldTx ? 'shield' : 'wallet';
  if (pending && !pending.expired) return 'sent';
  if (shielded) return 'approval';
  if (proving) return 'prove';
  return signedIn ? 'review' : 'sign-in';
};
