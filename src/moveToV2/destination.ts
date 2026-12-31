// Which v2 account a move goes to. Picked before anything is quoted.
import { isAddress, isAddressEqual, zeroAddress, type Address } from 'viem';

/**
 * 'wallet' is the v2 account of the wallet that shields. 'address' is any other v2 account, which
 * only its owner can open. 'v1-key' is the v2 account of the v1 recovery phrase's own address.
 */
export type NamedDestination = { kind: 'address' | 'v1-key'; address: Address };
export type Destination = { kind: 'wallet' } | NamedDestination;

export const MY_WALLET: Destination = { kind: 'wallet' };

export const sameDestination = (a: Destination, b: Destination): boolean => {
  if (a.kind === 'wallet' || b.kind === 'wallet') return a.kind === b.kind;
  return a.kind === b.kind && isAddressEqual(a.address, b.address);
};

export const isUsableAddress = (value: string): value is Address =>
  isAddress(value) && !isAddressEqual(value, zeroAddress);

const readKind = (kind: unknown): NamedDestination['kind'] | undefined =>
  kind === 'address' || kind === 'v1-key' ? kind : undefined;

/** From a saved record. Undefined when it is not one of ours, never 'wallet' in its place. */
export const readNamedDestination = (value: unknown): NamedDestination | undefined => {
  const { kind, address } = (value ?? {}) as { kind?: unknown; address?: unknown };
  const known = readKind(kind);
  return known && typeof address === 'string' && isUsableAddress(address) ? { kind: known, address } : undefined;
};

/** Which kind it was, from a record that no longer says which account. Older ones still name it. */
export const readSavedKind = (value: unknown): NamedDestination['kind'] | undefined =>
  readKind(value) ?? readKind((value as { kind?: unknown } | null | undefined)?.kind);
