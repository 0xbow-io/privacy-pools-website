/** @jest-environment node */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { leavesTooLittle, readAmount } from '~/moveToV2/amount';
import { findPublished, type Landed } from '~/moveToV2/landing';
import type { PendingMove } from '~/moveToV2/pending';
import type { Address, PublicClient } from 'viem';

const ETH = { symbol: 'ETH', decimals: 18 } as const;
const USDC = { symbol: 'USDC', decimals: 6 } as const;
const ALICE: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const BOB: Address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

describe('the amount to move', () => {
  const balance = 1_500_000n;

  it('is exactly what was typed', () => {
    for (const [typed, amount] of [
      ['1.5', 1_500_000n],
      [' 1 ', 1_000_000n],
      ['0.000001', 1n],
      ['.5', 500_000n],
      ['1.', 1_000_000n],
      ['1.50000000', 1_500_000n],
    ] as const) {
      expect(readAmount(typed, balance, USDC)).toEqual({ amount });
    }
    expect(readAmount('0.000000000000000001', 1n, ETH)).toEqual({ amount: 1n });
  });

  it.each(['', ' ', '0', '0.0', '1.500001', '2', '0.0000001', '-1', '1e6', '1,5', '0x10', 'abc', '.', '1.2.3'])(
    'is refused when it is "%s"',
    (typed) => {
      const { amount, problem } = readAmount(typed, balance, USDC);
      expect(amount).toBeUndefined();
      expect(problem).toBeTruthy();
    },
  );

  it('warns only when what stays is too small to move later', () => {
    expect(leavesTooLittle(100n, 100n, 10n)).toBe(false);
    expect(leavesTooLittle(100n, 91n, 10n)).toBe(true);
    expect(leavesTooLittle(100n, 90n, 10n)).toBe(false);
  });
});

describe('another try with another amount', () => {
  const SPENT = 99n;
  /** The first try took 40 of 100 and left commitment 7. A second one for 60 would leave 8. */
  const landed: Landed = { transactionHash: '0x01', blockNumber: 5n, value: 40n, published: 7n };
  const move = (published: bigint, received: bigint, recipient: Address = ALICE): PendingMove => ({
    chainId: 1,
    symbol: 'USDC',
    received,
    recipient,
    published,
    fromBlock: 0n,
    startedAt: 1,
    landed: false,
  });
  const spend = { parentCommitment: { value: 100n }, nullifier: 1n, secret: 2n, spent: SPENT } as never;
  let settle: typeof import('~/moveToV2/settle');
  beforeEach(async () => {
    jest.resetModules();
    settle = await import('~/moveToV2/settle');
  });

  it('is found by the note it spends, without naming it', async () => {
    const asked: Record<string, unknown>[] = [];
    const client = {
      getBlockNumber: async () => 10n,
      getLogs: async (query: Record<string, unknown>) => {
        asked.push(query);
        const args = { _newCommitment: 7n, _spentNullifier: SPENT, _value: 40n };
        return [{ args, transactionHash: '0x01', blockNumber: 5n }];
      },
    } as unknown as PublicClient;
    const pool = { chainId: 1, v1Pool: ALICE };
    expect((await findPublished(client, pool, { published: 8n, spent: SPENT }, 0n)).landed).toEqual(landed);
    expect((await findPublished(client, pool, { published: 8n, spent: 98n }, 0n)).landed).toBeNull();
    expect((await findPublished(client, pool, { published: 8n }, 0n)).landed).toBeNull();
    for (const query of asked) expect(query).not.toHaveProperty('args');
  });

  it('goes on with the first one when that is what landed', () => {
    const [first, second] = [move(7n, 39n), move(8n, 59n, BOB)];
    settle.rememberTry(first, spend);
    settle.rememberTry(second, spend);
    const add = jest.fn();
    expect(settle.settleLanding(landed, second, add)).toEqual({ ...first, landed: true });
    // The rest of the deposit stays in the account.
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ value: 60n, txHash: '0x01' }));
  });

  it('takes it out of the account once', () => {
    const only = move(7n, 39n);
    settle.rememberTry(only, spend);
    const add = jest.fn();
    settle.settleLanding(landed, only, add);
    expect(settle.settleLanding(landed, only, add, spend)).toMatchObject({ landed: true });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('names no move when it was made elsewhere, and still updates the account', () => {
    const add = jest.fn();
    expect(settle.settleLanding(landed, move(8n, 59n), add, spend)).toBeNull();
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ value: 60n }));
  });

  it('names no move when two tries that differ look the same', () => {
    settle.rememberTry(move(7n, 39n, ALICE), spend);
    settle.rememberTry(move(7n, 39n, BOB), spend);
    expect(settle.settleLanding(landed, null, jest.fn(), spend)).toBeNull();
  });

  it('does not take the one on screen for an earlier one that went elsewhere', () => {
    const [first, second] = [ALICE, BOB].map(
      (address): PendingMove => ({ ...move(7n, 39n), recipient: null, destination: { kind: 'address', address } }),
    );
    settle.rememberTry(first, spend);
    settle.rememberTry(second, spend);
    expect(settle.settleLanding(landed, second, jest.fn(), spend)).toBeNull();
    // Its own transaction leaves no doubt.
    const sent: PendingMove = { ...second, moveTx: '0x01' };
    expect(settle.settleLanding(landed, sent, jest.fn(), spend)).toEqual({ ...sent, landed: true });
  });

  it('forgets a try that was not sent, and those of another deposit', () => {
    const [first, second] = [move(7n, 39n), move(8n, 59n)];
    settle.rememberTry(first, spend);
    settle.forgetTry(first);
    expect(settle.spendOf(7n)).toBeUndefined();
    settle.rememberTry(first, spend);
    settle.rememberTry(second, { ...(spend as object), spent: 98n } as never);
    expect(settle.spendOf(7n)).toBeUndefined();
    expect(settle.spendOf(8n)).toBeDefined();
  });
});
