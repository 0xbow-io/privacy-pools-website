// The move in one transaction: the v1 withdrawal pays the migrator contract, which makes the v2
// deposit in the same call. What the deposit does not use goes to whoever `feeRecipient` is.
//
// The contract puts no limit on that and does not check the router, and the relayer's quote is not
// signed. So all of it is settled here, before the v1 proof binds it: the migrator and the router
// come from our config, and the fee is capped on the quote and on the deposit really built.
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  isAddress,
  isAddressEqual,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { RelayerRequestError } from '~/utils/relayerClient';
import { MAX_RELAY_FEE_BPS, MOVE_CHAIN_ID, ONE_STEP_RELAYER_URL } from './config';
import { NOTE, PROOF, ROUTER_ABI, type WalletTx } from './deposit';
import { MoveRefusal } from './refusal';

export type OneStepQuote = { fee: bigint; received: bigint; feeRecipient: Address };

/** The relayer does not do this, or not for this deposit. Another try will not help. */
export class OneStepUnavailable extends MoveRefusal {
  constructor() {
    super('The relayer cannot do this right now.');
    this.name = 'OneStepUnavailable';
  }
}

const maxFee = (amount: bigint): bigint => (amount * MAX_RELAY_FEE_BPS) / 10_000n;

const isAnyAddress = (value: unknown): value is Address =>
  typeof value === 'string' && isAddress(value, { strict: false });

/** `migrator` is our own address for the contract. A quote for another one is refused. */
export const readOneStepQuote = (body: unknown, amount: bigint, migrator: Address): OneStepQuote => {
  const quote = body as { migrator?: unknown; feeRecipient?: unknown; feeAmount?: unknown } | null;
  if (
    !isAnyAddress(quote?.migrator) ||
    !isAnyAddress(quote.feeRecipient) ||
    typeof quote.feeAmount !== 'string' ||
    !/^\d+$/.test(quote.feeAmount) ||
    isAddressEqual(quote.feeRecipient, zeroAddress) ||
    isAddressEqual(quote.feeRecipient, migrator)
  ) {
    throw new MoveRefusal('The relayer gave no usable fee. Try again.');
  }
  if (!isAddressEqual(quote.migrator, migrator)) throw new OneStepUnavailable();
  const fee = BigInt(quote.feeAmount);
  if (fee > maxFee(amount)) {
    throw new MoveRefusal('The relayer fee is above 10%. Nothing was sent. Try again later.');
  }
  return { fee, received: amount - fee, feeRecipient: quote.feeRecipient };
};

/**
 * Sent from the user's own wallet there is no fee. The deposit is sized on 10 ppm less than the
 * amount, because the rate can move for hours before a wallet's transaction lands. What is not
 * needed comes back to the wallet in the same transaction.
 */
export const ownQuote = (amount: bigint, sender: Address): OneStepQuote => ({
  fee: 0n,
  received: amount - amount / 100_000n,
  feeRecipient: sender,
});

/** Price movement and rounding between the quote and the deposit built on it. */
const feeSlack = (amount: bigint): bigint => amount / 10_000n + 10n;

/** Refuses a deposit that would leave more than the fee on screen, or less. */
export const checkOneStepFee = (amount: bigint, used: bigint, quote: OneStepQuote): void => {
  const left = amount - used;
  if (left < quote.fee || left > quote.fee + feeSlack(amount) || left > maxFee(amount)) {
    throw new MoveRefusal('The prepared deposit does not match the fee. Nothing was sent. Try again.');
  }
};

/** IV1Migrator.MigrationData. */
export const MIGRATION_DATA = [
  {
    type: 'tuple',
    components: [
      { name: 'router', type: 'address' },
      { ...PROOF, name: 'depositProof' },
      NOTE,
      { name: 'aspCiphertext', type: 'bytes' },
      { name: 'feeRecipient', type: 'address' },
    ],
  },
] as const;

export type OneStepWithdrawal = { processooor: Address; data: Hex };

/** The v1 withdrawal that makes `deposit`, which `checkPreparedDeposit` already tied to our router. */
export const oneStepWithdrawal = (deposit: WalletTx, migrator: Address, feeRecipient: Address): OneStepWithdrawal => {
  const [depositProof, noteData, aspCiphertext] = decodeFunctionData({ abi: ROUTER_ABI, data: deposit.data }).args;
  return {
    processooor: migrator,
    data: encodeAbiParameters(MIGRATION_DATA, [
      { router: deposit.to, depositProof, noteData, aspCiphertext, feeRecipient },
    ]),
  };
};

type SnarkProof = { proof: { pi_a: unknown[]; pi_b: unknown[][]; pi_c: unknown[] }; publicSignals: unknown[] };
type Pair = readonly [bigint, bigint];

/** A snarkjs proof as Solidity takes it: each pair of pi_b is the other way round. */
export const toCalldataProof = ({ proof: { pi_a: a, pi_b: b, pi_c: c }, publicSignals }: SnarkProof) => {
  if (publicSignals.length !== 8) throw new Error('Not a v1 withdrawal proof');
  const pair = (x: unknown, y: unknown): Pair => [BigInt(x as string), BigInt(y as string)];
  return {
    pA: pair(a[0], a[1]),
    pB: [pair(b[0][1], b[0][0]), pair(b[1][1], b[1][0])] as const,
    pC: pair(c[0], c[1]),
    pubSignals: publicSignals.map((signal) => BigInt(signal as string)) as unknown as readonly [
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
    ],
  };
};
type CalldataProof = ReturnType<typeof toCalldataProof>;

const MIGRATE_ABI = parseAbi([
  'function migrate((address processooor, bytes data) withdrawal, (uint256[2] pA, uint256[2][2] pB, uint256[2] pC, uint256[8] pubSignals) proof, uint256 scope, uint256 minFee) returns (uint256 fee)',
]);

/** The call the user's own wallet sends. The contract does not check who calls it. */
export const migrateTx = (withdrawal: OneStepWithdrawal, proof: CalldataProof, scope: bigint): WalletTx => ({
  to: withdrawal.processooor,
  // No minimum: the proof already fixes what is left over, and it is the sender's.
  data: encodeFunctionData({ abi: MIGRATE_ABI, functionName: 'migrate', args: [withdrawal, proof, scope, 0n] }),
  value: 0n,
});

/** A relayer that never answers must not hold the page. Sending takes longer: it may wait for the chain. */
const ANSWER_WITHIN_MS = { quote: 30_000, relay: 120_000 };

const post = (path: keyof typeof ANSWER_WITHIN_MS, body: object): Promise<Response> =>
  fetch(`${ONE_STEP_RELAYER_URL}/v1/${path}/evm/${MOVE_CHAIN_ID}/v1-migration`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(ANSWER_WITHIN_MS[path]),
    body: JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)),
  });

export const quoteOneStep = async (asset: Address, amount: bigint, migrator: Address): Promise<OneStepQuote> => {
  const response = await post('quote', { asset, amount }).catch(() => null);
  // 404 before the relayer knows the route, 501 or 400 while it has no contract configured, and 400
  // when the fee would take the whole deposit.
  if (response && [400, 404, 501].includes(response.status)) throw new OneStepUnavailable();
  if (!response?.ok) throw new MoveRefusal('Could not get a fee from the relayer. Nothing was sent. Try again.');
  return readOneStepQuote(await response.json().catch(() => null), amount, migrator);
};

/**
 * How much less may arrive than was reviewed: 0.2%, and never more than half the reviewed fee. The fee
 * follows the gas price, so it always moves a little.
 */
export const isWorseQuote = (next: OneStepQuote, reviewed: OneStepQuote): boolean => {
  const [share, half] = [(reviewed.received * 2n) / 1000n, reviewed.fee / 2n];
  return next.received < reviewed.received - (share < half ? share : half);
};

/** Throws `RelayerRequestError` on an answer other than yes: `isClearRefusal` tells which it was. */
export const relayOneStep = async (
  withdrawal: OneStepWithdrawal,
  proof: CalldataProof,
  scope: bigint,
): Promise<{ success: boolean }> => {
  const response = await post('relay', { withdrawal, proof, scope });
  if (!response.ok) throw new RelayerRequestError(`Relay refused: ${response.status}`, response.status, '');
  return { success: true };
};
