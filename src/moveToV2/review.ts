// The fee and the checks for one deposit, before anything is sent.
import { isAddressEqual, type Address, type PublicClient } from 'viem';
import type { PoolInfo } from '~/config';
import { relayerClient } from '~/utils';
import { fetchPriceWithFallback, type GetQuote } from '~/utils/quotePhases';
import { amountText } from './amount';
import { hasOneStep, MOVE_CHAINS, NATIVE_ASSET, V1_MIGRATOR } from './config';
import { DEPOSIT_GAS, gasReserve, ONE_STEP_GAS, REGISTRATION_GAS } from './deposit';
import { ownQuote, quoteOneStep, type OneStepQuote } from './oneStep';
import { oneTimeReserve } from './oneTime';
import { MoveRefusal } from './refusal';
import { readMoveRoute, requireMinimum } from './route';
import { needsGasText, readWalletFees } from './wallet';
import { afterFee, checkFee } from './withdrawal';
import type { Destination } from './destination';
import type { Ready } from './list';
import type { MoveSession } from './useMoveSession';

export type MoveReview = {
  recipient: Address;
  /** The recipient is an address made for this deposit, and this page shields from it. */
  oneTime: boolean;
  destination: Destination;
  /** What leaves v1. */
  amount: bigint;
  feeBps: bigint;
  received: bigint;
  minimum: bigint;
  /**
   * What the shielding wallet has beyond the gas for the shield, when gas is paid in the asset itself.
   * Negative: gas comes out of what arrives.
   */
  spareGas: bigint | null;
  /** The connected wallet will also pay for the shield, and has too little for its gas. */
  needsGas: boolean;
};

/** A move in one transaction, on Ethereum. */
export type OneStepReview = {
  /** The connected wallet, when it sends the move or owns the v2 account. */
  wallet: Address | null;
  destination: Destination;
  /** What leaves v1. The rest of the deposit stays there. */
  amount: bigint;
  quote: OneStepQuote;
  minimum: bigint;
  /** What the gas will likely cost, when the user's own wallet sends it. Null when a relayer does. */
  ownGasWei: bigint | null;
};

export type AnyReview = MoveReview | OneStepReview;
export const isOneStep = (review: AnyReview): review is OneStepReview => 'quote' in review;
/** What reaches the address, or v2 when there is none. */
export const receivedOf = (review: AnyReview): bigint => (isOneStep(review) ? review.quote.received : review.received);

/** Whether what arrives can be shielded on its own. */
export const isBelowMinimum = ({
  received,
  minimum,
  spareGas,
}: Pick<MoveReview, 'received' | 'minimum' | 'spareGas'>): boolean =>
  (spareGas !== null && spareGas < 0n ? received + spareGas : received) < minimum;

export const quoteParams = ({ chainId, assetAddress }: PoolInfo, amount: bigint) => ({
  chainId,
  amount: amount.toString(),
  asset: assetAddress,
  extraGas: false,
});
export const quoteFrom =
  (relayerUrl: string): GetQuote =>
  (input) =>
    relayerClient.fetchQuote(relayerUrl, input);

/** What a one-time address keeps for its deposit: as much as the script does, and what this chain needs. */
export const readOneTimeReserve = async (client: PublicClient, chainId: number): Promise<bigint> => {
  const [price, fees] = await Promise.all([client.getGasPrice(), readWalletFees(client, chainId)]);
  const [script, chain] = [oneTimeReserve(price), gasReserve(DEPOSIT_GAS, fees.maxFeePerGas, MOVE_CHAINS[chainId])];
  return script > chain ? script : chain;
};

export const reviewMove = async (
  { deposit, asset, pool }: Ready,
  {
    amount,
    recipient,
    destination,
    address,
    relayerUrl,
    session,
    onStep,
  }: {
    amount: bigint;
    recipient: Address | 'one-time';
    destination: Destination;
    /** The connected wallet. */
    address: Address | undefined;
    relayerUrl: string;
    session: MoveSession;
    onStep: (text: string) => void;
  },
): Promise<MoveReview> => {
  const { chainId } = asset;
  const client = session.clientFor(chainId);
  onStep('Checking v2');
  const route = await readMoveRoute(client, asset);
  const oneTime = recipient === 'one-time';
  const to = oneTime ? (await session.openOneTime(chainId, onStep))(chainId, BigInt(deposit.label)).address : recipient;
  const ownWallet = !oneTime && !!address && isAddressEqual(address, to);
  // Opened first: an account that could not receive this is better found out now.
  const missing =
    oneTime || ownWallet || destination.kind !== 'wallet'
      ? await (await session.unlock(chainId, destination, onStep)).missing()
      : [];
  let needsGas = false;
  let spareGas: bigint | null = null;
  if (oneTime) spareGas = -(await readOneTimeReserve(client, chainId));
  else if (ownWallet) {
    const [balance, fees] = await Promise.all([client.getBalance({ address: to }), readWalletFees(client, chainId)]);
    const gas = DEPOSIT_GAS + (missing.length > 0 ? REGISTRATION_GAS : 0n);
    const spare = balance - gasReserve(gas, fees.maxFeePerGas, MOVE_CHAINS[chainId]);
    if (asset.token === null) spareGas = spare;
    else needsGas = spare < 0n;
  }
  onStep('Getting the fee');
  const { price } = await fetchPriceWithFallback(
    quoteFrom(relayerUrl),
    quoteParams(pool, amount),
    to,
    relayerUrl,
  ).catch(() => {
    throw new MoveRefusal('Could not get a fee from the relayer. Nothing was sent. Try again.');
  });
  const feeBps = checkFee(price.feeBPS);
  const received = afterFee(amount, feeBps);
  requireMinimum(received, route.minimum, asset);
  const review = {
    recipient: to,
    oneTime,
    destination,
    amount,
    feeBps,
    received,
    minimum: route.minimum,
    spareGas,
    needsGas,
  };
  // This page is the only one that shields from it, so there is no topping it up by hand.
  if (oneTime && isBelowMinimum(review)) {
    throw new MoveRefusal(`After gas this is below the ${amountText(route.minimum, asset)} v2 minimum.`);
  }
  return review;
};

/** How a one-step move is sent. */
export type SentBy = 'relayer' | 'own';

/** The v2 account is ready and the contract is there by now: the page saw to both. */
export const reviewOneStep = async (
  { asset }: Ready,
  {
    amount,
    by,
    destination,
    address,
    session,
    onStep,
  }: {
    amount: bigint;
    by: SentBy;
    destination: Destination;
    address: Address | undefined;
    session: MoveSession;
    onStep: (text: string) => void;
  },
): Promise<OneStepReview> => {
  if (!hasOneStep(asset)) throw new MoveRefusal('This one moves in two steps.');
  const { chainId, token } = asset;
  const wallet = by === 'own' || destination.kind === 'wallet' ? (address ?? null) : null;
  if (!wallet && (by === 'own' || destination.kind === 'wallet')) throw new MoveRefusal('Connect a wallet first.');
  const client = session.clientFor(chainId);
  onStep('Checking v2');
  const route = await readMoveRoute(client, asset);
  onStep(by === 'relayer' ? 'Getting the fee' : 'Getting the gas price');
  const quote =
    by === 'relayer' ? await quoteOneStep(token ?? NATIVE_ASSET, amount, V1_MIGRATOR) : ownQuote(amount, wallet!);
  requireMinimum(quote.received, route.minimum, asset);
  let ownGasWei: bigint | null = null;
  if (by === 'own') {
    const [fees, balance] = await Promise.all([
      readWalletFees(client, chainId),
      client.getBalance({ address: wallet! }),
    ]).catch(() => {
      throw new MoveRefusal('Could not read the gas price. Try again.');
    });
    const most = gasReserve(ONE_STEP_GAS, fees.maxFeePerGas, MOVE_CHAINS[chainId]);
    if (balance < most) throw new MoveRefusal(needsGasText(most));
    // Half of the headroom over the base fee: what it will likely be, not the most it can be.
    ownGasWei = (ONE_STEP_GAS * (fees.maxFeePerGas + fees.maxPriorityFeePerGas)) / 2n;
  }
  return { wallet, destination, amount, quote, minimum: route.minimum, ownGasWei };
};
