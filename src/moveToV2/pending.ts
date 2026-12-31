// What is left to do after a v1 withdrawal, so a reload does not lose it.
//
// One record, of the move under way (saved.ts has those put aside). Everything in it is in the public
// withdrawal, or in a transaction the wallet itself sent, except the address of the v2 account when
// the user picked another one. A one-transaction move that a relayer sends is not in it: nothing public
// ties it to this browser, so nothing here does. Only the encrypted list (queue.ts) knows of it. The record never holds the recovery
// phrase, any key, which v1 deposit was moved, or the v2 deposit's note. It goes when the shield is
// done or the user dismisses it.
import { MOVE_CHAIN_ID, moveAsset, type MoveAsset, type MoveSymbol } from './config';
import { MY_WALLET, readNamedDestination, type Destination, type NamedDestination } from './destination';
import type { Address, Hex } from 'viem';

export type PendingMove = {
  chainId: number;
  symbol: MoveSymbol;
  /** What the address receives, after the relayer's fee. */
  received: bigint;
  /** Null for a move in one transaction, straight into the v2 account. */
  recipient: Address | null;
  /** Made from a wallet signature for this deposit. How to make it again is not saved. */
  oneTime?: boolean;
  /** The v2 account it goes to. Missing: the account of the wallet that shields. */
  destination?: NamedDestination;
  /** The commitment the withdrawal publishes. The pool's public history shows it once it lands. */
  published: bigint;
  /** Where to start looking. Rounded down, so it is not the minute this was sent. */
  fromBlock: bigint;
  startedAt: number;
  landed: boolean;
  /** Not seen on chain within the limit. In memory only: a reload looks again. */
  expired?: boolean;
  /** An earlier withdrawal of the same deposit landed instead, for this much. In memory only. */
  overtakenBy?: bigint;
  /** The wallet's own shield transaction, once sent. */
  shieldTx?: Hex;
  /** The user's own wallet, when it sends the one-transaction move itself. */
  sender?: Address;
  /** That wallet's transaction. Missing until the wallet says it sent it. */
  moveTx?: Hex;
  /** What it shields, when it was sent. */
  shieldAmount?: bigint;
};

/** After this long without the withdrawal appearing, it is treated as not sent. */
export const PENDING_LIMIT_MS = 15 * 60_000;
/** Blocks to have past our own transaction before its absence from the history counts. */
const SETTLED_BLOCKS = 2n;

/**
 * Whether a move that is not in the pool's history up to `upTo` has failed. A relayed one has once
 * the limit passes. One from the user's own wallet can still land however late it is: it failed only
 * once its transaction reverted or was replaced, in a block (`failedIn`) the history covers.
 */
export const isOver = (move: PendingMove, upTo: bigint, failedIn: bigint | null, now = Date.now()): boolean =>
  move.sender ? failedIn !== null && upTo >= failedIn + SETTLED_BLOCKS : now - move.startedAt > PENDING_LIMIT_MS;

export const PENDING_MOVE_KEY = 'pp_move_to_v2';

/** A record is only ever made, or read back, for an asset we know. */
export const assetOf = ({ chainId, symbol }: PendingMove): MoveAsset => moveAsset(chainId, symbol)!;

export const destinationOf = ({ destination }: Pick<PendingMove, 'destination'>): Destination =>
  destination ?? MY_WALLET;

export const encodePendingMove = (move: PendingMove): string =>
  JSON.stringify({
    chainId: move.chainId,
    symbol: move.symbol,
    received: move.received.toString(),
    recipient: move.recipient,
    oneTime: move.oneTime || undefined,
    destination: move.destination,
    published: move.published.toString(),
    fromBlock: move.fromBlock.toString(),
    startedAt: move.startedAt,
    landed: move.landed,
    shieldTx: move.shieldTx,
    sender: move.sender,
    moveTx: move.moveTx,
    shieldAmount: move.shieldAmount?.toString(),
  });

const isAddressText = (value: unknown): value is Address =>
  typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
const hashOf = (value: unknown): Hex | undefined =>
  typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value) ? (value as Hex) : undefined;
const isDigits = (value: unknown): value is string => typeof value === 'string' && /^\d+$/.test(value);

/** `relayed` also takes a one-transaction move without a sender: only the encrypted list (queue.ts) has those. */
export const decodePendingMove = (raw: string | null, relayed = false): PendingMove | null => {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    // Records from before other chains say none.
    const asset = moveAsset(value.chainId ?? MOVE_CHAIN_ID, value.symbol);
    if (!asset) return null;
    const own = value.recipient === null && isAddressText(value.sender);
    const direct = own || (relayed && value.recipient === null);
    if (!direct && !isAddressText(value.recipient)) return null;
    if (!isDigits(value.received) || !isDigits(value.published) || !isDigits(value.fromBlock)) return null;
    if (!Number.isFinite(value.startedAt)) return null;
    const destination = readNamedDestination(value.destination);
    // One we cannot read must not turn into the wallet's own account.
    if (value.destination !== undefined && !destination) return null;
    const shieldTx = direct ? undefined : hashOf(value.shieldTx);
    return {
      chainId: asset.chainId,
      symbol: asset.symbol,
      received: BigInt(value.received),
      recipient: value.recipient as Address | null,
      ...(!direct && value.oneTime === true ? { oneTime: true } : {}),
      ...(destination ? { destination } : {}),
      published: BigInt(value.published),
      fromBlock: BigInt(value.fromBlock),
      startedAt: value.startedAt as number,
      landed: value.landed === true,
      shieldTx,
      ...(shieldTx && isDigits(value.shieldAmount) ? { shieldAmount: BigInt(value.shieldAmount) } : {}),
      ...(own ? { sender: value.sender as Address, moveTx: hashOf(value.moveTx) } : {}),
    };
  } catch {
    return null;
  }
};

const listeners = new Set<() => void>();
let current: PendingMove | null | undefined;

const announce = () => listeners.forEach((listener) => listener());

export const readPendingMove = (): PendingMove | null => {
  if (current === undefined) {
    try {
      current = decodePendingMove(localStorage.getItem(PENDING_MOVE_KEY));
    } catch {
      current = null;
    }
  }
  return current;
};

export const writePendingMove = (move: PendingMove | null): void => {
  current = move;
  try {
    if (move && (move.recipient || move.sender)) localStorage.setItem(PENDING_MOVE_KEY, encodePendingMove(move));
    else localStorage.removeItem(PENDING_MOVE_KEY);
  } catch {
    // Storage is off: the record lasts as long as the page.
  }
  announce();
};

/** Another tab may finish or dismiss the same move. */
const onStorage = (event: StorageEvent) => {
  if (event.key !== PENDING_MOVE_KEY && event.key !== null) return;
  current = decodePendingMove(event.newValue);
  announce();
};

export const subscribePendingMove = (listener: () => void): (() => void) => {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
};
