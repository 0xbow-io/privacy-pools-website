// The v2 account a move goes to, opened: what it still needs, and how to make its deposit. The rest
// of the move does not care which kind it is.
import { isAddressEqual, type Address, type Hex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  missingRegistration,
  missingSignedRegistration,
  openV2Account,
  prepareV2Deposit,
  requireRegistered,
} from './account';
import { REGISTRATION_GAS, type WalletTx } from './deposit';
import { v2AccountTypedData } from './derivation';
import { sameDestination, type Destination } from './destination';
import { MoveRefusal } from './refusal';
import { signWithV1Key, v1KeyAccount } from './v1Key';
import type { MoveAsset } from './config';

type Sizes = Parameters<typeof prepareV2Deposit>[2];

export type Target = {
  chainId: number;
  destination: Destination;
  /** Who sends the shield, when the account is that wallet's own. */
  wallet: Address | null;
  /** The transactions to send before it can receive. Throws when it never could. */
  missing: () => Promise<WalletTx[]>;
  /** When the gas of one of those cannot be estimated. */
  registrationGas: bigint;
  prepare: (asset: MoveAsset, sizes: Sizes) => ReturnType<typeof prepareV2Deposit>;
};

/** Whether an open one can be used again. A wallet's own account only by that wallet. */
export const isTargetFor = (
  target: Target,
  chainId: number,
  destination: Destination,
  wallet: Address | undefined,
): boolean =>
  target.chainId === chainId &&
  sameDestination(target.destination, destination) &&
  (target.wallet === null || (!!wallet && isAddressEqual(target.wallet, wallet)));

export const openTarget = async ({
  chainId,
  client,
  destination,
  wallet,
  phrase,
  signWithWallet,
}: {
  chainId: number;
  client: PublicClient;
  destination: Destination;
  wallet: Address | undefined;
  /** The v1 recovery phrase, while its account is open. */
  phrase: string | null;
  signWithWallet: (wallet: Address) => Promise<Hex>;
}): Promise<Target> => {
  if (destination.kind === 'wallet') {
    if (!wallet) throw new MoveRefusal('Connect a wallet first.');
    const signature = await signWithWallet(wallet);
    const account = await openV2Account({ chainId, client, owner: wallet, signature });
    return {
      chainId,
      destination,
      wallet,
      missing: () => missingRegistration(account),
      registrationGas: REGISTRATION_GAS / 2n,
      prepare: (asset, sizes) => prepareV2Deposit(account, asset, sizes),
    };
  }

  if (destination.kind === 'v1-key') {
    const key = phrase === null ? null : v1KeyAccount(phrase);
    // After a reload somebody may have signed in to another v1 account.
    if (!key || !isAddressEqual(key.address, destination.address)) {
      throw new MoveRefusal('Sign in to the v1 account this move started from, then continue.');
    }
    const account = await openV2Account({ chainId, client, owner: key.address, signature: await signWithV1Key(key) });
    return {
      chainId,
      destination,
      wallet: null,
      missing: () => missingSignedRegistration(account, key),
      registrationGas: REGISTRATION_GAS,
      prepare: (asset, sizes) => prepareV2Deposit(account, asset, sizes),
    };
  }

  // A deposit for somebody else needs a session, not one of the user's: this key is used once and dropped.
  const passing = privateKeyToAccount(generatePrivateKey());
  const signature = await passing.signTypedData(v2AccountTypedData(passing.address));
  const account = await openV2Account({ chainId, client, owner: passing.address, signature });
  const receiver = destination.address;
  return {
    chainId,
    destination,
    wallet: null,
    missing: async () => {
      await requireRegistered(account, receiver);
      return [];
    },
    registrationGas: 0n,
    prepare: async (asset, sizes) => {
      await requireRegistered(account, receiver);
      return prepareV2Deposit(account, asset, sizes, receiver);
    },
  };
};
