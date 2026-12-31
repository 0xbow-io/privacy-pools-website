// An address of its own for each deposit, made from a wallet signature. The v1 migration script makes
// the same ones: the typed data, the derivation and the refusals below are its own, byte for byte, so
// either can pick up what the other left. A test holds the two together.
//
// Keys live in the returned function only. Nothing here is stored, logged or sent.
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  bytesToHex,
  getAddress,
  hexToBytes,
  isAddressEqual,
  keccak256,
  numberToHex,
  recoverTypedDataAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { MOVE_CHAINS, type MoveAsset } from './config';
import { MoveRefusal } from './refusal';
import type { WalletTx } from './deposit';

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export const oneTimeTypedData = (owner: Address) =>
  ({
    domain: { name: 'Privacy Pools V1 to V2', version: '1' },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
      ],
      MigrationKey: [
        { name: 'purpose', type: 'string' },
        { name: 'account', type: 'bytes32' },
      ],
    },
    primaryType: 'MigrationKey',
    message: {
      purpose: 'Derive the one-time addresses that move my V1 deposits into V2',
      account: keccak256(owner),
    },
  }) as const;

const EIP7702_DELEGATION = /^0xef0100[0-9a-f]{40}$/i;

/** Refuses a wallet that has code of its own: its signature is not made by one key. */
export const requirePlainWallet = async (client: Pick<PublicClient, 'getCode'>, owner: Address): Promise<void> => {
  const code = await client.getCode({ address: owner }).catch(() => {
    throw new MoveRefusal('Could not check your wallet. Try again.');
  });
  if (code && code !== '0x' && !EIP7702_DELEGATION.test(code)) {
    throw new MoveRefusal('Smart wallets cannot make one-time addresses. Type an address instead.');
  }
};

export type OneTimeAccounts = (chainId: number, label: bigint) => PrivateKeyAccount;

/** Two signatures of the same message, because a wallet that signs differently would lose the way back. */
export const openOneTimeAccounts = async (
  wallet: Address,
  [first, second]: readonly [Hex, Hex],
): Promise<OneTimeAccounts> => {
  const owner = getAddress(wallet);
  if (first.toLowerCase() !== second.toLowerCase()) {
    throw new MoveRefusal('This wallet signs differently each time. Type an address instead.');
  }
  const bytes = hexToBytes(first);
  const signer =
    bytes.length === 65
      ? await recoverTypedDataAddress({ ...oneTimeTypedData(owner), signature: first }).catch(() => undefined)
      : undefined;
  if (!signer || !isAddressEqual(signer, owner)) {
    throw new MoveRefusal('This wallet cannot make one-time addresses. Type an address instead.');
  }
  const secret = bytes.slice(0, 32);
  return (chainId, label) => {
    const info = new TextEncoder().encode(`privacy-pools/v1-to-v2:${chainId}:${label}`);
    const okm = hkdf(sha256, secret, hexToBytes(owner), info, 48);
    const key = (BigInt(bytesToHex(okm)) % (SECP256K1_N - 1n)) + 1n;
    return privateKeyToAccount(numberToHex(key, { size: 32 }));
  };
};

/** The key of a saved address. Only the address is saved, so every deposit of the account is tried. */
export const findOneTimeAccount = (
  accounts: OneTimeAccounts,
  chainId: number,
  labels: Iterable<bigint>,
  address: Address,
): PrivateKeyAccount | null => {
  for (const label of labels) {
    const account = accounts(chainId, label);
    if (isAddressEqual(account.address, address)) return account;
  }
  return null;
};

/** A token would need gas sent there first, in withdrawals of its own. */
export const hasOneTime = ({ token }: Pick<MoveAsset, 'token'>): boolean => token === null;

/** The script counts on this much for a deposit, at twice the gas price. */
const RESERVED_GAS = 1_900_000n;
export const oneTimeReserve = (gasPrice: bigint): bigint => gasPrice * 2n * RESERVED_GAS;

/** Pays for gas with what the deposit leaves at the address, which is all there is. */
export const oneTimeFees = (
  { balance, value, estimate, price }: { balance: bigint; value: bigint; estimate: bigint; price: bigint },
  /** The chain has no base fee, so the tip is the whole price. */
  tipOnly: boolean,
) => {
  const gas = (estimate * 115n) / 100n;
  const affordable = balance > value ? (balance - value) / gas : 0n;
  if (affordable < price) throw new MoveRefusal('The one-time address needs more gas right now. Try again later.');
  const maxFeePerGas = affordable < price * 2n ? affordable : price * 2n;
  const tip = tipOnly ? price : price / 10n;
  return { gas, maxFeePerGas, maxPriorityFeePerGas: tip < maxFeePerGas ? tip : maxFeePerGas };
};

/** What a node says when it already has the transaction, or may have it: nothing was refused. */
const MAYBE_SENT = /already known|known transaction|already imported|already exists|nonce too low|time(d)? ?out/i;
/** Transaction rejected, invalid input, invalid params: the codes nodes use for one they do not take. */
const REFUSED_CODES = [-32000, -32003, -32010, -32602];

/** Whether the node itself turned the transaction down. No answer, or an unclear one, is not that. */
export const isNodeRefusal = (error: unknown): boolean => {
  let refused = false;
  let next = error;
  for (let depth = 0; next && typeof next === 'object' && depth < 10; depth += 1) {
    const { code, message, details, cause } = next as Record<string, unknown>;
    if (MAYBE_SENT.test(`${String(message ?? '')} ${String(details ?? '')}`)) return false;
    if (REFUSED_CODES.includes(code as number)) refused = true;
    next = cause;
  }
  return refused;
};

/** Told the hash before the transaction goes out, and null when the node refused it. */
type Keep = (hash: Hex | null) => void;
type Fees = { gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };

/** Signed here, so its hash is known before anyone else has it. */
const send = async (
  client: PublicClient,
  chainId: number,
  account: PrivateKeyAccount,
  tx: WalletTx,
  fees: Fees,
  keep: Keep = () => {},
): Promise<Hex> => {
  const { address } = account;
  const [nonce, next] = await Promise.all([
    client.getTransactionCount({ address, blockTag: 'latest' }),
    client.getTransactionCount({ address, blockTag: 'pending' }),
  ]);
  if (next > nonce) throw new MoveRefusal('Sent, but not confirmed yet. Wait a minute, then try again.');
  const serializedTransaction = await account.signTransaction({ chainId, type: 'eip1559', nonce, ...tx, ...fees });
  const hash = keccak256(serializedTransaction);
  keep(hash);
  try {
    await client.sendRawTransaction({ serializedTransaction });
  } catch (error) {
    // Without a clear no it may be on its way, and the chain decides.
    if (isNodeRefusal(error)) {
      keep(null);
      throw new MoveRefusal('The network refused this. Nothing was sent. Try again.');
    }
  }
  return hash;
};

const isTipOnly = (chainId: number): boolean => MOVE_CHAINS[chainId].walletPriced !== undefined;

export const sendFromOneTime = async (
  client: PublicClient,
  chainId: number,
  account: PrivateKeyAccount,
  tx: WalletTx,
  keep: Keep,
): Promise<Hex> => {
  const [estimate, balance, price] = await Promise.all([
    client.estimateGas({ account: account.address, ...tx }),
    client.getBalance({ address: account.address }),
    client.getGasPrice(),
  ]);
  const fees = oneTimeFees({ balance, value: tx.value, estimate, price }, isTipOnly(chainId));
  return send(client, chainId, account, tx, fees, keep);
};

/** Other chains also charge for Ethereum data, on top of the gas. */
const L1_DATA_FEE = 10n ** 13n;

/** Sends what the address holds, minus the gas, to the wallet that made it. */
export const returnFromOneTime = async (
  client: PublicClient,
  chainId: number,
  account: PrivateKeyAccount,
  to: Address,
): Promise<Hex> => {
  const [estimate, balance, price] = await Promise.all([
    // One wei, only to learn the gas. An empty address cannot send even that.
    client.estimateGas({ account: account.address, to, value: 1n }).catch(() => null),
    client.getBalance({ address: account.address }),
    client.getGasPrice(),
  ]);
  const short = () => new MoveRefusal('Not enough is left there to pay for sending it.');
  if (balance <= 1n) throw short();
  if (estimate === null) throw new MoveRefusal('Could not read the gas. Nothing was sent. Try again.');
  const gas = (estimate * 6n) / 5n;
  const reserve = gas * price * 2n + (chainId === 1 ? 0n : L1_DATA_FEE);
  if (balance <= reserve) throw short();
  const value = balance - reserve;
  const fees = oneTimeFees({ balance, value, estimate, price }, isTipOnly(chainId));
  return send(client, chainId, account, { to, data: '0x', value }, { ...fees, gas });
};
