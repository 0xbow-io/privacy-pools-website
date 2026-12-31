// The deposits of a move, and how far each one got.
//
// It names v1 deposits and says where they go, so it is not written down like the other records
// (saved.ts). The browser gets it encrypted, with a key made from the recovery phrase of the open v1
// account: after a reload the list comes back once that account is open again, and to nobody else.
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { PoolAccount } from '~/types';
import { moveAsset, type MoveSymbol } from './config';
import { MY_WALLET, readNamedDestination, type Destination } from './destination';
import { decodePendingMove, encodePendingMove, type PendingMove } from './pending';
import type { SentBy } from './review';

export type QueueState =
  /** Its turn has not come, or it is on its way. */
  | 'waiting'
  | 'done'
  /** It is still in v1. */
  | 'failed'
  /** It left v1 and waits at an address (`laterStore`). */
  | 'later'
  /** It went from its one-time address to the user's wallet. */
  | 'returned';

export type QueueItem = {
  /** As `listDeposits` names it. */
  id: string;
  chainId: number;
  symbol: MoveSymbol;
  /** The number v1 gives the deposit. */
  name: number;
  /** The whole deposit, when it was picked. */
  balance: bigint;
  /** What leaves v1. */
  amount: bigint;
  /** What arrives on v2. */
  received: bigint;
  /** The commitment it spends. */
  note: bigint;
  state: QueueState;
  /** Why it failed. It can still land after that, when it was sent and nobody could follow it. */
  text?: string;
  /** The commitment its withdrawal publishes. There from the moment it is sent. */
  published?: bigint;
  /** What to look for after a reload, for one that a relayer sent. No other record has that. */
  sent?: string;
};

/** What the user picked for all of them. */
export type QueueSetup = {
  destination: Destination;
  way: SentBy | 'two-steps';
  oneTime: boolean;
  /** The address in between, when it is not a one-time one. */
  typed: string;
  shieldEach: boolean;
};

export type Queue = { setup: QueueSetup; items: QueueItem[] };

export const isSettled = ({ state }: QueueItem): boolean => state !== 'waiting' && state !== 'failed';
export const isUnfinished = (queue: Queue | null): boolean => !!queue && !queue.items.every(isSettled);

// ---- as text ----

const STATES: QueueState[] = ['waiting', 'done', 'failed', 'later', 'returned'];
const WAYS: QueueSetup['way'][] = ['relayer', 'own', 'two-steps'];
const BIG = ['balance', 'amount', 'received', 'note', 'published'] as const;

export const encodeQueue = (queue: Queue): string =>
  JSON.stringify(queue, (_, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));

const readItem = (raw: unknown): QueueItem | null => {
  const item = (raw ?? {}) as Record<string, unknown>;
  const asset = moveAsset(item.chainId, item.symbol);
  if (!asset || typeof item.id !== 'string' || !Number.isInteger(item.name)) return null;
  if (!STATES.includes(item.state as QueueState)) return null;
  const numbers: Partial<Record<(typeof BIG)[number], bigint>> = {};
  for (const key of BIG) {
    const value = item[key];
    if (typeof value === 'string' && /^\d+$/.test(value)) numbers[key] = BigInt(value);
    else if (key !== 'published' || value !== undefined) return null;
  }
  return {
    id: item.id,
    chainId: asset.chainId,
    symbol: asset.symbol,
    name: item.name as number,
    state: item.state as QueueState,
    ...(numbers as Pick<QueueItem, 'balance' | 'amount' | 'received' | 'note'>),
    ...(typeof item.text === 'string' ? { text: item.text } : {}),
    ...(typeof item.sent === 'string' ? { sent: item.sent } : {}),
  };
};

/** Null when any of it cannot be read: half a list would say that the rest never was in it. */
export const decodeQueue = (raw: string): Queue | null => {
  try {
    const { setup, items } = JSON.parse(raw) as { setup?: Record<string, unknown>; items?: unknown[] };
    if (!setup || !Array.isArray(items) || items.length === 0) return null;
    const isWallet = (setup.destination as { kind?: unknown } | undefined)?.kind === 'wallet';
    const destination = isWallet ? MY_WALLET : readNamedDestination(setup.destination);
    const way = WAYS.find((one) => one === setup.way);
    const read = items.map(readItem);
    if (!destination || !way || read.some((item) => item === null)) return null;
    return {
      setup: {
        destination,
        way,
        oneTime: setup.oneTime === true,
        typed: typeof setup.typed === 'string' ? setup.typed : '',
        shieldEach: setup.shieldEach !== false,
      },
      items: read as QueueItem[],
    };
  } catch {
    return null;
  }
};

// ---- encrypted ----

const utf8 = (text: string) => new TextEncoder().encode(text);
const KEY_BYTES = 32;
const IV_BYTES = 12;

/** Tells which saved list is this account's, and nothing else about it. */
const listTag = (phrase: string): string =>
  Array.from(hkdf(sha256, utf8(phrase), undefined, utf8('privacy-pools/v1-to-v2:list-tag'), 8), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

export const listKey = async (phrase: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    'raw',
    new Uint8Array(hkdf(sha256, utf8(phrase), undefined, utf8('privacy-pools/v1-to-v2:list'), KEY_BYTES)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  );

export const seal = async (text: string, key: CryptoKey): Promise<string> => {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  // As long as the next kilobyte, so its length does not count the deposits.
  const bytes = utf8(text);
  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / 1024) * 1024).fill(32);
  padded.set(bytes);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, padded));
  return btoa([...iv, ...sealed].map((byte) => String.fromCharCode(byte)).join(''));
};

/** Null when it is another account's, or damaged. */
export const unseal = async (text: string, key: CryptoKey): Promise<string | null> => {
  try {
    const bytes = Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
    const [iv, sealed] = [bytes.slice(0, IV_BYTES), bytes.slice(IV_BYTES)];
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed));
  } catch {
    return null;
  }
};

// ---- the one list ----

export const QUEUE_KEY = 'pp_move_to_v2_list';

/** `locked`: a list is saved, and no v1 account is open to read it with. */
type Snapshot = { queue: Queue | null; locked: boolean };

/** One line for each v1 account with a list, with its tag first. The oldest goes when there are more. */
const MOST_LISTS = 4;
const readSaved = (): string[] => {
  try {
    return localStorage.getItem(QUEUE_KEY)?.split('\n').filter(Boolean) ?? [];
  } catch {
    return [];
  }
};
/** The tag of the open account. Its line is replaced whichever tab wrote it, the others are not its to change. */
let own: string | null = null;
const writeSaved = (text: string | null): void => {
  if (own === null) return;
  const others = readSaved().filter((line) => !line.startsWith(`${own}:`));
  const lines = [...others, ...(text === null ? [] : [`${own}:${text}`])].slice(-MOST_LISTS);
  try {
    if (lines.length === 0) localStorage.removeItem(QUEUE_KEY);
    else localStorage.setItem(QUEUE_KEY, lines.join('\n'));
  } catch {
    // Storage is off: it lasts as long as the page.
  }
};

let snapshot: Snapshot | null = null;
let key: Promise<CryptoKey> | null = null;
/** Counts the changes: only the last one is written, and only under the account it was made in. */
let version = 0;
/** Done once the last change is written. */
let written: Promise<void> = Promise.resolve();
/** On their way when the page closed, and not taken up yet. */
const unknown = new Set<string>();
const listeners = new Set<() => void>();

const show = (next: Snapshot): void => {
  snapshot = next;
  listeners.forEach((listener) => listener());
};
export const readList = (): Snapshot => (snapshot ??= { queue: null, locked: readSaved().length > 0 });
export const readQueue = (): Queue | null => readList().queue;
export const subscribeList = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Null forgets it. One that is finished stays on screen and is not kept. */
export const writeQueue = (queue: Queue | null): void => {
  const mine = ++version;
  show({ queue, locked: false });
  if (!isUnfinished(queue)) {
    writeSaved(null);
    return;
  }
  if (!key) return;
  written = key
    .then((open) => seal(encodeQueue(queue!), open))
    .then((text) => {
      if (mine === version) writeSaved(text);
    })
    // Without encryption it is not written at all.
    .catch(() => undefined);
};

export const patchItem = (id: string, change: Partial<QueueItem>): void => {
  unknown.delete(id);
  const queue = readQueue();
  if (!queue) return;
  writeQueue({ ...queue, items: queue.items.map((item) => (item.id === id ? { ...item, ...change } : item)) });
};

/**
 * What a move publishes is noted with its deposit. After a reload that says what became of it, so a
 * relayer only gets the move once this is written.
 */
export const noteMove = (
  move: PendingMove,
  { hash }: { hash: PoolAccount['lastCommitment']['hash'] },
): Promise<void> => {
  const item = readQueue()?.items.find(({ note, chainId }) => note === BigInt(hash) && chainId === move.chainId);
  if (!item) return Promise.resolve();
  const relayed = move.recipient === null && !move.sender;
  patchItem(item.id, {
    published: move.published,
    received: move.received,
    sent: relayed ? encodePendingMove(move) : undefined,
  });
  return written;
};

/** The v1 account was opened: its list comes back. */
export const unlockList = async (phrase: string): Promise<void> => {
  const mine = ++version;
  key = listKey(phrase);
  // A browser without it keeps the list as long as the page. Every use below says so itself.
  key.catch(() => undefined);
  // Not the list of the account that was open before.
  const tag = listTag(phrase);
  own = tag;
  show({ queue: null, locked: false });
  const saved = readSaved().find((line) => line.startsWith(`${tag}:`));
  if (!saved) return;
  const text = await key.then((open) => unseal(saved.slice(tag.length + 1), open)).catch(() => null);
  // Closed again, or a new move was started.
  if (mine !== version || text === null) return;
  const queue = decodeQueue(text);
  unknown.clear();
  for (const { id, state, published } of queue?.items ?? []) {
    if (state === 'waiting' && published !== undefined) unknown.add(id);
  }
  show({ queue, locked: false });
};

/** The v1 account was closed. What is saved stays. */
export const lockList = (): void => {
  version += 1;
  key = null;
  own = null;
  show({ queue: null, locked: readSaved().length > 0 });
};

// ---- after a reload ----

export const depositOf = (id: string, accounts: Record<string, PoolAccount[]>): PoolAccount | undefined => {
  const [chainId, scope, label] = id.split('-');
  return accounts[`${chainId}-${scope}`]?.find((deposit) => String(deposit.label) === label);
};

type Found = { change?: Partial<QueueItem>; follow?: { move: PendingMove; deposit: PoolAccount } };

/**
 * What became of a deposit that was on its way when the page closed, or that was given up. The v1 account, read from the
 * chain since, has the answer. Nothing when it does not, or when it still holds the deposit and the
 * record of the move itself (pending.ts) says the rest.
 */
export const whatBecameOf = (
  item: QueueItem,
  accounts: Record<string, PoolAccount[]>,
  { pending, later, inTwoSteps }: { pending: PendingMove | null; later: PendingMove[]; inTwoSteps: boolean },
): Found => {
  const { published, state, sent, note, id } = item;
  if (state === 'failed' && published !== undefined) {
    const deposit = depositOf(id, accounts);
    if (!deposit || BigInt(deposit.lastCommitment.hash) !== published) return {};
    // Nothing was shielded from its address: it was not followed.
    return { change: { state: inTwoSteps ? 'later' : 'done', text: undefined } };
  }
  if (!unknown.has(id) || state !== 'waiting' || published === undefined || pending?.published === published) return {};
  const deposit = depositOf(id, accounts);
  if (!deposit) return {};
  const holds = BigInt(deposit.lastCommitment.hash);
  if (holds === published) {
    return { change: { state: later.some((move) => move.published === published) ? 'later' : 'done' } };
  }
  if (holds !== note) return { change: { state: 'failed', text: CHANGED } };
  const move = sent === undefined || pending ? null : decodePendingMove(sent, true);
  return move ? { follow: { move, deposit } } : {};
};

export const CHANGED = 'This deposit changed since. Choose it again.';
