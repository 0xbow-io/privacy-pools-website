// The v2 account made from the v1 recovery phrase.
//
// Everything here is as secret as the phrase. It is made when it is needed, from the phrase v1
// already holds in memory, and it is never stored, logged or sent.
import { mnemonicToAccount } from 'viem/accounts';
import { verifyAndSanitizeSeedPhrase } from '~/utils/seedPhrase';
import { v2AccountTypedData } from './derivation';
import type { Address, Hex } from 'viem';

/** The phrase's first address, m/44'/60'/0'/0/0. The v2 app derives the same one. */
export const v1KeyAccount = (phrase: string) => mnemonicToAccount(verifyAndSanitizeSeedPhrase(phrase));

export type V1Key = ReturnType<typeof v1KeyAccount>;

/** What a wallet would sign to open its v2 account. The same every time. */
export const signWithV1Key = (key: V1Key): Promise<Hex> => key.signTypedData(v2AccountTypedData(key.address));

/** The v2 app's account key, in its own format: what signs in without a wallet. */
export const encodeAccountKey = ({ address, signature }: { address: Address; signature: Hex }): string =>
  btoa(JSON.stringify({ kind: 'ppv2-account-key', v: 1, address, signature }));

export const accountKeyOf = async (phrase: string): Promise<string> => {
  const key = v1KeyAccount(phrase);
  return encodeAccountKey({ address: key.address, signature: await signWithV1Key(key) });
};
