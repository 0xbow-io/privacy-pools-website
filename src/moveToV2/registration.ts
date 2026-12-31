// The rules on the keys a v2 account has registered. The contract takes an account's keys once and
// for good, so a deposit made with any others could not be spent.
import { MoveRefusal } from './refusal';

/** Zero when there is none. */
export type AccountKeys = { nullifying: bigint; viewing: bigint };

export type MissingKeys = { nullifying: boolean; viewing: boolean };

/** Which of our keys are not registered yet. An account with any other key is refused. */
export const missingKeys = (
  registered: AccountKeys,
  own: AccountKeys,
  different: { text: string; openV2: boolean },
): MissingKeys => {
  const isOther = (key: bigint, ours: bigint) => key !== 0n && key !== ours;
  if (isOther(registered.nullifying, own.nullifying) || isOther(registered.viewing, own.viewing)) {
    throw new MoveRefusal(different.text, different.openV2);
  }
  return { nullifying: registered.nullifying === 0n, viewing: registered.viewing === 0n };
};

/** Somebody else's account has to be complete: nobody here could finish it. */
export const requireReceiver = (registered: AccountKeys): void => {
  if (registered.nullifying === 0n || registered.viewing === 0n) {
    throw new MoveRefusal(
      'This address has no v2 account on this network yet. Set it up in v2 first. A new one can take a minute to show.',
    );
  }
};
