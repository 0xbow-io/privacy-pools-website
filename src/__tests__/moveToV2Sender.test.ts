import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createRoot, type Root } from 'react-dom/client';
import type { PendingMove } from '~/moveToV2/pending';
import type { useMoveToV2 as UseMoveToV2 } from '~/moveToV2/useMoveToV2';

// The saved record around what a one-time address sends. What it signs is in moveToV2OneTime.test.ts.
const WALLET = '0x1111111111111111111111111111111111111111';
const ONE_TIME = '0x2222222222222222222222222222222222222222';
const HASH = `0x${'ab'.repeat(32)}` as const;
const src = `${process.cwd()}/src`;

type Keep = (hash: typeof HASH | null) => void;
const sendFromOneTime = jest.fn<(...args: [unknown, number, unknown, unknown, Keep]) => Promise<string>>();
const returnFromOneTime = jest.fn<(...args: unknown[]) => Promise<string>>();
const waitForOwnTx = jest.fn<(...args: unknown[]) => Promise<string>>();
const openOneTime = jest.fn(async () => ({}));

jest.unstable_mockModule('wagmi', () => ({
  useAccount: () => ({ address: WALLET, isConnected: true }),
  useConfig: () => ({}),
}));
jest.unstable_mockModule('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
jest.unstable_mockModule(`${src}/config/index.ts`, () => ({ chainData: {}, getBrevisAspLeavesConfig: () => null }));
const accounts = { '1-7': [{ chainId: 1, label: 5n }] };
jest.unstable_mockModule(`${src}/hooks/index.ts`, () => ({
  useAccountContext: () => ({ poolAccountsByChainScope: accounts, seed: 'seed', isScopeComplete: () => true }),
}));
jest.unstable_mockModule(`${src}/utils/index.ts`, () => ({
  aspClient: {},
  createWithdrawalSecrets: jest.fn(),
  generateWithdrawalProof: jest.fn(),
  getContext: jest.fn(),
  getMerkleProof: jest.fn(),
  getScope: jest.fn(),
  mergeAndSortAspLeaves: jest.fn(),
  prepareWithdrawalProofInput: jest.fn(),
  relayerClient: {},
  verifyWithdrawalProof: jest.fn(),
}));
jest.unstable_mockModule(`${src}/moveToV2/oneTime.ts`, () => ({
  findOneTimeAccount: () => ({ address: ONE_TIME }),
  sendFromOneTime,
  returnFromOneTime,
}));
jest.unstable_mockModule(`${src}/moveToV2/review.ts`, () => ({
  isOneStep: () => false,
  quoteFrom: jest.fn(),
  quoteParams: jest.fn(),
  readOneTimeReserve: async () => 1n,
  requireMinimum: jest.fn(),
}));
jest.unstable_mockModule(`${src}/moveToV2/route.ts`, () => ({
  readMoveRoute: async () => ({ minimum: 1n, vettingFeeBps: 0n }),
  requireMinimum: jest.fn(),
}));
jest.unstable_mockModule(`${src}/moveToV2/wallet.ts`, () => ({
  readWalletFees: jest.fn(),
  sendFromWallet: jest.fn(),
  sendOwnMove: jest.fn(),
  switchTo: jest.fn(),
  waitForOwnTx,
  NotSent: class extends Error {},
}));

const { readPendingMove, writePendingMove, PENDING_MOVE_KEY } = await import('~/moveToV2/pending');
const { MoveRefusal } = await import('~/moveToV2/refusal');
const { shieldedStore } = await import('~/moveToV2/saved');
const { useMoveToV2 } = await import('~/moveToV2/useMoveToV2');

const session = {
  clientFor: () => ({ getBalance: async () => 1000n, call: async () => ({}) }),
  unlock: async () => ({ missing: async () => [], prepare: async () => ({ tx: {}, spendCap: 0n }) }),
  openOneTime,
} as unknown as Parameters<typeof UseMoveToV2>[0]['session'];

const MOVE: PendingMove = {
  chainId: 1,
  symbol: 'ETH',
  received: 1000n,
  recipient: ONE_TIME,
  oneTime: true,
  published: 11n,
  fromBlock: 1n,
  startedAt: 1,
  landed: true,
};
const stored = () => JSON.parse(localStorage.getItem(PENDING_MOVE_KEY) ?? 'null') as { shieldTx?: string } | null;

let root: Root;
let move: ReturnType<typeof UseMoveToV2>;
const Probe = () => {
  move = useMoveToV2({ ready: null, review: null, relayerUrl: '', session });
  return null;
};
const giveBack = async () => {
  let returned: boolean | undefined;
  await act(async () => {
    returned = await move.giveBack();
  });
  return returned;
};

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  shieldedStore.write([]);
  writePendingMove(MOVE);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Probe)));
});
afterEach(() => act(async () => root.unmount()));

describe('the shield of a one-time address', () => {
  const shield = async () => {
    await act(() => move.continueToShield());
    await act(() => move.confirmShield());
  };

  it('is saved before it goes out', async () => {
    let duringBroadcast: string | undefined;
    sendFromOneTime.mockImplementation(async (_client, _chain, _account, _tx, keep) => {
      keep(HASH);
      duringBroadcast = stored()?.shieldTx;
      return HASH;
    });
    waitForOwnTx.mockResolvedValue('unknown');
    await shield();
    expect(duringBroadcast).toBe(HASH);
    expect(stored()?.shieldTx).toBe(HASH);
    expect(move.unconfirmed).toBe(true);
  });

  it('is taken out again when the network refuses it', async () => {
    sendFromOneTime.mockImplementation(async (_client, _chain, _account, _tx, keep) => {
      keep(HASH);
      keep(null);
      throw new MoveRefusal('refused');
    });
    await shield();
    expect(stored()).not.toBeNull();
    expect(stored()?.shieldTx).toBeUndefined();
    expect(move.problem?.text).toBe('refused');
    expect(waitForOwnTx).not.toHaveBeenCalled();
  });
});

describe('the way back from a one-time address', () => {
  it('goes to the wallet that signed, and clears the record once it arrived', async () => {
    returnFromOneTime.mockResolvedValue(HASH);
    let duringWait: unknown;
    waitForOwnTx.mockImplementation(async () => {
      duringWait = stored();
      return 'success';
    });
    expect(await giveBack()).toBe(true);
    expect(returnFromOneTime.mock.calls[0].slice(1)).toEqual([1, { address: ONE_TIME }, WALLET]);
    expect(waitForOwnTx.mock.calls[0].slice(1)).toEqual([HASH, WALLET]);
    expect(duringWait).not.toBeNull();
    expect(readPendingMove()).toBeNull();
    expect(shieldedStore.read()).toEqual([]);
  });

  it.each(['failed', 'unknown'])('keeps the record when the outcome is %s', async (outcome) => {
    returnFromOneTime.mockResolvedValue(HASH);
    waitForOwnTx.mockResolvedValue(outcome);
    expect(await giveBack()).toBe(false);
    expect(readPendingMove()).toBe(MOVE);
    expect(move.problem).not.toBeNull();
  });

  it('is refused once a shield was sent, also while the wallet was signing', async () => {
    openOneTime.mockImplementationOnce(async () => {
      writePendingMove({ ...MOVE, shieldTx: HASH });
      return {};
    });
    expect(await giveBack()).toBe(false);
    expect(move.problem?.text).toContain('A shield is on its way');
    openOneTime.mockClear();
    expect(await giveBack()).toBe(false);
    expect(openOneTime).not.toHaveBeenCalled();
    expect(returnFromOneTime).not.toHaveBeenCalled();
  });

  it('is only for one-time addresses', async () => {
    await act(async () => writePendingMove({ ...MOVE, oneTime: undefined, recipient: WALLET }));
    expect(await giveBack()).toBe(false);
    expect(returnFromOneTime).not.toHaveBeenCalled();
  });
});
