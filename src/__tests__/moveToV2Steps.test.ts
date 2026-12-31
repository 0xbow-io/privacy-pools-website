import { describe, expect, it } from '@jest/globals';
import { currentStep, MOVE_STEPS, ONE_STEP_STEPS } from '~/moveToV2/steps';

const idle = { signedIn: true, proving: false, pending: null, shielding: false, shielded: false };
const shieldTx = `0x${'ab'.repeat(32)}` as const;

describe('the step a move is on', () => {
  it.each([
    ['Sign in to v1', { signedIn: false }],
    ['Review', {}],
    ['Prove', { proving: true }],
    ['Withdrawal sent', { pending: { landed: false } }],
    // What is saved decides: a reload needs no sign-in.
    ['Withdrawal sent', { signedIn: false, pending: { landed: false } }],
    ['Review', { pending: { landed: false, expired: true } }],
    ['Funds in wallet', { pending: { landed: true } }],
    ['Funds in wallet', { signedIn: false, pending: { landed: true } }],
    ['Shield', { pending: { landed: true }, shielding: true }],
    ['Shield', { signedIn: false, pending: { landed: true, shieldTx } }],
    ['Waiting for approval', { shielded: true }],
  ])('%s: %j', (name, now) => {
    const id = currentStep({ ...idle, ...now });
    expect(MOVE_STEPS.find((step) => step.id === id)?.name).toBe(name);
  });

  it('is one of eight, each saying who acts', () => {
    expect(MOVE_STEPS.map(({ name }) => name)).toEqual([
      'Sign in to v1',
      'Review',
      'Prove',
      'Withdrawal sent',
      'Funds in wallet',
      'Shield',
      'Waiting for approval',
      'Done',
    ]);
    expect(MOVE_STEPS.filter(({ who }) => who === 'you').map(({ id }) => id)).toEqual([
      'sign-in',
      'review',
      'wallet',
      'shield',
    ]);
  });

  it('has nothing in between in one step', () => {
    expect(ONE_STEP_STEPS.map(({ name }) => name)).toEqual([
      'Sign in to v1',
      'Review',
      'Prove',
      'Move sent',
      'Waiting for approval',
      'Done',
    ]);
    const recipient = null;
    expect(currentStep({ ...idle, pending: { landed: false, recipient } })).toBe('sent');
    expect(currentStep({ ...idle, pending: { landed: true, recipient } })).toBe('approval');
  });
});
