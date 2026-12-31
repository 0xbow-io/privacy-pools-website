import { beforeEach, describe, expect, it } from '@jest/globals';
import { v1MoveAsset } from '~/moveToV2/config';
import { listDeposits } from '~/moveToV2/list';
import {
  decodePendingMove,
  encodePendingMove,
  readPendingMove,
  writePendingMove,
  type PendingMove,
} from '~/moveToV2/pending';
import { advance, nextAction, startProgress } from '~/moveToV2/round';
import {
  decodeLater,
  decodeProgress,
  decodeShielded,
  dropLater,
  dropLaterAt,
  encodeLater,
  encodeShielded,
  laterStore,
  shieldLater,
  shieldNow,
  type Shielded,
} from '~/moveToV2/saved';
import { ReviewStatus, type PoolAccount } from '~/types';

type Chains = Parameters<typeof listDeposits>[1];

const pool = (chainId: number, scope: bigint, asset: string) => ({ chainId, scope, asset });
const CHAINS = {
  1: { poolInfo: [pool(1, 7n, 'ETH'), pool(1, 8n, 'USDC'), pool(1, 9n, 'DAI')] },
  10: { poolInfo: [pool(10, 7n, 'ETH')] },
  56: { poolInfo: [pool(56, 7n, 'BNB'), pool(56, 8n, 'BSCUSD')] },
  42161: { poolInfo: [pool(42161, 7n, 'ETH')] },
} as unknown as Chains;
const deposit = (label: bigint, over: object = {}) =>
  ({ label, balance: 5n, reviewStatus: ReviewStatus.APPROVED, ...over }) as unknown as PoolAccount;

describe('the list of deposits', () => {
  it('has every deposit that can move, on all four chains', () => {
    const accounts = {
      '1-7': [deposit(1n), deposit(2n)],
      '10-7': [deposit(1n)],
      '56-7': [deposit(3n)],
      '56-8': [deposit(4n)],
      '42161-7': [deposit(5n)],
    };
    const { ready, stays } = listDeposits(accounts, CHAINS);
    expect(ready.map(({ id }) => id)).toEqual(['1-7-1', '1-7-2', '10-7-1', '56-7-3', '56-8-4', '42161-7-5']);
    expect(ready[4].asset).toBe(v1MoveAsset(56, 'BSCUSD'));
    expect(stays).toEqual([]);
  });

  it('says why the others stay', () => {
    const accounts = {
      '1-7': [
        deposit(1n, { reviewStatus: ReviewStatus.PENDING }),
        deposit(2n, { reviewStatus: ReviewStatus.DECLINED, isLegacy: true }),
        deposit(3n, { reviewStatus: ReviewStatus.UNAVAILABLE }),
        deposit(4n, { reviewStatus: ReviewStatus.POI_REQUIRED }),
        deposit(5n, { isLegacy: true }),
      ],
      '1-9': [deposit(6n), deposit(7n, { reviewStatus: ReviewStatus.PENDING })],
    };
    const { ready, stays } = listDeposits(accounts, CHAINS);
    expect(ready).toEqual([]);
    expect(stays.map(({ id, reason }) => [id, reason])).toEqual([
      ['1-7-1', 'review'],
      ['1-7-2', 'declined'],
      ['1-7-3', 'unknown'],
      ['1-7-4', 'review'],
      ['1-7-5', 'unknown'],
      ['1-9-6', 'no-pool'],
      ['1-9-7', 'no-pool'],
    ]);
  });

  it('leaves out what is empty', () => {
    const accounts = {
      '1-7': [
        deposit(1n, { balance: 0n }),
        deposit(2n, { reviewStatus: ReviewStatus.EXITED }),
        deposit(3n, { reviewStatus: ReviewStatus.SPENT }),
      ],
    };
    expect(listDeposits(accounts, CHAINS)).toEqual({ ready: [], stays: [] });
  });
});

describe('a round of several deposits', () => {
  const start = {
    busy: false,
    problem: false,
    confirmed: true,
    shieldEach: true,
    pending: null,
    needsRegistration: false,
    shieldReady: false,
    done: false,
    tried: { withdraw: false, open: false, shield: false },
  };
  const landed = { landed: true };

  it('goes from the withdrawal to the shield by itself', () => {
    expect(nextAction(start)).toBe('withdraw');
    const tried = { withdraw: true, open: false, shield: false };
    expect(nextAction({ ...start, tried, pending: { landed: false } })).toBeNull();
    expect(nextAction({ ...start, tried, pending: landed })).toBe('open');
    const opened = { ...tried, open: true };
    expect(nextAction({ ...start, tried: opened, pending: landed, shieldReady: true })).toBe('shield');
    expect(nextAction({ ...start, tried: { ...opened, shield: true }, done: true })).toBe('finish');
  });

  it('is done once a one-step move lands, also after a reload', () => {
    const direct = { landed: true, recipient: null };
    for (const confirmed of [true, false]) {
      for (const shieldEach of [true, false]) {
        expect(nextAction({ ...start, confirmed, shieldEach, pending: direct })).toBe('direct');
      }
    }
    expect(nextAction({ ...start, pending: { ...direct, landed: false } })).toBeNull();
  });

  it('never shields when the user chose to stop after the withdrawal', () => {
    for (const shieldReady of [false, true]) {
      expect(nextAction({ ...start, shieldEach: false, pending: landed, shieldReady })).toBe('later');
    }
  });

  it('waits for the user after a reload, a problem, or a second try', () => {
    expect(nextAction({ ...start, confirmed: false, pending: landed })).toBeNull();
    expect(nextAction({ ...start, problem: true })).toBeNull();
    expect(nextAction({ ...start, problem: true, pending: landed })).toBeNull();
    expect(nextAction({ ...start, busy: true })).toBeNull();
    expect(nextAction({ ...start, pending: landed, needsRegistration: true })).toBeNull();
    const all = { withdraw: true, open: true, shield: true };
    expect(nextAction({ ...start, tried: all })).toBeNull();
    expect(nextAction({ ...start, tried: all, pending: landed })).toBeNull();
    expect(nextAction({ ...start, tried: all, pending: landed, shieldReady: true })).toBeNull();
    const shieldTx = `0x${'ab'.repeat(32)}` as const;
    expect(nextAction({ ...start, pending: { landed: true, shieldTx }, shieldReady: true })).toBeNull();
  });

  it('counts, and goes on after a reload', () => {
    expect(startProgress(null, 1)).toBeNull();
    const first = startProgress(null, 3);
    expect(first).toEqual({ done: 0, total: 3 });
    const second = advance(first, 'done');
    expect(second).toEqual({ done: 1, total: 3 });
    expect(startProgress(second, 2)).toEqual({ done: 1, total: 3 });
    expect(advance(second, 'skipped')).toEqual({ done: 1, total: 2 });
    expect(advance(advance(second, 'later'), 'done')).toBeNull();
    expect(advance(null, 'done')).toBeNull();
    expect(decodeProgress('{"done":1,"total":3}')).toEqual({ done: 1, total: 3 });
    for (const raw of [null, '', '{}', '{"done":3,"total":3}', '{"done":-1,"total":3}', '[1]']) {
      expect(decodeProgress(raw)).toBeNull();
    }
  });
});

describe('what is saved', () => {
  const move: PendingMove = {
    chainId: 10,
    symbol: 'ETH',
    received: 100n,
    recipient: '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a',
    published: 11n,
    fromBlock: 5n,
    startedAt: 1,
    landed: true,
  };

  beforeEach(() => {
    writePendingMove(null);
    laterStore.write([]);
  });

  it('still reads the record of a move that started before this page', () => {
    const old =
      '{"symbol":"ETH","received":"100","recipient":"0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a","published":"11","fromBlock":"5","startedAt":1,"landed":true}';
    expect(decodePendingMove(old)).toEqual({ ...move, chainId: 1, shieldTx: undefined });
  });

  it('keeps that the address was made here, and what was shielded, and no more', () => {
    const shieldTx = `0x${'ab'.repeat(32)}` as const;
    const saved = encodePendingMove({ ...move, oneTime: true, shieldTx, shieldAmount: 60n });
    expect(decodePendingMove(saved)).toEqual({ ...move, oneTime: true, shieldTx, shieldAmount: 60n });
    expect(Object.keys(JSON.parse(saved)).sort()).toEqual(
      [
        'chainId',
        'symbol',
        'received',
        'recipient',
        'oneTime',
        'published',
        'fromBlock',
        'startedAt',
        'landed',
        'shieldTx',
        'shieldAmount',
      ].sort(),
    );
  });

  it('refuses a start that would never run out', () => {
    const saved = encodePendingMove(move).replace('"startedAt":1', '"startedAt":1e999');
    expect(saved).toContain('1e999');
    expect(decodePendingMove(saved)).toBeNull();
  });

  it('puts a withdrawal aside and takes it up again', () => {
    writePendingMove(move);
    shieldLater();
    expect(readPendingMove()).toBeNull();
    expect(laterStore.read()).toEqual([move]);
    expect(decodeLater(localStorage.getItem('pp_move_to_v2_later'))).toEqual([{ ...move, shieldTx: undefined }]);

    // Not while another one is under way: that one must not be lost.
    const other = { ...move, published: 12n };
    writePendingMove(other);
    shieldNow(move);
    expect(readPendingMove()).toBe(other);
    expect(laterStore.read()).toEqual([move]);

    writePendingMove(null);
    shieldNow(move);
    expect(readPendingMove()).toBe(move);
    expect(laterStore.read()).toEqual([]);
    expect(localStorage.getItem('pp_move_to_v2_later')).toBeNull();
  });

  it('forgets every part at an address once it was sent back, and no other', () => {
    const part = { ...move, published: 12n };
    const elsewhere = { ...move, published: 13n, recipient: `0x${'11'.repeat(20)}` as const };
    const otherChain = { ...move, published: 14n, chainId: 42161 };
    laterStore.write([part, elsewhere, otherChain]);
    dropLaterAt(move);
    expect(laterStore.read()).toEqual([elsewhere, otherChain]);
  });

  it('puts nothing aside that did not arrive, or whose shield was sent', () => {
    for (const over of [{ landed: false }, { shieldTx: `0x${'ab'.repeat(32)}` as const }]) {
      writePendingMove({ ...move, ...over });
      shieldLater();
      expect(readPendingMove()).not.toBeNull();
      expect(laterStore.read()).toEqual([]);
    }
  });

  it('keeps several, drops one, and ignores what it cannot read', () => {
    const other = { ...move, published: 12n };
    laterStore.write([move, other]);
    dropLater(move);
    expect(laterStore.read()).toEqual([other]);
    expect(encodeLater([])).toBeNull();
    const raw = `[${encodePendingMove(move)},{"symbol":"DOGE"},null,${encodePendingMove({ ...other, landed: false })}]`;
    expect(decodeLater(raw).map(({ published }) => published)).toEqual([11n]);
    for (const bad of [null, '', '{}', 'x']) expect(decodeLater(bad)).toEqual([]);
  });

  it('writes nothing down about a one-step move that a relayer sent', () => {
    const unsaved: Shielded = { chainId: 1, symbol: 'ETH', amount: 5n, unsaved: true };
    expect(encodeShielded([unsaved])).toBeNull();
    expect(decodeShielded(encodeShielded([unsaved, { ...unsaved, amount: 6n, unsaved: undefined }]))).toEqual([
      { chainId: 1, symbol: 'ETH', amount: 6n },
    ]);
  });

  it('never puts a one-step move aside: there is nothing at an address', () => {
    const direct = { ...move, recipient: null, sender: move.recipient! };
    writePendingMove(direct);
    laterStore.write([]);
    shieldLater();
    expect(laterStore.read()).toEqual([]);
    expect(readPendingMove()).toBe(direct);
    expect(decodeLater(`[${encodePendingMove(direct)}]`)).toEqual([]);
    writePendingMove(null);
  });

  it('keeps what waits for approval', () => {
    const all: Shielded[] = [
      { chainId: 1, symbol: 'ETH', amount: 5n },
      { chainId: 56, symbol: 'USDT', amount: 6n, destination: { kind: 'v1-key', address: move.recipient! } },
    ];
    // The kind of account, and not which one.
    const raw = encodeShielded(all)!;
    expect(raw).not.toContain(move.recipient!);
    const kept = [all[0], { ...all[1], destination: { kind: 'v1-key' as const } }];
    expect(decodeShielded(raw)).toEqual(kept);
    const older = JSON.stringify(all.map((one) => ({ ...one, amount: one.amount.toString() })));
    expect(older).toContain(move.recipient!);
    expect(encodeShielded(decodeShielded(older))).toBe(raw);
    expect(decodeShielded('[{"chainId":1,"symbol":"ETH","amount":"5","destination":{"kind":"x"}}]')).toEqual([]);
  });
});
