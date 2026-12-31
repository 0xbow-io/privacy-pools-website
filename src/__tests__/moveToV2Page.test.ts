import { act, createElement, useState, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ThemeProvider } from '@mui/material';
import { createRoot, type Root } from 'react-dom/client';
import { webcrypto } from 'node:crypto';
import { TextDecoder, TextEncoder } from 'node:util';
import { getMuiThemeConfig } from '~/config/themes/muiThemeConfig';
import { customTheme } from '~/config/themes/theme';
import type { Ready } from '~/moveToV2/list';
import type { PendingMove } from '~/moveToV2/pending';
import { usePendingMove } from '~/moveToV2/usePendingMove';
import { ModalType, ReviewStatus } from '~/types';

const WALLET = '0x1111111111111111111111111111111111111111';
const ONE_TIME = '0x2222222222222222222222222222222222222222';

let accounts: Record<string, object[]> = {};
let isLogged = true;
let deployed = true;
let registered = true;
let registering: Promise<void> = Promise.resolve();
let seed: string | null = null;
const accountService = {};
let relayerCan = true;
let givesBack = true;
let signedIn = true;
let minimums: Record<string, bigint> = {};
let amounts: Record<string, string[]> = {};
let busy: string | null = null;
let processed = true;
let loading = false;
/** Keeps a withdrawal in the moment before it says it is busy. */
let starting: Promise<void> | null = null;
let fails = false;
let modalOpen = ModalType.NONE;
const modalListeners = new Set<() => void>();
const setModalOpen = (next: ModalType) => {
  modalOpen = next;
  modalListeners.forEach((listener) => listener());
};
const src = `${process.cwd()}/src`;

jest.unstable_mockModule('wagmi', () => ({
  useAccount: () => ({ address: WALLET }),
  useConfig: () => ({}),
  useDisconnect: () => ({ disconnect: jest.fn() }),
  usePublicClient: () => undefined,
}));
jest.unstable_mockModule('next/navigation', () => ({ usePathname: () => '/' }));
jest.unstable_mockModule('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => createElement('a', { href }, children),
}));
jest.unstable_mockModule(`${src}/config/index.ts`, () => {
  const relayers = [{ name: 'r', url: 'https://relayer.example' }];
  const pool = (chainId: number, scope: bigint, asset: string) => ({ chainId, scope, asset });
  return {
    chainData: {
      1: { name: 'Ethereum', relayers, poolInfo: [pool(1, 7n, 'ETH'), pool(1, 9n, 'DAI')] },
      56: { name: 'BNB Chain', relayers, poolInfo: [pool(56, 7n, 'BNB')] },
    },
  };
});
jest.unstable_mockModule(`${src}/hooks/index.ts`, () => ({
  useAccountContext: () => ({
    poolAccountsByChainScope: accounts,
    accountService,
    isScopeComplete: () => true,
    seed,
    hasProcessedInitialDeposits: processed,
    incompleteScopes: [],
    isLoading: loading,
  }),
  useAuthContext: () => ({ isLogged, hasWallet: true }),
  useChainContext: () => ({ selectedRelayer: undefined }),
  useCustomConnect: () => ({ availableConnectors: [], customConnect: jest.fn() }),
  useGoTo: () => jest.fn(),
  useModal: () => ({
    modalOpen: useSyncExternalStore(
      (listener) => {
        modalListeners.add(listener);
        return () => modalListeners.delete(listener);
      },
      () => modalOpen,
    ),
    setModalOpen,
    closeModal: () => setModalOpen(ModalType.NONE),
  }),
}));
jest.unstable_mockModule(`${src}/utils/index.ts`, () => ({
  ROUTER: { account: { base: '/account' }, moveToV2: { base: '/move-to-v2' } },
  createWithdrawalSecrets: async () => ({}),
  getUniqueConnectors: () => [],
  zIndex: { MODAL: 1, HEADER: 1 },
}));
jest.unstable_mockModule(`${src}/moveToV2/useMinimums.ts`, () => ({ useMinimums: () => minimums }));
jest.unstable_mockModule(`${src}/moveToV2/useAmounts.ts`, () => ({ useAmounts: () => amounts }));
jest.unstable_mockModule(`${src}/moveToV2/useMoveSession.ts`, () => ({
  useMoveSession: () => ({
    clientFor: () => ({ getCode: async () => (deployed ? '0x60' : undefined) }),
    unlock: async () => ({ missing: async () => (registered ? [] : ['register']) }),
    openOneTime: async () => ({}),
  }),
}));
type Asked = { recipient: string; amount: bigint };
const reviewMove = jest.fn(async (_: Ready, { recipient, amount }: Asked) => ({
  recipient: recipient === 'one-time' ? ONE_TIME : recipient,
  oneTime: recipient === 'one-time',
  destination: { kind: 'wallet' },
  amount,
  feeBps: 0n,
  received: amount,
  minimum: 1n,
  spareGas: null,
  needsGas: false,
}));
const reviewOneStep = jest.fn(async (_: Ready, { by, amount }: { by: string; amount: bigint }) => ({
  wallet: WALLET,
  destination: { kind: 'wallet' },
  amount,
  quote: { fee: 0n, received: amount, feeRecipient: WALLET },
  minimum: 1n,
  ownGasWei: by === 'own' ? 1n : null,
}));
const isOneStep = (review: object) => 'quote' in review;
jest.unstable_mockModule(`${src}/moveToV2/review.ts`, () => ({
  reviewMove,
  reviewOneStep,
  isOneStep,
  receivedOf: ({ amount }: { amount: bigint }) => amount,
  isBelowMinimum: () => false,
}));
const { MoveRefusal } = await import('~/moveToV2/refusal');
class OneStepUnavailable extends MoveRefusal {}
jest.unstable_mockModule(`${src}/moveToV2/oneStep.ts`, () => ({
  OneStepUnavailable,
  quoteOneStep: async () => {
    if (!relayerCan) throw new OneStepUnavailable('The relayer cannot do this right now.');
  },
}));
jest.unstable_mockModule(`${src}/moveToV2/migrator.ts`, () => ({ loadMigratorDeployment: async () => ({}) }));
const deployMigrator = jest.fn(async () => {
  deployed = true;
});
jest.unstable_mockModule(`${src}/moveToV2/wallet.ts`, () => ({
  deployMigrator,
  priceDeployment: async () => ({ likely: 1n }),
  ethAtLeast: () => '0.001',
  failedMoveBlock: async () => null,
}));
const registerAccount = jest.fn(async () => {
  await registering;
  registered = true;
});
jest.unstable_mockModule(`${src}/moveToV2/register.ts`, () => ({ registerAccount }));

const { readPendingMove, writePendingMove } = await import('~/moveToV2/pending');
const { addShielded, laterStore, shieldedStore } = await import('~/moveToV2/saved');
const { lockList, noteMove, QUEUE_KEY, readQueue, writeQueue } = await import('~/moveToV2/queue');

/** What the real one does to the saved records, without a chain. */
const withdrawn: string[] = [];
const useFakeMove = ({ ready, review }: { ready: Ready | null; review: object | null }) => {
  const pending = usePendingMove();
  const [shield, setShield] = useState<object | null>(null);
  const [done, setDone] = useState<object | null>(null);
  const [left, setLeft] = useState(review);
  const [problem, setProblem] = useState<{ text: string; openV2: boolean } | null>(null);
  return {
    address: WALLET,
    signedIn,
    ready,
    pending,
    busy,
    problem,
    typedShield: '',
    review: left,
    needsRegistration: false,
    shield,
    done,
    unconfirmed: false,
    withdraw: async () => {
      withdrawn.push(ready!.id);
      if (starting) await starting;
      if (fails) {
        setProblem({ text: 'Nothing was sent.', openV2: false });
        return;
      }
      const { amount } = review as { amount: bigint };
      const move = { ...moveOf(ready!, false), received: amount };
      const sent = isOneStep(review!) ? { ...move, recipient: null } : move;
      writePendingMove(sent);
      await noteMove(sent, ready!.deposit.lastCommitment);
      setLeft(null);
    },
    finishDirect: () => {
      const { chainId, symbol, received } = readPendingMove()!;
      addShielded({ chainId, symbol, amount: received, unsaved: true });
      writePendingMove(null);
    },
    continueToShield: async () => setShield({ amount: 1n, keptForGas: 0n }),
    giveBack: async () => {
      if (!givesBack) return false;
      writePendingMove(null);
      return true;
    },
    confirmShield: async () => {
      const { chainId, symbol, received } = readPendingMove()!;
      addShielded({ chainId, symbol, amount: received });
      writePendingMove(null);
      setDone({});
    },
  };
};
const moveOf = ({ asset, deposit }: Ready, landed: boolean): PendingMove => ({
  chainId: asset.chainId,
  symbol: asset.symbol,
  received: deposit.balance,
  recipient: WALLET,
  published: BigInt(deposit.label),
  fromBlock: 1n,
  startedAt: 1,
  landed,
});
jest.unstable_mockModule(`${src}/moveToV2/useMoveToV2.ts`, () => ({ useMoveToV2: useFakeMove }));

process.env.NEXT_PUBLIC_V2_MOVE = 'true';
const { MovePage } = await import('~/moveToV2/MovePage');
const { MoveModal } = await import('~/moveToV2/MoveModal');
const { MoveButton } = await import('~/moveToV2/MoveButton');
const { MoveResume } = await import('~/moveToV2/MoveResume');
const { V1KeyAccount } = await import('~/moveToV2/MoveFields');
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.assign(globalThis, { TextEncoder, TextDecoder });

let root: Root;
let container: HTMLDivElement;
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = async (id: string) => {
  const target = find(id);
  if (!target) throw new Error(`Not on screen: ${id}`);
  await act(async () => (target.querySelector('input') ?? target).click());
};
const land = () => act(async () => writePendingMove({ ...readPendingMove()!, landed: true }));
const render = () => act(async () => root.render(createElement(MovePage)));

const ETH = 10n ** 18n;
const deposit = (chainId: number, label: bigint, over: object = {}) => ({
  chainId,
  label,
  balance: label * ETH,
  scope: 7n,
  name: Number(label),
  lastCommitment: { hash: 100n + label, label },
  reviewStatus: ReviewStatus.APPROVED,
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  isLogged = true;
  deployed = true;
  registered = true;
  relayerCan = true;
  givesBack = true;
  signedIn = true;
  minimums = {};
  amounts = {};
  busy = null;
  processed = true;
  loading = false;
  starting = null;
  fails = false;
  modalOpen = ModalType.NONE;
  accounts = {
    '1-7': [deposit(1, 1n), deposit(1, 2n), deposit(1, 3n, { reviewStatus: ReviewStatus.PENDING })],
    '1-9': [deposit(1, 4n)],
    '56-7': [deposit(56, 5n)],
  };
  withdrawn.length = 0;
  writePendingMove(null);
  laterStore.write([]);
  shieldedStore.write([]);
  seed = null;
  writeQueue(null);
  lockList();
  localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const type = (index: number, value: string) =>
  act(async () => {
    const input = document.querySelectorAll<HTMLInputElement>('[data-testid="move-amount-input"]')[index];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const states = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="move-queue-item"]')].map(({ dataset }) => dataset.state);
const at = () => find('move-flow-steps')?.dataset.at;
const isOff = (id: string) => (find(id) as HTMLButtonElement).disabled;
const inTwoSteps = async () => {
  await render();
  await press('move-next');
  await press('move-change');
  await press('move-way-two-steps');
  await press('move-to-typed');
  await press('move-use-wallet');
};
const start = async () => {
  await press('move-next');
  await press('move-continue');
  await press('move-confirm');
};

describe('choosing', () => {
  it('lists what can move on every chain, all picked, and why the rest cannot', async () => {
    await render();
    expect(at()).toBe('0');
    expect(container.querySelectorAll('[data-testid="move-pick"]')).toHaveLength(3);
    expect(find('move-picked')?.textContent).toBe('3 of 3 selected');
    expect(find('move-picked')?.nextElementSibling?.textContent).toBe('3 ETH · 5 BNB');
    expect(find('move-group-ETH')?.textContent).toContain('Ethereum · PA-1 · One transaction');
    expect(find('move-group-BNB')?.textContent).toContain('BNB Chain · PA-5 · Two steps');
    const reasons = [...find('move-staying')!.querySelectorAll('[data-reason]')].map((one) => one.textContent);
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toContain('3 ETH on Ethereum');
    expect(reasons[0]).toContain('Under review');
    expect(reasons[1]).toContain('4 DAI on Ethereum');
    expect(reasons[1]).toContain('v2 has no pool for this');
  });

  it('takes any set, and all or none with one press', async () => {
    await render();
    await press('move-pick');
    expect(find('move-picked')?.textContent).toBe('2 of 3 selected');
    await press('move-all');
    expect(find('move-picked')?.textContent).toBe('3 of 3 selected');
    await press('move-all');
    expect(find('move-picked')?.textContent).toBe('0 of 3 selected');
    expect(isOff('move-next')).toBe(true);
  });

  it('takes an amount for each, says what stays, and stops at one that cannot be', async () => {
    minimums = { '1-ETH': ETH / 10n };
    await render();
    await type(1, '1.5');
    expect(find('move-group-ETH')?.textContent).toContain('0.5 ETH stays in v1');
    expect(isOff('move-next')).toBe(false);
    for (const [value, text] of [
      ['3', 'More than this deposit holds.'],
      ['0.05', 'The minimum is 0.1 ETH.'],
      ['1.95', 'That leaves 0.05 ETH, too little to move later.'],
    ]) {
      await type(1, value);
      expect(find('move-group-ETH')?.textContent).toContain(text);
      expect(isOff('move-next')).toBe(true);
    }
    await type(1, '1.5');
    await press('move-next');
    await press('move-continue');
    expect(reviewOneStep.mock.calls.map(([, { amount }]) => amount)).toEqual([ETH, (3n * ETH) / 2n]);
    expect(reviewMove.mock.calls.map(([, { amount }]) => amount)).toEqual([5n * ETH]);
    expect(find('move-in-modal') ?? find('move-page')).not.toBeNull();
    expect(container.textContent).toContain('Stays in v10.5 ETH');
  });

  it('keeps the picks and the amounts on the way back', async () => {
    await render();
    await press('move-pick');
    await type(1, '1.5');
    await press('move-next');
    await press('move-back');
    expect(find('move-picked')?.textContent).toBe('2 of 3 selected');
    expect(document.querySelectorAll<HTMLInputElement>('[data-testid="move-amount-input"]')[1].value).toBe('1.5');
  });

  it('says when few deposits have the amount, and offers one that many have', async () => {
    const many = (value: bigint) => Array.from({ length: 5 }, () => value.toString());
    accounts = { '1-7': [deposit(1, 3n)] };
    amounts = { '1-ETH': [...many(ETH), ...many(2n * ETH), (3n * ETH).toString()] };
    await render();
    expect(find('move-rare')).not.toBeNull();
    expect(find('move-common')?.textContent).toBe('Use 2 ETH');
    await press('move-next');
    await press('move-continue');
    expect(find('move-review-rare')).not.toBeNull();
    await press('move-back');
    await press('move-back');
    await press('move-common');
    expect(find('move-rare')).toBeNull();
    expect((find('move-amount-input') as HTMLInputElement).value).toBe('2');
  });

  it('says nothing about an amount that is not known to be rare', async () => {
    accounts = { '1-7': [deposit(1, 1n)] };
    await render();
    expect(find('move-rare')).toBeNull();
    await press('move-next');
    await press('move-continue');
    expect(find('move-review-rare')).toBeNull();
  });

  it('shows a deposit below the minimum as too small', async () => {
    minimums = { '1-ETH': 2n * ETH };
    await render();
    const small = find('move-too-small')!;
    expect(small.textContent).toContain('1 ETH');
    expect(small.textContent).toContain('Too small. The minimum is 2 ETH.');
    expect(small.querySelector('input')?.disabled).toBe(true);
    // Not part of all, and still in its token's group.
    expect(find('move-picked')?.textContent).toBe('2 of 2 selected');
    expect(find('move-group-ETH')?.contains(small)).toBe(true);
  });

  it('gives no reasons while the statuses are read again', async () => {
    processed = false;
    await render();
    expect(find('move-progress')?.textContent).toBe('Checking your deposits');
    expect(find('move-staying')).toBeNull();
    processed = true;
    loading = true;
    accounts = { '1-7': [deposit(1, 3n, { reviewStatus: ReviewStatus.PENDING })] };
    await render();
    expect(find('move-staying')).toBeNull();
  });

  it('folds what cannot move while something can', async () => {
    await render();
    expect((find('move-staying') as HTMLDetailsElement).open).toBe(false);
    accounts = { '1-9': [deposit(1, 4n)] };
    await render();
    expect((find('move-staying') as HTMLDetailsElement).open).toBe(true);
  });
});

describe('where it goes', () => {
  it('has the way for each chain filled in, and today’s options behind a button', async () => {
    await render();
    await press('move-next');
    expect(at()).toBe('1');
    expect(find('move-how')?.textContent).toBe(
      'Ethereum (2)One transaction, sent by the relayerOther chains (1)Two steps, through a one-time address',
    );
    expect(find('move-way-two-steps')).toBeNull();
    await press('move-continue');
    expect(at()).toBe('2');
    expect(reviewOneStep.mock.calls.map(([{ id }]) => id)).toEqual(['1-7-1', '1-7-2']);
    expect(reviewMove.mock.calls.map(([{ id }, { recipient }]) => [id, recipient])).toEqual([['56-7-5', 'one-time']]);
  });

  it('offers the other ways when the relayer cannot do it', async () => {
    accounts = { '1-7': [deposit(1, 1n)] };
    relayerCan = false;
    await render();
    await press('move-next');
    expect(find('move-way-own')).toBeNull();
    await press('move-continue');
    expect(container.textContent).toContain('The relayer cannot do this right now.');
    expect(find('move-way-two-steps')).not.toBeNull();
    await press('move-way-own');
    await press('move-continue');
    expect(find('move-own-note')).not.toBeNull();
  });

  it('asks before it deploys the contract or sets up the account', async () => {
    accounts = { '1-7': [deposit(1, 1n)] };
    deployed = false;
    registered = false;
    await render();
    await press('move-next');
    await press('move-continue');
    expect(deployMigrator).not.toHaveBeenCalled();
    await press('move-deploy');
    expect(deployMigrator).toHaveBeenCalledTimes(1);
    expect(registerAccount).not.toHaveBeenCalled();
    await press('move-register');
    expect(registerAccount).toHaveBeenCalledTimes(1);
    expect(find('move-review-item')).not.toBeNull();
    expect(withdrawn).toEqual([]);
  });

  it('says when the rest of a deposit would share its one-time address', async () => {
    accounts = { '56-7': [deposit(56, 5n)] };
    await render();
    await press('move-next');
    expect(find('move-warning')).toBeNull();
    await press('move-back');
    await type(0, '2');
    await press('move-next');
    expect(find('move-warning')?.textContent).toContain('the same one-time address');
  });
});

describe('the queue', () => {
  it('reviews all of them once, then moves one after another', async () => {
    await inTwoSteps();
    await press('move-continue');
    expect(container.querySelectorAll('[data-testid="move-review-item"]')).toHaveLength(3);
    expect(withdrawn).toEqual([]);

    await press('move-confirm');
    expect(at()).toBe('3');
    expect(withdrawn).toEqual(['1-7-1']);
    expect(find('move-count')?.textContent).toBe('0 of 3 done');
    expect(states()).toEqual(['now', 'waiting', 'waiting']);
    expect(find('move-steps')?.dataset.step).toBe('sent');

    await land();
    // Shielded without another press, and only then the next one starts.
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    expect(states()).toEqual(['done', 'now', 'waiting']);
    await land();
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
    expect(shieldedStore.read().map(({ amount }) => amount / ETH)).toEqual([1n, 2n, 5n]);
    expect(at()).toBe('4');
    expect(find('move-done')?.textContent).toContain('3 deposits are on v2');
    expect(find('move-done')?.textContent).toContain('3 ETH · 5 BNB');
    // The fake account still has them, so they are still in v1 here.
    expect(find('move-still-in-v1')?.textContent).toContain('Cannot migrate now2 deposits');
    await press('move-more');
    expect(find('move-list')).not.toBeNull();
    expect(readQueue()).toBeNull();
  });

  it('goes in one step on Ethereum and in two elsewhere, and saves no relayed one in the open', async () => {
    await render();
    await start();
    expect(find('move-steps')?.dataset.step).toBe('sent');
    expect(localStorage.getItem('pp_move_to_v2')).toBeNull();
    expect(readQueue()?.items[0]).toMatchObject({ published: 1n, sent: expect.any(String) });
    await land();
    // Nothing was ever at an address, so nothing is loud.
    expect(find('move-not-shielded')).toBeNull();
    await land();
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
    expect(shieldedStore.read()).toHaveLength(3);
    expect(localStorage.getItem('pp_move_to_v2_shielded')).not.toContain((2n * ETH).toString());
  });

  it('goes on with the others when one fails, and tries it again', async () => {
    await render();
    await press('move-next');
    await press('move-continue');
    fails = true;
    let begin = () => {};
    starting = new Promise((resolve) => (begin = resolve));
    await press('move-confirm');
    await act(async () => begin());
    // All three were tried, and all three can be tried again.
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
    expect(states()).toEqual(['failed', 'failed', 'failed']);
    expect(find('move-queue')?.textContent).toContain('It is still in v1.');
    expect(find('move-queue')?.textContent).toContain('Nothing was sent.');
    fails = false;
    await press('move-retry');
    expect(states()).toEqual(['now', 'failed', 'failed']);
    await land();
    expect(states()).toEqual(['done', 'failed', 'failed']);
    // Nothing else starts by itself.
    expect(withdrawn).toHaveLength(4);
    await press('move-leave');
    expect(find('move-done')?.textContent).toContain('1 deposit is on v2');
  });

  it('leaves the one on its way alone when an earlier one is tried again', async () => {
    await render();
    await press('move-next');
    await press('move-continue');
    fails = true;
    let begin = () => {};
    starting = new Promise((resolve) => (begin = resolve));
    await press('move-confirm');
    await act(async () => {
      begin();
      await starting;
      fails = false;
    });
    expect(states().filter((state) => state === 'now')).toHaveLength(1);
    const active = states().indexOf('now');
    expect(active).toBeGreaterThan(0);
    await press('move-retry');
    expect(states()[0]).toBe('waiting');
    expect(states()[active]).toBe('now');
    expect(withdrawn).toHaveLength(active + 1);
    while (readPendingMove()) await land();
    expect(find('move-done')?.textContent).toContain('3 deposits are on v2');
  });

  it('can stop after the withdrawals, and then nothing is louder than what is not shielded', async () => {
    await inTwoSteps();
    await press('move-then-stop');
    await press('move-continue');
    await press('move-confirm');
    for (let count = 0; count < 3; count += 1) await land();
    expect(shieldedStore.read()).toEqual([]);
    const loud = container.querySelectorAll('[data-testid="move-not-shielded"]');
    expect(loud).toHaveLength(3);
    expect(find('move-done')?.textContent).toContain('Nothing is on v2 yet');
    expect(loud[2].compareDocumentPosition(find('move-done')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await press('move-shield-now');
    expect(readPendingMove()?.published).toBe(1n);
    expect(laterStore.read()).toHaveLength(2);
    // Taken up by the user, so it waits for the user.
    expect(shieldedStore.read()).toEqual([]);
    expect(find('move-open-account')).not.toBeNull();
  });

  it('stops after the one on its way when asked, and goes on after a new review', async () => {
    await render();
    await start();
    await press('move-stop');
    await land();
    expect(withdrawn).toEqual(['1-7-1']);
    expect(readPendingMove()).toBeNull();
    expect(states()).toEqual(['done', 'waiting', 'waiting']);
    expect(find('move-queue')?.textContent).toContain('Not started');
    await press('move-go-on');
    expect(container.querySelectorAll('[data-testid="move-review-item"]')).toHaveLength(2);
    expect(withdrawn).toEqual(['1-7-1']);
    await press('move-confirm');
    expect(states()).toEqual(['done', 'now', 'waiting']);
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
  });
});

describe('after a reload', () => {
  const PHRASE = 'test test test test test test test test test test test junk';
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  const both = () =>
    act(async () =>
      root.render(
        createElement(
          ThemeProvider,
          { theme: getMuiThemeConfig(customTheme) },
          createElement(MovePage),
          createElement(MoveResume),
        ),
      ),
    );
  const reload = async () => {
    const sent = readPendingMove();
    await act(async () => root.unmount());
    lockList();
    // Only what was written down comes back.
    writePendingMove(sent?.recipient ? sent : null);
    root = createRoot(container);
  };
  afterEach(() => {
    seed = null;
  });

  it('has the list again once the same account is open, and sends nothing by itself', async () => {
    seed = PHRASE;
    await both();
    await settle();
    await start();
    await land();
    await settle();
    const saved = localStorage.getItem(QUEUE_KEY)!;
    expect(saved).not.toBeNull();
    expect(atob(saved.split(':')[1])).not.toContain('1-7-1');
    await reload();

    // Signed out it says only that there is one.
    seed = null;
    isLogged = false;
    await both();
    expect(states()).toEqual([]);
    expect(container.textContent).toContain('You have a list that is not finished.');

    // The second one landed while the page was closed: the account shows it.
    seed = PHRASE;
    isLogged = true;
    accounts = {
      '1-7': [
        deposit(1, 1n, { balance: 0n, lastCommitment: { hash: 1n, label: 1n } }),
        deposit(1, 2n, { balance: 0n, lastCommitment: { hash: 2n, label: 2n } }),
      ],
      '56-7': [deposit(56, 5n)],
    };
    await both();
    await settle();
    expect(states()).toEqual(['done', 'done', 'waiting']);
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    await press('move-go-on');
    expect(container.querySelectorAll('[data-testid="move-review-item"]')).toHaveLength(1);
    await press('move-confirm');
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
  });

  it('shows another account nothing of it', async () => {
    seed = PHRASE;
    await both();
    await settle();
    await start();
    await settle();
    await reload();
    seed = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
    await both();
    await settle();
    expect(readQueue()).toBeNull();
    expect(find('move-list')).not.toBeNull();
  });

  it('keeps the list of one account while another one makes its own', async () => {
    seed = PHRASE;
    await both();
    await settle();
    await start();
    await press('move-stop');
    await land();
    await settle();
    await reload();
    seed = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
    await both();
    await settle();
    await start();
    await settle();
    expect(localStorage.getItem(QUEUE_KEY)!.split('\n')).toHaveLength(2);
    // The first one is opened directly after the other, and has its own list again.
    await land();
    await press('move-stop');
    seed = PHRASE;
    await both();
    await settle();
    expect(readQueue()?.items.map(({ state }) => state)).toEqual(['done', 'waiting', 'waiting']);
  });

  it('keeps one list for each account, also when another tab wrote it', async () => {
    seed = PHRASE;
    await both();
    await settle();
    await start();
    await press('move-stop');
    await settle();
    const before = localStorage.getItem(QUEUE_KEY)!;
    // Another tab saves the same account's list again.
    localStorage.setItem(QUEUE_KEY, `${before.split(':')[0]}:other`);
    await land();
    await settle();
    expect(localStorage.getItem(QUEUE_KEY)!.split('\n')).toHaveLength(1);
    expect(localStorage.getItem(QUEUE_KEY)).not.toContain('other');
  });

  it('sees that one it gave up on landed after all', async () => {
    seed = PHRASE;
    accounts = { '1-7': [deposit(1, 1n), deposit(1, 2n)] };
    await both();
    await settle();
    await start();
    const { published } = readPendingMove()!;
    await act(async () => writePendingMove({ ...readPendingMove()!, expired: true }));
    expect(states()[0]).toBe('failed');
    accounts = {
      '1-7': [deposit(1, 1n, { balance: 0n, lastCommitment: { hash: published, label: 1n } }), deposit(1, 2n)],
    };
    await both();
    expect(states()[0]).toBe('done');
  });

  it('says that a deposit changed instead of moving another amount', async () => {
    seed = PHRASE;
    await both();
    await settle();
    await start();
    await press('move-stop');
    await land();
    await settle();
    await reload();
    accounts = { '1-7': [deposit(1, 2n, { lastCommitment: { hash: 999n, label: 2n } })], '56-7': [deposit(56, 5n)] };
    await both();
    await settle();
    await press('move-go-on');
    await press('move-back');
    await press('move-back');
    expect(states()).toEqual(['done', 'failed', 'waiting']);
    expect(find('move-queue')?.textContent).toContain('This deposit changed since.');
  });

  it('forgets a finished list', async () => {
    seed = PHRASE;
    accounts = { '1-7': [deposit(1, 1n)] };
    await both();
    await settle();
    await start();
    await settle();
    expect(localStorage.getItem(QUEUE_KEY)).not.toBeNull();
    await land();
    await settle();
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(find('move-done')).not.toBeNull();
  });
});

describe('a move without a list', () => {
  it('is shown after a reload, signed out, and never acts on its own', async () => {
    isLogged = false;
    accounts = {};
    const saved = moveOf({ asset: { chainId: 1, symbol: 'ETH' }, deposit: deposit(1, 1n) } as unknown as Ready, true);
    writePendingMove(saved);
    await render();
    expect(find('move-not-shielded')?.textContent).toContain('Not shielded yet');
    expect(readPendingMove()).toBe(saved);
    await press('move-open-account');
    await press('move-shield');
    expect(shieldedStore.read()).toHaveLength(1);
    expect(find('move-sign-in')).not.toBeNull();
  });

  it('offers the way back from a one-time address only, and says what it shows', async () => {
    const saved = moveOf({ asset: { chainId: 1, symbol: 'ETH' }, deposit: deposit(1, 1n) } as unknown as Ready, true);
    writePendingMove(saved);
    await render();
    expect(find('move-give-back')).toBeNull();
    await act(async () => writePendingMove({ ...saved, oneTime: true }));
    expect(find('move-give-back')?.textContent).toBe('Send to 0x1111…1111 instead');
    expect(container.textContent).toContain('Sending it there shows that wallet owns this move.');

    givesBack = false;
    await press('move-give-back');
    expect(find('move-not-shielded')).not.toBeNull();
    givesBack = true;
    await press('move-give-back');
    expect(find('move-not-shielded')).toBeNull();
    expect(find('move-list')).not.toBeNull();
    // Sent back is not shielded.
    expect(shieldedStore.read()).toEqual([]);
  });

  it('has no way back once the shield was sent', async () => {
    const saved = moveOf({ asset: { chainId: 1, symbol: 'ETH' }, deposit: deposit(1, 1n) } as unknown as Ready, true);
    writePendingMove({ ...saved, oneTime: true, shieldTx: `0x${'ab'.repeat(32)}` });
    await render();
    expect(find('move-one') ?? find('move-not-shielded')).not.toBeNull();
    expect(find('move-give-back')).toBeNull();
  });

  it('asks for the v1 sign-in before it opens a one-time address after a reload', async () => {
    signedIn = false;
    const saved = moveOf({ asset: { chainId: 1, symbol: 'ETH' }, deposit: deposit(1, 1n) } as unknown as Ready, true);
    writePendingMove({ ...saved, oneTime: true });
    await render();
    expect(find('move-sign-in')).not.toBeNull();
    expect(find('move-open-account')).toBeNull();
    // A wallet of the user's own needs no v1 account for this.
    await act(async () => writePendingMove(saved));
    expect(find('move-sign-in')).toBeNull();
    expect(find('move-open-account')).not.toBeNull();
  });
});

describe('the account key', () => {
  afterEach(() => {
    seed = null;
  });

  it('leaves the screen with the account it belongs to', async () => {
    const show = () => act(async () => root.render(createElement(V1KeyAccount, {})));
    seed = 'test test test test test test test test test test test junk';
    await show();
    await press('move-v1-key-account');
    await press('move-key-reveal');
    expect(find('move-account-key')?.textContent).toBeTruthy();
    seed = null;
    await show();
    expect(find('move-account-key')).toBeNull();
    expect(find('move-v1-key-account')).not.toBeNull();
  });
});

describe('the move modal', () => {
  const theme = getMuiThemeConfig(customTheme);
  const site = (more?: ReturnType<typeof createElement>) =>
    act(async () =>
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(MoveButton),
          createElement(MoveModal),
          createElement(MoveResume),
          more,
        ),
      ),
    );
  const close = () => press('close-modal-button');
  const openAndConfirm = async () => {
    await site();
    await press('move-button');
    await start();
  };

  it('opens from the button on the pick, with nothing above it', async () => {
    minimums = { '1-ETH': 1n, '56-BNB': 1n };
    await site();
    expect(find('move-in-modal')).toBeNull();
    await press('move-button');
    expect(find('move-in-modal')?.children[1]).toBe(find('move-list'));
    expect(find('move-steps')).toBeNull();
    expect(find('move-button')?.textContent).toBe('Migrate3 deposits can move to v2');
    await close();
    expect(find('move-in-modal')).toBeNull();
    expect(find('move-resume')).toBeNull();
  });

  it('has the button whenever v1 holds something, and says why it cannot move', async () => {
    accounts = { '1-7': [deposit(1, 3n, { reviewStatus: ReviewStatus.PENDING })] };
    await site();
    await press('move-button');
    expect(find('move-list')?.textContent).toContain('No deposit is ready to move.');
    expect((find('move-staying') as HTMLDetailsElement).open).toBe(true);
    await close();
    accounts = { '1-7': [deposit(1, 0n)] };
    await site();
    expect(find('move-button')).toBeNull();
  });

  it('goes on behind the bar when it is closed, and comes back as it was', async () => {
    await openAndConfirm();
    expect(withdrawn).toEqual(['1-7-1']);
    await close();
    expect(modalOpen).toBe(ModalType.NONE);
    expect(find('move-resume')?.textContent).toContain('Migrating 1 ETH to v2');
    await land();
    // The round the user confirmed is not cut short.
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    await press('move-resume-button');
    expect(modalOpen).toBe(ModalType.MOVE_TO_V2);
    expect(find('move-count')?.textContent).toBe('1 of 3 done');
    await land();
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
    expect(find('move-in-modal')?.children[1]).toBe(find('move-done'));
    await close();
    expect(find('move-in-modal')).toBeNull();
  });

  it('does not say it needs the user between two deposits', async () => {
    await openAndConfirm();
    await close();
    let begin = () => {};
    starting = new Promise((resolve) => (begin = resolve));
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    expect(readPendingMove()).toBeNull();
    expect(find('move-resume')?.textContent).toContain('Migrating to v2');
    await act(async () => begin());
    expect(find('move-resume')?.textContent).toContain('Migrating 2 ETH to v2');
  });

  it('says how far it got when the others could not be sent', async () => {
    await openAndConfirm();
    await close();
    fails = true;
    await land();
    expect(readPendingMove()).toBeNull();
    expect(find('move-resume')?.textContent).toContain('1 of 3 deposits are on v2');
    await press('move-resume-button');
    expect(states()).toEqual(['done', 'failed', 'failed']);
  });

  it('asks before it closes while something is being made', async () => {
    busy = 'Proving';
    await openAndConfirm();
    await close();
    expect(modalOpen).toBe(ModalType.MOVE_TO_V2);
    await press('move-close-stay');
    expect(find('move-close-ask')).toBeNull();
    await close();
    await press('move-close-anyway');
    expect(modalOpen).toBe(ModalType.NONE);
    expect(find('move-resume')?.textContent).toContain('Migrating to v2');
    // It is hidden, not gone, and the page does not start a second one.
    const shell = document.querySelector('[data-test=move-modal]')!;
    expect(shell.contains(find('move-in-modal'))).toBe(true);
    expect(getComputedStyle(shell).display).toBe('none');
    await site(createElement(MovePage));
    expect(find('move-elsewhere')).not.toBeNull();
    expect(find('move-page')).toBeNull();
  });

  it('asks before it closes while the v2 account is being made', async () => {
    accounts = { '1-7': [deposit(1, 1n)] };
    registered = false;
    let finish = () => {};
    registering = new Promise((resolve) => (finish = resolve));
    await site();
    await press('move-button');
    await press('move-next');
    await press('move-continue');
    await press('move-register');
    await close();
    expect(find('move-close-ask')).not.toBeNull();
    await press('move-close-anyway');
    expect(find('move-resume')?.textContent).toContain('Migrating to v2');
    await press('move-resume-button');
    await act(async () => finish());
    expect(find('move-review-item')).not.toBeNull();
    registering = Promise.resolve();
  });

  it('comes back from the bar to funds that are not shielded, after a reload', async () => {
    isLogged = false;
    accounts = {};
    writePendingMove(
      moveOf({ asset: { chainId: 1, symbol: 'ETH' }, deposit: deposit(1, 1n) } as unknown as Ready, true),
    );
    await site();
    expect(find('move-resume')?.textContent).toContain('is not shielded yet');
    await press('move-resume-button');
    expect(find('move-not-shielded')).not.toBeNull();
    await close();
    expect(find('move-resume')).not.toBeNull();
    expect(readPendingMove()).not.toBeNull();
  });
});
