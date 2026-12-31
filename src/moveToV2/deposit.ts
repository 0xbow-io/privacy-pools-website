// The arithmetic and the checks around a v2 deposit. Pure. The rules are the v2 app's own.
import { decodeFunctionData, encodeAbiParameters, type Address, type Hex } from 'viem';
import { NATIVE_ASSET, V2_CONTRACTS, type MoveChain } from './config';
import { MoveRefusal } from './refusal';

/** Interest can move the rate between the quote and the block: 1 ppm covers about 17 minutes. */
const RATE_HEADROOM_PPM = 1n;
/** The vault supplies this many extra units on every deposit. */
const ROUNDING_UNITS = 2n;

/**
 * How many shares to ask for, and the most the deposit may take. The amount shown to the user is the
 * budget. When the wallet cannot cover the headroom on top, the shares give way, never the budget.
 */
export const sizeDeposit = ({
  amount,
  available,
  previewShares,
  vettingFeeBps,
}: {
  amount: bigint;
  available: bigint;
  /** The vault's own answer for `amount`. */
  previewShares: bigint;
  vettingFeeBps: bigint;
}): { shares: bigint; spendCap: bigint } => {
  if (amount <= 0n || previewShares <= 0n || vettingFeeBps < 0n) throw new MoveRefusal('There is nothing to shield.');
  const drift = (amount * RATE_HEADROOM_PPM + 999_999n) / 1_000_000n;
  const headroom = ROUNDING_UNITS + (drift > 0n ? drift : 1n);
  const netOfFee = (shares: bigint) => (shares * 10_000n) / (10_000n + vettingFeeBps);
  if (amount + headroom <= available) return { shares: netOfFee(previewShares), spendCap: amount + headroom };
  const budget = amount <= available ? amount : available;
  const shares = budget > headroom ? netOfFee((previewShares * (budget - headroom)) / amount) : 0n;
  if (shares <= 0n) throw new MoveRefusal('There is nothing to shield.');
  return { shares, spendCap: budget };
};

export const PROOF = {
  name: 'proof',
  type: 'tuple',
  components: [
    { name: 'pA', type: 'uint256[2]' },
    { name: 'pB', type: 'uint256[2][2]' },
    { name: 'pC', type: 'uint256[2]' },
    { name: 'pubSignals', type: 'uint256[4]' },
  ],
} as const;
export const NOTE = {
  name: 'noteData',
  type: 'tuple',
  components: [
    { name: 'hint', type: 'bytes32' },
    { name: 'data', type: 'bytes' },
  ],
} as const;
export const ROUTER_ABI = [
  {
    type: 'function',
    name: 'depositExactShares',
    inputs: [PROOF, NOTE, { name: 'aspCiphertext', type: 'bytes' }, { name: 'maxUnderlyingIn', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'depositExactSharesNative',
    inputs: [PROOF, NOTE, { name: 'aspCiphertext', type: 'bytes' }],
    outputs: [{ type: 'uint256' }],
    stateMutability: 'payable',
  },
] as const;

export type WalletTx = { to: Address; data: Hex; value: bigint };

const refuse = () => {
  throw new MoveRefusal('The prepared deposit does not match what you reviewed. Nothing was sent. Try again.');
};

/** Refuses a prepared deposit that goes anywhere else, or may take more, than what was reviewed. */
export const checkPreparedDeposit = (
  prepared: { depositTx: { to: string; data: string; value?: string | bigint }; underlyingNeeded: bigint },
  { router, spendCap, native }: { router: Address; spendCap: bigint; native: boolean },
): WalletTx => {
  const { to, data } = prepared.depositTx;
  const value = BigInt(prepared.depositTx.value ?? 0);
  if (to.toLowerCase() !== router.toLowerCase()) refuse();
  if (prepared.underlyingNeeded > spendCap) refuse();
  let call: ReturnType<typeof decodeFunctionData<typeof ROUTER_ABI>> | undefined;
  try {
    call = decodeFunctionData({ abi: ROUTER_ABI, data: data as Hex });
  } catch {
    refuse();
  }
  if (native) {
    // The value is the limit. The router sends back what it does not use.
    if (call?.functionName !== 'depositExactSharesNative' || value !== spendCap) refuse();
  } else if (call?.functionName !== 'depositExactShares' || call.args[3] !== spendCap || value !== 0n) refuse();
  return { to: router, data: data as Hex, value };
};

const ENTRYPOINT_ABI = [
  {
    type: 'function',
    name: 'deposit',
    inputs: [PROOF, NOTE, { name: 'aspCiphertext', type: 'bytes' }],
    outputs: [],
    stateMutability: 'payable',
  },
] as const;

/** What goes into the pool out of `amount`, when v2 holds the coin as it is and takes its fee on top. */
export const plainValue = (amount: bigint, vettingFeeBps: bigint): bigint => {
  const value = amount > 0n && vettingFeeBps >= 0n ? (amount * 10_000n) / (10_000n + vettingFeeBps) : 0n;
  if (value <= 0n) throw new MoveRefusal('There is nothing to shield.');
  return value;
};

/** The same for a deposit of a chain's own coin with no router: it goes to v2 itself. */
export const checkPlainDeposit = (
  depositTx: { to: string; data: string; value?: string | bigint },
  { amount, value }: { amount: bigint; value: bigint },
): WalletTx => {
  const sent = BigInt(depositTx.value ?? 0);
  if (depositTx.to.toLowerCase() !== V2_CONTRACTS.entrypoint.toLowerCase()) refuse();
  if (sent < value || sent > amount) refuse();
  let signals: readonly bigint[] = [];
  try {
    signals = decodeFunctionData({ abi: ENTRYPOINT_ABI, data: depositTx.data as Hex }).args[0].pubSignals;
  } catch {
    refuse();
  }
  // The note's commitment, its asset, its amount, and a hash of the rest.
  if (signals[1] !== BigInt(NATIVE_ASSET) || signals[2] !== value) refuse();
  return { to: V2_CONTRACTS.entrypoint, data: depositTx.data as Hex, value: sent };
};

/** What a prepared deposit proves: the note's commitment, its asset, its amount, and a hash of the rest. */
export const depositSignals = (tx: WalletTx): readonly bigint[] =>
  decodeFunctionData({ abi: [...ROUTER_ABI, ...ENTRYPOINT_ABI], data: tx.data }).args[0].pubSignals;

/** The rate moved past the headroom while the proof was built or the wallet waited. */
export const isExpiredQuote = (error: unknown): boolean => {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /PPRouter_SlippageExceeded|ERC20InsufficientAllowance|exceeds allowance|insufficient allowance|is below the quoted underlyingNeeded/i.test(
    text,
  );
};

// ---- gas ----

/** Gas for a deposit through the router. Real ones used 0.97M to 1.61M. */
export const DEPOSIT_GAS = 1_650_000n;
/** Gas for the whole move in one transaction. Moves used up to 1.6M on a fork. */
export const ONE_STEP_GAS = 1_800_000n;
/** Gas for the two transactions that create a v2 account. */
export const REGISTRATION_GAS = 400_000n;

export const withGasHeadroom = (gas: bigint): bigint => (gas * 12n) / 10n;

const larger = (a: bigint, b: bigint): bigint => (a > b ? a : b);

export const walletFees = (
  baseFee: bigint,
  suggestedTip: bigint,
  { minTip, walletPriced = 0n }: Pick<MoveChain, 'minTip' | 'walletPriced'>,
) => {
  const maxPriorityFeePerGas = larger(suggestedTip, minTip);
  return { maxPriorityFeePerGas, maxFeePerGas: larger(2n * baseFee + maxPriorityFeePerGas, walletPriced) };
};

/** What stays in the wallet for the gas still to pay, with room for a few blocks of rising fees. */
export const gasReserve = (gas: bigint, maxFeePerGas: bigint, { minReserve }: Pick<MoveChain, 'minReserve'>): bigint =>
  larger((withGasHeadroom(gas) * maxFeePerGas * 5n) / 4n, minReserve);

export type ShieldPlan = { amount: bigint; available: bigint; keptForGas: bigint };

/** How much of what arrived can be shielded now, from the wallet's live balances. */
export const planShield = ({
  received,
  native,
  tokenBalance,
  gasBalance,
  gasCoin,
  reserve,
}: {
  received: bigint;
  native: boolean;
  tokenBalance: bigint;
  /** Of the chain's own coin. */
  gasBalance: bigint;
  gasCoin: MoveChain['gasCoin'];
  reserve: bigint;
}): ShieldPlan => {
  if (native) {
    const available = gasBalance > reserve ? gasBalance - reserve : 0n;
    if (available === 0n) throw new MoveRefusal(`This wallet needs more ${gasCoin} for gas.`);
    const amount = received < available ? received : available;
    return { amount, available, keptForGas: received - amount };
  }
  if (tokenBalance === 0n) throw new MoveRefusal('This wallet no longer holds the withdrawn amount.');
  if (gasBalance < reserve) throw new MoveRefusal(`This wallet needs ${gasCoin} for gas. Add some, then continue.`);
  return { amount: received < tokenBalance ? received : tokenBalance, available: tokenBalance, keptForGas: 0n };
};

/** The data a v1 withdrawal carries: who is paid, who relays, and the fee. */
export const relayDataOf = (recipient: Address, feeRecipient: Address, feeBps: bigint): Hex =>
  encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
    [recipient, feeRecipient, feeBps],
  );
