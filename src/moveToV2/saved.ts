// What the page remembers next to the move under way (pending.ts): withdrawals to shield later,
// shields that wait for approval, and how far a round of several deposits got. The same rule holds:
// nothing here names a v1 deposit, and there is no key, signature or note.
import { moveAsset, type MoveAsset, type MoveSymbol } from './config';
import { readSavedKind, type NamedDestination } from './destination';
import { decodePendingMove, encodePendingMove, readPendingMove, writePendingMove, type PendingMove } from './pending';
import type { Address } from 'viem';

type Store<T> = {
  key: string;
  read: () => T;
  write: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
};

const makeStore = <T>(
  key: string,
  encode: (value: T) => string | null,
  decode: (raw: string | null) => T,
  /** Writes back what it read, without what older versions kept. */
  tidy = false,
): Store<T> => {
  const listeners = new Set<() => void>();
  let current: { value: T } | null = null;
  const announce = () => listeners.forEach((listener) => listener());
  const onStorage = (event: StorageEvent) => {
    if (event.key !== key && event.key !== null) return;
    current = { value: decode(event.newValue) };
    announce();
  };
  const read = () => {
    if (!current) {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(key);
        const kept = raw !== null && tidy ? encode(decode(raw)) : raw;
        if (kept !== null && kept !== raw) localStorage.setItem(key, kept);
      } catch {
        // Storage is off.
      }
      current = { value: decode(raw) };
    }
    return current.value;
  };
  return {
    key,
    read,
    write: (value) => {
      current = { value };
      try {
        const raw = encode(value);
        if (raw === null) localStorage.removeItem(key);
        else localStorage.setItem(key, raw);
      } catch {
        // Storage is off: it lasts as long as the page.
      }
      announce();
    },
    subscribe: (listener) => {
      if (listeners.size === 0) window.addEventListener('storage', onStorage);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) window.removeEventListener('storage', onStorage);
      };
    },
  };
};

const parse = (raw: string | null): unknown => {
  try {
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
};
const listOf = <T>(raw: string | null, read: (item: unknown) => T | null): T[] => {
  const items = parse(raw);
  return Array.isArray(items) ? items.map(read).filter((item): item is T => item !== null) : [];
};

// ---- withdrawn, to shield later ----

export const encodeLater = (moves: PendingMove[]): string | null =>
  moves.length === 0 ? null : `[${moves.map(encodePendingMove).join(',')}]`;
export const decodeLater = (raw: string | null): PendingMove[] =>
  listOf(raw, (item) => decodePendingMove(JSON.stringify(item))).filter(
    ({ landed, recipient }) => landed && recipient !== null,
  );

export const laterStore = makeStore<PendingMove[]>('pp_move_to_v2_later', encodeLater, decodeLater);

/** Puts the withdrawal that arrived aside, so another move can start. */
export const shieldLater = (): void => {
  const move = readPendingMove();
  // One whose shield was sent is still under way.
  if (!move?.landed || !move.recipient || move.shieldTx) return;
  laterStore.write([...laterStore.read().filter(({ published }) => published !== move.published), move]);
  writePendingMove(null);
};

/** Takes it up again. Only when nothing else is under way. */
export const shieldNow = (move: PendingMove): void => {
  if (readPendingMove()) return;
  // Written before it is taken off the list: a page closed in between keeps it, twice at worst.
  writePendingMove(move);
  dropLater(move);
};

export const dropLater = (move: PendingMove): void =>
  laterStore.write(laterStore.read().filter(({ published }) => published !== move.published));

/** Every one at the address of this move. Parts of one deposit share theirs. */
export const dropLaterAt = ({ chainId, recipient }: PendingMove): void =>
  laterStore.write(
    laterStore
      .read()
      .filter((one) => one.chainId !== chainId || one.recipient?.toLowerCase() !== recipient?.toLowerCase()),
  );

// ---- shielded, waiting for approval ----

export type Shielded = {
  chainId: number;
  symbol: MoveSymbol;
  amount: bigint;
  /** Missing: the account of the wallet. Only the kind is written down, so a reload has no address. */
  destination?: { kind: NamedDestination['kind']; address?: Address };
  /** Moved in one step by a relayer: nothing public ties it to this browser, so it is not written down. */
  unsaved?: boolean;
};

export const shieldedAsset = ({ chainId, symbol }: Shielded): MoveAsset => moveAsset(chainId, symbol)!;

export const encodeShielded = (all: Shielded[]): string | null => {
  const written = all.filter(({ unsaved }) => !unsaved);
  return written.length === 0
    ? null
    : JSON.stringify(
        written.map(({ chainId, symbol, amount, destination }) => ({
          chainId,
          symbol,
          amount: amount.toString(),
          destination: destination?.kind,
        })),
      );
};
export const decodeShielded = (raw: string | null): Shielded[] =>
  listOf(raw, (item) => {
    const value = (item ?? {}) as Record<string, unknown>;
    const asset = moveAsset(value.chainId, value.symbol);
    const kind = readSavedKind(value.destination);
    if (!asset || typeof value.amount !== 'string' || !/^\d+$/.test(value.amount)) return null;
    if (value.destination !== undefined && !kind) return null;
    return {
      chainId: asset.chainId,
      symbol: asset.symbol,
      amount: BigInt(value.amount),
      ...(kind ? { destination: { kind } } : {}),
    };
  });

export const shieldedStore = makeStore<Shielded[]>('pp_move_to_v2_shielded', encodeShielded, decodeShielded, true);
export const addShielded = (one: Shielded): void => shieldedStore.write([...shieldedStore.read(), one]);

// ---- how far a round got ----

/** Counts only. Which deposits were picked is not saved, so after a reload they are picked again. */
export type Progress = { done: number; total: number };

export const encodeProgress = (progress: Progress | null): string | null =>
  progress === null ? null : JSON.stringify(progress);
export const decodeProgress = (raw: string | null): Progress | null => {
  const { done, total } = (parse(raw) ?? {}) as { done?: unknown; total?: unknown };
  if (!Number.isInteger(done) || !Number.isInteger(total)) return null;
  const progress = { done, total } as Progress;
  return progress.done >= 0 && progress.total > 1 && progress.done < progress.total ? progress : null;
};

export const progressStore = makeStore<Progress | null>('pp_move_to_v2_round', encodeProgress, decodeProgress);
