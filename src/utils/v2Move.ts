// "Move to v2": withdraw a v1 deposit and shield it on v2, inside this site (src/moveToV2).
import { v1MoveAsset } from '~/moveToV2/config';
import { V2_APP_URL } from './v2Link';

/** Off by default. */
export const V2_MOVE_ENABLED = process.env.NEXT_PUBLIC_V2_MOVE === 'true';

/** The same move on v2, for wallets this site cannot serve. A plain link: nothing goes with it. */
export const V2_MOVE_URL = `${V2_APP_URL}/move-from-v1`;

const RETURN_KEY = 'pp_move_to_v2_return';
/** A sign-in given up on must not send a later one to the move page. */
const RETURN_LIMIT_MS = 10 * 60_000;

/** Signing in ends on the home page. Said before leaving the move page for it, this brings the user back. */
export const returnToMoveAfterSignIn = (): void => {
  try {
    sessionStorage.setItem(RETURN_KEY, String(Date.now()));
  } catch {
    // Storage is off: the header link leads back too.
  }
};

/** Whether to go back to the move page. Asked once. */
export const takeReturnToMove = (): boolean => {
  if (!V2_MOVE_ENABLED) return false;
  try {
    const asked = Date.now() - Number(sessionStorage.getItem(RETURN_KEY) ?? 0) < RETURN_LIMIT_MS;
    sessionStorage.removeItem(RETURN_KEY);
    return asked;
  } catch {
    return false;
  }
};

/** What v2 takes today. `asset` is v1's name for it. */
export const isMovablePool = (chainId: number, asset: string | undefined): boolean =>
  V2_MOVE_ENABLED && v1MoveAsset(chainId, asset) !== null;
