// How the one-transaction contract gets on chain when it is not there yet.
//
// It goes through the standard CREATE2 factory with a fixed salt, so its address is a hash of its
// code and arguments. Any code found there is the right code, whoever deployed it.
import { concat, encodeAbiParameters, getAddress, getContractAddress, isAddressEqual, zeroHash, type Hex } from 'viem';
import { V1_ENTRYPOINT, V1_MIGRATOR, V2_CONTRACTS } from './config';
import { MoveRefusal } from './refusal';
import type { WalletTx } from './deposit';

export const CREATE2_FACTORY = getAddress('0x4e59b44847b379578588920cA78FbF26c0B4956C');

/** The call that deploys it. Refuses code that would land at any address but ours. */
export const migratorDeployment = (creationCode: Hex): WalletTx => {
  const bytecode = concat([
    creationCode,
    encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [V1_ENTRYPOINT, V2_CONTRACTS.poolVault]),
  ]);
  const address = getContractAddress({ opcode: 'CREATE2', from: CREATE2_FACTORY, salt: zeroHash, bytecode });
  if (!isAddressEqual(address, V1_MIGRATOR)) {
    throw new MoveRefusal('The contract does not match. Nothing was deployed. Move in two steps instead.');
  }
  return { to: CREATE2_FACTORY, data: concat([zeroHash, bytecode]), value: 0n };
};

export const loadMigratorDeployment = async (): Promise<WalletTx> =>
  migratorDeployment((await import('./migratorCode')).V1_MIGRATOR_CREATION_CODE);
