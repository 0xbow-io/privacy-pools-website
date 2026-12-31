import { afterEach, describe, expect, it, jest } from '@jest/globals';

const load = async (env: Record<string, string>) => {
  delete process.env.NEXT_PUBLIC_V2_MOVE;
  delete process.env.NEXT_PUBLIC_V2_URL;
  Object.assign(process.env, env);
  jest.resetModules();
  return import('~/utils/v2Move');
};

describe('move to v2', () => {
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_V2_MOVE;
    delete process.env.NEXT_PUBLIC_V2_URL;
  });

  it('shows on the pools v2 takes, and nowhere when off', async () => {
    const on = await load({ NEXT_PUBLIC_V2_MOVE: 'true' });
    for (const asset of ['ETH', 'USDC', 'USDT']) expect(on.isMovablePool(1, asset)).toBe(true);
    expect(on.isMovablePool(1, 'DAI')).toBe(false);
    for (const id of [10, 42161]) for (const asset of ['ETH', 'USDC']) expect(on.isMovablePool(id, asset)).toBe(true);
    for (const asset of ['BNB', 'BSCUSD']) expect(on.isMovablePool(56, asset)).toBe(true);
    expect(on.isMovablePool(56, 'USDT')).toBe(false);
    expect(on.isMovablePool(8453, 'ETH')).toBe(false);
    expect((await load({})).isMovablePool(1, 'ETH')).toBe(false);
  });

  it('brings the user back after signing in, once, and only when asked', async () => {
    const { returnToMoveAfterSignIn, takeReturnToMove } = await load({ NEXT_PUBLIC_V2_MOVE: 'true' });
    expect(takeReturnToMove()).toBe(false);
    returnToMoveAfterSignIn();
    expect([takeReturnToMove(), takeReturnToMove()]).toEqual([true, false]);
    // One that was given up on does not count for a sign-in much later.
    sessionStorage.setItem('pp_move_to_v2_return', String(Date.now() - 11 * 60_000));
    expect(takeReturnToMove()).toBe(false);
  });

  it('opens the page with nothing about the deposit in the link', async () => {
    const { V2_MOVE_URL } = await load({ NEXT_PUBLIC_V2_MOVE: 'true', NEXT_PUBLIC_V2_URL: 'https://v2.example/' });
    expect(V2_MOVE_URL).toBe('https://v2.example/move-from-v1');
  });
});
