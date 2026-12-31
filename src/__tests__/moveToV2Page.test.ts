import { act, createElement, useState, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ThemeProvider } from '@mui/material';
import { createRoot, type Root } from 'react-dom/client';
import { getMuiThemeConfig } from '~/config/themes/muiThemeConfig';
import { customTheme } from '~/config/themes/theme';
import type { Ready } from '~/moveToV2/list';
import type { PendingMove } from '~/moveToV2/pending';
import { usePendingMove } from '~/moveToV2/usePendingMove';
import { ModalType, ReviewStatus } from '~/types';

const WALLET = '0x1111111111111111111111111111111111111111';

let accounts: Record<string, object[]> = {};
let isLogged = true;
let deployed = true;
let registered = true;
let registering: Promise<void> = Promise.resolve();
let seed: string | null = null;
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
const reviewMove = jest.fn(async ({ deposit }: Ready, { recipient }: { recipient: string }) => ({
  recipient,
  oneTime: false,
  destination: { kind: 'wallet' },
  amount: deposit.balance,
  feeBps: 0n,
  received: deposit.balance,
  minimum: 1n,
  spareGas: null,
  needsGas: false,
}));
const reviewOneStep = jest.fn(async ({ deposit }: Ready, { by }: { by: string }) => ({
  wallet: WALLET,
  destination: { kind: 'wallet' },
  amount: deposit.balance,
  quote: { fee: 0n, received: deposit.balance, feeRecipient: WALLET },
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
const { addShielded, laterStore, progressStore, shieldedStore } = await import('~/moveToV2/saved');

/** What the real one does to the saved records, without a chain. */
const withdrawn: string[] = [];
const useFakeMove = ({ ready, review }: { ready: Ready | null; review: object | null }) => {
  const pending = usePendingMove();
  const [shield, setShield] = useState<object | null>(null);
  const [done, setDone] = useState<object | null>(null);
  const [left, setLeft] = useState(review);
  const [problem, setProblem] = useState<string | null>(null);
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
        setProblem('Nothing was sent.');
        return;
      }
      const move = moveOf(ready!, false);
      writePendingMove(isOneStep(review!) ? { ...move, recipient: null } : move);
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
  progressStore.write(null);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const reviewAll = async () => {
  await render();
  await press('move-all');
  await press('move-way-two-steps');
  await press('move-use-wallet');
};

describe('the move page', () => {
  it('lists what can move on every chain, and why the rest cannot', async () => {
    await render();
    expect(container.querySelectorAll('[data-testid="move-pick"]')).toHaveLength(3);
    expect(find('move-all')?.textContent).toBe('Move all 3');
    const reasons = [...find('move-staying')!.querySelectorAll('[data-reason]')].map((one) => one.textContent);
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toContain('3 ETH on Ethereum');
    expect(reasons[0]).toContain('Under review');
    expect(reasons[1]).toContain('4 DAI on Ethereum');
    expect(reasons[1]).toContain('v2 has no pool for this');
  });

  it('reviews all of them once, then moves one after another', async () => {
    await reviewAll();
    await press('move-continue');
    expect(container.querySelectorAll('[data-testid="move-review-item"]')).toHaveLength(3);
    expect(withdrawn).toEqual([]);

    await press('move-confirm');
    expect(withdrawn).toEqual(['1-7-1']);
    expect(find('move-count')?.textContent).toBe('Deposit 1 of 3. 0 done.');
    expect(find('move-steps')?.dataset.step).toBe('sent');

    await land();
    // Shielded without another press, and only then the next one starts.
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    expect(find('move-count')?.textContent).toBe('Deposit 2 of 3. 1 done.');
    await land();
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
    expect(shieldedStore.read().map(({ amount }) => amount / ETH)).toEqual([1n, 2n, 5n]);
    expect(find('move-steps')?.dataset.step).toBe('approval');
    expect(find('move-count')).toBeNull();
    expect(progressStore.read()).toBeNull();
  });

  it('can stop after the withdrawals, and then nothing is louder than what is not shielded', async () => {
    await reviewAll();
    await press('move-then-stop');
    await press('move-continue');
    await press('move-confirm');
    for (let count = 0; count < 3; count += 1) await land();
    expect(shieldedStore.read()).toEqual([]);
    const loud = container.querySelectorAll('[data-testid="move-not-shielded"]');
    expect(loud).toHaveLength(3);
    // First on the page, before the steps and the list.
    expect(loud[2].compareDocumentPosition(find('move-steps')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await press('move-shield-now');
    expect(readPendingMove()?.published).toBe(1n);
    expect(laterStore.read()).toHaveLength(2);
    // Taken up by the user, so it waits for the user.
    expect(shieldedStore.read()).toEqual([]);
    expect(find('move-open-account')).not.toBeNull();
  });

  it('stops after the one on its way when asked', async () => {
    await reviewAll();
    await press('move-continue');
    await press('move-confirm');
    await press('move-stop');
    await land();
    expect(withdrawn).toEqual(['1-7-1']);
    expect(readPendingMove()).toBeNull();
    expect(find('move-round')?.textContent).toContain('1 of 3 done');
  });

  it('shows a move found after a reload, signed out, and never acts on its own', async () => {
    isLogged = false;
    accounts = {};
    const saved = moveOf({ asset: { chainId: 1, symbol: 'ETH' }, deposit: deposit(1, 1n) } as unknown as Ready, true);
    writePendingMove(saved);
    progressStore.write({ done: 1, total: 3 });
    await render();
    expect(find('move-not-shielded')?.textContent).toContain('Not shielded yet');
    expect(find('move-count')?.textContent).toBe('Deposit 2 of 3. 1 done.');
    expect(readPendingMove()).toBe(saved);
    await press('move-open-account');
    await press('move-shield');
    expect(shieldedStore.read()).toHaveLength(1);
    expect(progressStore.read()).toEqual({ done: 2, total: 3 });
    expect(find('move-sign-in')).not.toBeNull();
  });

  it('goes in one step on Ethereum and in two elsewhere, in one round', async () => {
    await render();
    await press('move-all');
    await press('move-use-wallet');
    await press('move-continue');
    expect(reviewOneStep.mock.calls.map(([{ id }]) => id)).toEqual(['1-7-1', '1-7-2']);
    expect(reviewMove.mock.calls.map(([{ id }]) => id)).toEqual(['56-7-5']);

    await press('move-confirm');
    expect(find('move-steps')?.dataset.step).toBe('sent');
    expect(localStorage.getItem('pp_move_to_v2')).toBeNull();
    await land();
    // Nothing was ever at an address, so nothing is loud.
    expect(find('move-not-shielded')).toBeNull();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    await land();
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
    expect(shieldedStore.read()).toHaveLength(3);
    expect(localStorage.getItem('pp_move_to_v2_shielded')).not.toContain((2n * ETH).toString());
  });

  it('needs no address when all go in one step', async () => {
    accounts = { '1-7': [deposit(1, 1n)] };
    await render();
    await press('move-picked');
    expect(find('move-recipient')).toBeNull();
    await press('move-continue');
    expect(find('move-review-item')).not.toBeNull();
  });

  it('offers the other ways when the relayer cannot do it', async () => {
    accounts = { '1-7': [deposit(1, 1n)] };
    relayerCan = false;
    await render();
    await press('move-picked');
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
    await press('move-picked');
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

  it('says when the rest of a deposit would share its one-time address', async () => {
    accounts = { '56-7': [deposit(56, 5n)] };
    await render();
    await press('move-picked');
    await press('move-to-one-time');
    expect(find('move-warning')).toBeNull();
    const input = find('move-amount-input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(find('move-warning')?.textContent).toContain('the same address');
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

  it('shows the one-step list, and the two-step one where that is the only way', async () => {
    accounts = { '1-1': [deposit(1, 5n)] };
    await render();
    expect(find('move-steps')?.textContent).toContain('Move sent');
    accounts = { '56-7': [deposit(56, 5n)] };
    await render();
    expect(find('move-steps')?.textContent).toContain('Withdrawal sent');
  });

  it('says when few deposits have the amount, and offers one that many have', async () => {
    const many = (value: bigint) => Array.from({ length: 5 }, () => value.toString());
    accounts = { '1-7': [deposit(1, 3n)] };
    amounts = { '1-ETH': [...many(ETH), ...many(2n * ETH), (3n * ETH).toString()] };
    await render();
    await press('move-picked');
    expect(find('move-rare')).not.toBeNull();
    expect(find('move-common')?.textContent).toBe('Move 2 ETH instead');
    await press('move-continue');
    expect(find('move-review-rare')).not.toBeNull();
  });

  it('says nothing about an amount that is common, or not known to be rare', async () => {
    accounts = { '1-7': [deposit(1, 1n)] };
    await render();
    await press('move-picked');
    expect(find('move-rare')).toBeNull();
    await press('move-continue');
    expect(find('move-review-rare')).toBeNull();
  });

  it('takes the common amount when asked to', async () => {
    accounts = { '1-7': [deposit(1, 3n)] };
    amounts = { '1-ETH': Array.from({ length: 5 }, () => (2n * ETH).toString()) };
    await render();
    await press('move-picked');
    await press('move-common');
    expect(find('move-rare')).toBeNull();
    expect((find('move-amount-input') as HTMLInputElement).value).toBe('2');
  });

  it('shows a deposit below the minimum as too small, before a pick', async () => {
    minimums = { '1-ETH': 2n * ETH };
    await render();
    const small = find('move-too-small')!;
    expect(small.textContent).toContain('1 ETH');
    expect(small.textContent).toContain('Too small. The minimum is 2 ETH.');
    expect(small.querySelector('input')?.disabled).toBe(true);
    // Not part of all, and still in its token's group.
    expect(find('move-all')?.textContent).toBe('Move all 2');
    expect(find('move-group-ETH')?.contains(small)).toBe(true);
    await press('move-all');
    expect(container.textContent).toContain('Move 2 deposits');
  });

  it('gives no reasons while the statuses are read again', async () => {
    processed = false;
    await render();
    expect(find('move-progress')?.textContent).toBe('Checking your deposits');
    expect(find('move-staying')).toBeNull();
  });

  it('gives no reasons right after a move, when nothing else is ready yet', async () => {
    accounts = { '1-7': [deposit(1, 3n, { reviewStatus: ReviewStatus.PENDING })] };
    loading = true;
    await render();
    expect(find('move-progress')?.textContent).toBe('Checking your deposits');
    expect(find('move-staying')).toBeNull();
  });

  it('groups by token, and folds what cannot move while something can', async () => {
    await render();
    expect(find('move-group-ETH')?.textContent).toBe('ETH1 ETHEthereum2 ETHEthereum');
    expect(find('move-group-BNB')?.textContent).toBe('BNB5 BNBBNB Chain');
    expect((find('move-staying') as HTMLDetailsElement).open).toBe(false);
    accounts = { '1-9': [deposit(1, 4n)] };
    await render();
    expect((find('move-staying') as HTMLDetailsElement).open).toBe(true);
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
    await press('move-all');
    await press('move-use-wallet');
    await press('move-continue');
    await press('move-confirm');
  };

  it('opens from the button on the pick, with nothing above it', async () => {
    await site();
    expect(find('move-in-modal')).toBeNull();
    await press('move-button');
    expect(find('move-in-modal')?.children[1]).toBe(find('move-list'));
    expect(find('move-steps')).toBeNull();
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
    expect(find('move-resume')?.textContent).toContain('Moving 1 ETH to v2');
    await land();
    // The round the user confirmed is not cut short.
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    await press('move-resume-button');
    expect(modalOpen).toBe(ModalType.MOVE_TO_V2);
    expect(find('move-count')?.textContent).toBe('Deposit 2 of 3. 1 done.');
    await land();
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2', '56-7-5']);
    // What was just done is on top.
    expect(find('move-in-modal')?.children[1]).toBe(find('move-shielded'));
    await close();
    expect(find('move-in-modal')).toBeNull();
  });

  it('does not say it needs the user between two deposits', async () => {
    await openAndConfirm();
    await close();
    let start = () => {};
    starting = new Promise((resolve) => (start = resolve));
    await land();
    expect(withdrawn).toEqual(['1-7-1', '1-7-2']);
    expect(readPendingMove()).toBeNull();
    expect(find('move-resume')?.textContent).toContain('Moving to v2');
    await act(async () => start());
    expect(find('move-resume')?.textContent).toContain('Moving 2 ETH to v2');
  });

  it('says it needs the user when a deposit could not be sent', async () => {
    await openAndConfirm();
    await close();
    fails = true;
    await land();
    expect(readPendingMove()).toBeNull();
    expect(find('move-resume')?.textContent).toContain('Your move needs you');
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
    expect(find('move-resume')?.textContent).toContain('Moving to v2');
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
    await press('move-picked');
    await press('move-continue');
    await press('move-register');
    await close();
    expect(find('move-close-ask')).not.toBeNull();
    await press('move-close-anyway');
    expect(find('move-resume')?.textContent).toContain('Moving to v2');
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
