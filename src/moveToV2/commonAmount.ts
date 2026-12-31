// Whether other v1 deposits have the same amount. Counted in the list of all of a pool's deposits,
// the same for everyone. It asks nobody anything.

/** With fewer other deposits than this of the same amount, that amount stands out. */
export const COMMON_FROM = 5;

/** Every approved deposit of a v1 pool, by `minimumKey`. */
export type Amounts = Record<string, string[]>;

/** `instead` is the largest common amount this deposit could move, if there is one. */
export type RareAmount = { instead: bigint | null };

/** Null when the amount is common, and while the list is not known. */
export const rareAmount = (
  amounts: string[] | undefined,
  { balance, amount, minimum }: { balance: bigint; amount: bigint; minimum: bigint | undefined },
): RareAmount | null => {
  if (!amounts?.length || amount <= 0n || !amounts.every((one) => /^\d+$/.test(one))) return null;
  const counts = new Map<string, number>();
  for (const one of amounts) counts.set(one, (counts.get(one) ?? 0) + 1);
  // A whole deposit is in the list itself, and does not hide itself.
  const others = (value: bigint) => (counts.get(value.toString()) ?? 0) - (value === balance ? 1 : 0);
  if (others(amount) >= COMMON_FROM) return null;
  // Twice the minimum, so there is room for the fee.
  const least = 2n * (minimum ?? 0n);
  let instead: bigint | null = null;
  for (const text of counts.keys()) {
    const value = BigInt(text);
    if (others(value) < COMMON_FROM) continue;
    // Neither what moves nor what stays may be too small to shield.
    const fits = value > 0n && value <= balance && value >= least && (value === balance || balance - value >= least);
    if (fits && (instead === null || value > instead)) instead = value;
  }
  return { instead };
};
