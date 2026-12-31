/** @jest-environment node */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  parseAbi,
  type Address,
  type Hex,
} from 'viem';
import { hasOneStep, MOVE_ASSETS, moveAssetsOn, V1_MIGRATOR } from '~/moveToV2/config';
import { ROUTER_ABI } from '~/moveToV2/deposit';
import {
  checkOneStepFee,
  migrateTx,
  isWorseQuote,
  MIGRATION_DATA,
  OneStepUnavailable,
  oneStepWithdrawal,
  ownQuote,
  quoteOneStep,
  readOneStepQuote,
  relayOneStep,
  toCalldataProof,
} from '~/moveToV2/oneStep';
import { decodePendingMove, encodePendingMove, isOver, PENDING_LIMIT_MS, type PendingMove } from '~/moveToV2/pending';
import { MoveRefusal } from '~/moveToV2/refusal';
import { failedMoveBlock } from '~/moveToV2/wallet';
import { isClearRefusal } from '~/moveToV2/withdrawal';

const RELAYER = getAddress(`0x${'11'.repeat(20)}`);
const WALLET = getAddress(`0x${'22'.repeat(20)}`);
const { router } = MOVE_ASSETS.ETH.vault;
const AMOUNT = 10n ** 18n;
const quoted = (change: object = {}) => ({
  migrator: V1_MIGRATOR,
  feeRecipient: RELAYER,
  feeAmount: '1000',
  ...change,
});
const snark = {
  proof: { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] }, // prettier-ignore
  publicSignals: ['1', '2', '3', '4', '5', '6', '7', '8'],
};

describe('the relayer quote', () => {
  it('gives the fee and what is left', () => {
    expect(readOneStepQuote(quoted(), AMOUNT, V1_MIGRATOR)).toEqual({
      fee: 1000n,
      received: AMOUNT - 1000n,
      feeRecipient: RELAYER,
    });
  });

  it('is refused for another contract', () => {
    expect(() => readOneStepQuote(quoted({ migrator: WALLET }), AMOUNT, V1_MIGRATOR)).toThrow(OneStepUnavailable);
  });

  it('is capped at 10%', () => {
    const at = (fee: bigint) => () => readOneStepQuote(quoted({ feeAmount: String(fee) }), AMOUNT, V1_MIGRATOR);
    expect(at(AMOUNT / 10n)).not.toThrow();
    expect(at(AMOUNT / 10n + 1n)).toThrow(/above 10%/);
  });

  it.each([
    null,
    {},
    quoted({ feeAmount: 1000 }),
    quoted({ feeAmount: '-1' }),
    quoted({ feeRecipient: '0x1' }),
    quoted({ feeRecipient: `0x${'0'.repeat(40)}` }),
    quoted({ feeRecipient: V1_MIGRATOR }),
  ])('is refused when it cannot be used: %j', (body) => {
    expect(() => readOneStepQuote(body, AMOUNT, V1_MIGRATOR)).toThrow(MoveRefusal);
  });
});

describe('the deposit left over', () => {
  const quote = readOneStepQuote(quoted({ feeAmount: String(AMOUNT / 100n) }), AMOUNT, V1_MIGRATOR);

  it('must be the fee on screen', () => {
    const check = (left: bigint) => () => checkOneStepFee(AMOUNT, AMOUNT - left, quote);
    expect(check(quote.fee)).not.toThrow();
    expect(check(quote.fee - 1n)).toThrow(MoveRefusal);
    expect(check(quote.fee + AMOUNT / 10_000n + 10n)).not.toThrow();
    expect(check(quote.fee + AMOUNT / 10_000n + 11n)).toThrow(MoveRefusal);
  });

  it('never is above the cap, not even by what the price may move', () => {
    const most = readOneStepQuote(quoted({ feeAmount: String(AMOUNT / 10n) }), AMOUNT, V1_MIGRATOR);
    expect(() => checkOneStepFee(AMOUNT, AMOUNT - most.fee, most)).not.toThrow();
    expect(() => checkOneStepFee(AMOUNT, AMOUNT - most.fee - 1n, most)).toThrow(MoveRefusal);
  });

  it('is nobody else’s when the wallet sends it', () => {
    const own = ownQuote(AMOUNT, WALLET);
    expect(own).toEqual({ fee: 0n, received: AMOUNT - AMOUNT / 100_000n, feeRecipient: WALLET });
    expect(() => checkOneStepFee(AMOUNT, own.received, own)).not.toThrow();
  });
});

describe('the transaction', () => {
  const pair = [1n, 2n] as const;
  const depositProof = { pA: pair, pB: [pair, pair] as const, pC: pair, pubSignals: [1n, 2n, 3n, 4n] as const };
  const noteData = { hint: `0x${'ab'.repeat(32)}` as Hex, data: '0x1234' as Hex };
  const deposits: [string, Hex][] = [
    [
      'ETH',
      encodeFunctionData({
        abi: ROUTER_ABI,
        functionName: 'depositExactSharesNative',
        args: [depositProof, noteData, '0x56'],
      }),
    ],
    [
      'a token',
      encodeFunctionData({
        abi: ROUTER_ABI,
        functionName: 'depositExactShares',
        args: [depositProof, noteData, '0x56', 9n],
      }),
    ],
  ];

  it.each(deposits)('binds the deposit, the router and the fee recipient into the v1 proof for %s', (_name, data) => {
    const withdrawal = oneStepWithdrawal({ to: router, data, value: 0n }, V1_MIGRATOR, RELAYER);
    expect(withdrawal.processooor).toBe(V1_MIGRATOR);
    expect(decodeAbiParameters(MIGRATION_DATA, withdrawal.data)[0]).toEqual({
      router,
      depositProof,
      noteData,
      aspCiphertext: '0x56',
      feeRecipient: RELAYER,
    });
  });

  it('is the call the contract takes, with no minimum fee', () => {
    const withdrawal = { processooor: V1_MIGRATOR, data: '0x12' as Hex };
    const tx = migrateTx(withdrawal, toCalldataProof(snark), 42n);
    expect(tx.to).toBe(V1_MIGRATOR);
    expect(tx.value).toBe(0n);
    const { args } = decodeFunctionData({
      abi: parseAbi([
        'function migrate((address processooor, bytes data) w, (uint256[2] pA, uint256[2][2] pB, uint256[2] pC, uint256[8] pubSignals) p, uint256 scope, uint256 minFee) returns (uint256)',
      ]),
      data: tx.data,
    });
    expect(args[0]).toEqual(withdrawal);
    expect(args[1].pB).toEqual([
      [4n, 3n],
      [6n, 5n],
    ]);
    expect(args.slice(2)).toEqual([42n, 0n]);
  });

  it('needs a v1 withdrawal proof', () => {
    expect(() => toCalldataProof({ ...snark, publicSignals: ['1'] })).toThrow();
  });
});

describe('a fee that moved since the review', () => {
  const of = (amount: bigint, fee: bigint) => ({ fee, received: amount - fee, feeRecipient: RELAYER });
  it.each([
    ['a little, on a small deposit', 30_000_000n, 774_000n, 800_000n, false],
    ['over 0.2%, on a small deposit', 30_000_000n, 774_000n, 840_000n, true],
    ['less than half as much again, on a large one', 10_000_000_000n, 774_000n, 1_100_000n, false],
    ['more than that, on a large one', 10_000_000_000n, 774_000n, 1_200_000n, true],
    ['down', 30_000_000n, 774_000n, 500_000n, false],
  ])('%s', (_name, amount, before, now, worse) => {
    expect(isWorseQuote(of(amount, now), of(amount, before))).toBe(worse);
  });
});

describe('the relayer route', () => {
  const answer = (status: number, body: unknown = {}) => {
    const fetchMock = jest.fn(async () => new Response(JSON.stringify(body), { status }));
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };
  const original = global.fetch;
  afterEach(() => {
    global.fetch = original;
  });
  const quote = () => quoteOneStep(RELAYER, AMOUNT, V1_MIGRATOR);

  it.each([400, 404, 501])('is unavailable on %i', async (status) => {
    answer(status);
    await expect(quote()).rejects.toBeInstanceOf(OneStepUnavailable);
  });

  it('is only down on anything else', async () => {
    answer(500);
    await expect(quote()).rejects.not.toBeInstanceOf(OneStepUnavailable);
  });

  it('is asked with the asset and the amount only', async () => {
    const fetchMock = answer(200, quoted());
    await quote();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/quote\/evm\/1\/v1-migration$/);
    expect(JSON.parse(init.body as string)).toEqual({ asset: RELAYER, amount: AMOUNT.toString() });
  });

  it('has a time limit, for the fee and for the move', async () => {
    const limit = jest.spyOn(AbortSignal, 'timeout');
    const fetchMock = answer(200, quoted());
    await quote();
    await relayOneStep({ processooor: V1_MIGRATOR, data: '0x' }, toCalldataProof(snark), 1n);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(calls).toHaveLength(2);
    expect(limit.mock.calls).toEqual([[30_000], [120_000]]);
    calls.forEach(([, init], index) => expect(init.signal).toBe(limit.mock.results[index].value));
    limit.mockRestore();
    // Running out of time is no clear no: the move is still looked for.
    expect(isClearRefusal(new DOMException('timed out', 'TimeoutError'))).toBe(false);
  });

  it('refused only when it said no', async () => {
    const relay = () =>
      relayOneStep({ processooor: V1_MIGRATOR, data: '0x' }, toCalldataProof(snark), 1n).catch((e: Error) => e);
    answer(400);
    expect(isClearRefusal(await relay())).toBe(true);
    answer(502);
    expect(isClearRefusal(await relay())).toBe(false);
    answer(202);
    expect(isClearRefusal(await relay())).toBe(false);
  });
});

describe('the saved record', () => {
  const own: PendingMove = {
    chainId: 1,
    symbol: 'ETH',
    received: 5n,
    recipient: null,
    published: 7n,
    fromBlock: 100n,
    startedAt: 1_000,
    landed: false,
    sender: WALLET as Address,
    moveTx: `0x${'a'.repeat(64)}`,
  };

  it('survives a reload when the user’s own wallet sent it', () => {
    expect(decodePendingMove(encodePendingMove(own))).toEqual({ ...own, shieldTx: undefined });
  });

  it('is not read back for a relayed move', () => {
    expect(decodePendingMove(encodePendingMove({ ...own, sender: undefined, moveTx: undefined }))).toBeNull();
  });

  it('fails a relayed move after the limit', () => {
    const relayed = { ...own, sender: undefined, moveTx: undefined };
    expect(isOver(relayed, 0n, null, 1_000 + PENDING_LIMIT_MS)).toBe(false);
    expect(isOver(relayed, 0n, null, 1_001 + PENDING_LIMIT_MS)).toBe(true);
  });

  it('never counts a transaction that worked as a failed move', async () => {
    const block = (status: string, to: Address) => {
      const client = { waitForTransactionReceipt: async () => ({ status, to, blockNumber: 9n }) };
      return failedMoveBlock(client as unknown as Parameters<typeof failedMoveBlock>[0], '0x1');
    };
    expect(await block('success', V1_MIGRATOR)).toBeNull();
    expect(await block('reverted', V1_MIGRATOR)).toBe(9n);
    expect(await block('success', WALLET)).toBe(9n);
  });

  it('fails an own move only once its transaction is in a block the history covers', () => {
    const muchLater = 1_000 + 100 * PENDING_LIMIT_MS;
    expect(isOver(own, 500n, null, muchLater)).toBe(false);
    expect(isOver(own, 500n, 499n, muchLater)).toBe(false);
    expect(isOver(own, 501n, 499n, 1_000)).toBe(true);
  });
});

describe('one step', () => {
  it('is offered on Ethereum only', () => {
    for (const id of [1, 10, 56, 42161]) {
      for (const asset of moveAssetsOn(id)) expect(hasOneStep(asset)).toBe(id === 1);
    }
    expect(hasOneStep(null)).toBe(false);
  });
});
