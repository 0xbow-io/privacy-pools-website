/** A refusal whose message is written for the user. `openV2` adds a link to do it on v2 instead. */
export class MoveRefusal extends Error {
  constructor(
    message: string,
    readonly openV2 = false,
  ) {
    super(message);
    this.name = 'MoveRefusal';
  }
}

const chain = (error: unknown): { code?: unknown; name?: unknown; message?: unknown }[] => {
  const out: { code?: unknown; name?: unknown; message?: unknown }[] = [];
  let next = error;
  while (next && typeof next === 'object' && out.length < 10) {
    out.push(next as (typeof out)[number]);
    next = (next as { cause?: unknown }).cause;
  }
  return out;
};

export const isUserRejection = (error: unknown): boolean =>
  chain(error).some(
    ({ code, name, message }) =>
      code === 4001 ||
      name === 'UserRejectedRequestError' ||
      /user (rejected|denied|cancell?ed)|rejected by user|request rejected/i.test(String(message ?? '')),
  );

/** Only our own words reach the screen. Wallet and network errors can quote addresses and calldata. */
export const moveErrorText = (error: unknown, fallback: string): string => {
  if (error instanceof MoveRefusal) return error.message;
  if (isUserRejection(error)) return 'Cancelled in your wallet.';
  return fallback;
};
