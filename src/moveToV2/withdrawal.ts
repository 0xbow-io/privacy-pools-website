// The v1 half: a relayed withdrawal of the whole deposit to an address, with v1's own code.
import { decodeAbiParameters, isAddressEqual, parseAbi, type Address, type PublicClient } from 'viem';
import type { FeeCommitment } from '~/types';
import { RelayerRequestError } from '~/utils/relayerClient';
import { MAX_RELAY_FEE_BPS } from './config';
import { MoveRefusal } from './refusal';

/** What the address receives. The entrypoint rounds the fee down. */
export const afterFee = (amount: bigint, feeBps: bigint): bigint => amount - (amount * feeBps) / 10_000n;

export const checkFee = (feeBps: number): bigint => {
  if (!Number.isInteger(feeBps) || feeBps < 0) throw new MoveRefusal('The relayer gave no usable fee. Try again.');
  if (BigInt(feeBps) > MAX_RELAY_FEE_BPS) {
    throw new MoveRefusal('The relayer fee is above 10%. Nothing was sent. Try again later.');
  }
  return BigInt(feeBps);
};

/** Refuses a signed quote that pays another address or takes more than the fee on screen. */
export const checkCommitment = (commitment: FeeCommitment, recipient: Address, feeBps: bigint): FeeCommitment => {
  const wrong = new MoveRefusal('The relayer answered with a different quote. Nothing was sent. Try again.');
  let to: Address;
  let signedFee: bigint;
  try {
    [to, , signedFee] = decodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
      commitment.withdrawalData as `0x${string}`,
    );
  } catch {
    throw wrong;
  }
  if (!isAddressEqual(to, recipient) || signedFee > feeBps || signedFee > MAX_RELAY_FEE_BPS) throw wrong;
  return commitment;
};

/**
 * True only when the relayer clearly said no. A dropped connection or a server error may come after
 * it sent the transaction, and then the chain decides.
 */
export const isClearRefusal = (outcome: { success: boolean } | Error): boolean =>
  outcome instanceof Error
    ? outcome instanceof RelayerRequestError && outcome.status >= 400 && outcome.status < 500
    : outcome.success === false;

const ENTRYPOINT_ABI = parseAbi(['function latestRoot() view returns (uint256)']);

export const readApprovalRoot = (client: PublicClient, entrypoint: Address): Promise<bigint> =>
  client.readContract({ address: entrypoint, abi: ENTRYPOINT_ABI, functionName: 'latestRoot' });
