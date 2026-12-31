// The v2 account of a wallet, and which wallets may use it from here.
//
// The typed data below is the v2 app's own, byte for byte: every field is hashed into the
// signature the keys come from. Change nothing here unless v2 changes it too.
import { keccak256, toBytes, toHex, type Address, type Hex } from 'viem';

/** `APP_IDENTIFIER` in the v2 SDK. A test holds the two together. */
export const V2_APP_IDENTIFIER = 'TODO-privacy-pools-v2';

const PURPOSE =
  'This signature is used to deterministically derive application-specific secrets from your master seed. It is not a transaction and will not cost any gas.';

export const v2AddressHash = (address: Address): Hex => keccak256(toBytes(address));

export const v2AccountTypedData = (address: Address) =>
  ({
    domain: {
      name: 'Standardized Secret Derivation',
      version: '1',
      verifyingContract: '0x0000000000000000000000000000000000000000',
      salt: keccak256(toHex(V2_APP_IDENTIFIER)),
    },
    types: {
      SecretDerivation: [
        { name: 'purpose', type: 'string' },
        { name: 'addressHash', type: 'bytes32' },
      ],
    },
    primaryType: 'SecretDerivation',
    message: { purpose: PURPOSE, addressHash: v2AddressHash(address) },
  }) as const;

/** An EIP-7702 delegation (0xef0100…) still signs with the wallet's own key. Any other code does not. */
export const isContractWallet = (code: string | null | undefined): boolean =>
  !!code && code !== '0x' && !code.toLowerCase().startsWith('0xef0100');

type ConnectorLike = { id?: string; getProvider?: () => Promise<unknown> };

/**
 * MetaMask and Rabby always give the same signature for the same message. Any other wallet has to
 * show it by signing twice: one that does not would open a different, empty account each time.
 * A name or an `isMetaMask` flag is not enough, other wallets carry them.
 */
export const signsDeterministically = async (connector: ConnectorLike | undefined): Promise<boolean> => {
  const id = connector?.id?.toLowerCase();
  if (id === 'io.metamask' || id === 'io.rabby') return true;
  try {
    const provider = (await connector?.getProvider?.()) as { isRabby?: unknown } | undefined;
    return provider?.isRabby === true;
  } catch {
    return false;
  }
};
