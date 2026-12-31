// v1 deposits made inside the Ambire wallet. Its secrets come from the same kind of
// phrase as v1's, in another way (Kohaku's SignatureSecretManager): one EIP-712
// signature per note, by the key at m/28784'/1'/0'. Every byte must stay as there, or
// the deposits are not found. The fixed vectors in
// src/__tests__/ambire.test.ts are Kohaku's own.
//
// Requests nothing.
import {
  getCommitment,
  hashPrecommitment,
  type AccountCommitment,
  type AccountService,
  type Hash,
  type RagequitEvent,
  type Secret,
} from '@0xbow/privacy-pools-core-sdk';
import { poseidon1 } from 'poseidon-lite/poseidon1';
import {
  concat,
  hexToBigInt,
  keccak256,
  parseSignature,
  slice,
  stringToHex,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';

/** Ambire has v1 on Ethereum only. */
export const AMBIRE_CHAIN_ID = 1;

const HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * Ambire numbers a wallet's deposits across all assets and leaves no gap, but a pool
 * that is not read here looks like one. So this many in a row must be missing.
 */
const MISSES = 25;

type Secrets = { nullifier: Secret; secret: Secret };
type NoteSecrets = (deposit: number, note: number) => Promise<Secrets>;

export function ambireNoteSecrets(phrase: string, chainId: number, entrypoint: Address): NoteSecrets {
  const account = mnemonicToAccount(phrase, { path: "m/28784'/1'/0'" as `m/44'/60'/${string}` });
  return async (deposit, note) => {
    const signature = await account.signTypedData({
      domain: {
        name: 'PrivacyPools Keychain',
        version: '1',
        chainId,
        verifyingContract: entrypoint,
        salt: keccak256(stringToHex('privacypools')),
      },
      types: {
        PrivacyPoolNote: [
          { name: 'depositIndex', type: 'uint64' },
          { name: 'secretIndex', type: 'uint64' },
        ],
      },
      primaryType: 'PrivacyPoolNote',
      message: { depositIndex: BigInt(deposit), secretIndex: BigInt(note) },
    });
    const { r, s } = parseSignature(signature);
    const low = hexToBigInt(s) > HALF_N ? N - hexToBigInt(s) : hexToBigInt(s);
    const field = (tag: string): Secret => {
      const digest: Hex = keccak256(
        concat([stringToHex(tag), toHex(BigInt(r), { size: 32 }), toHex(low, { size: 32 })]),
      );
      return hexToBigInt(slice(digest, 0, 31)) as Secret;
    };
    return { nullifier: field('nullifier'), secret: field('salt') };
  };
}

type Mined = { blockNumber: bigint; transactionHash: Hex };

/** One pool's whole public history. */
export type AmbirePool = {
  scope: bigint;
  deposits: readonly (Mined & { commitment: bigint; label: bigint; value: bigint; precommitment: bigint })[];
  withdrawals: readonly (Mined & { withdrawn: bigint; spentNullifier: bigint })[];
  ragequits: readonly (Mined & { ragequitter: string; commitment: bigint; label: bigint; value: bigint })[];
};

/** What the pool publishes when a note is spent. The SDK's own `nullifierHash` is the precommitment, not this. */
export const spentHash = (note: { nullifier: Secret }): bigint => poseidon1([note.nullifier]);

/** By account, then by label: how to make the secrets of a deposit's next note. */
const nextNote = new WeakMap<AccountService, Map<bigint, (note: number) => Promise<Secrets>>>();

/** Adds the deposits `phrase` made inside Ambire to an account that is already read. */
export async function addAmbireDeposits(
  service: AccountService,
  phrase: string,
  entrypoint: Address,
  pools: readonly AmbirePool[],
): Promise<void> {
  const secretsOf = ambireNoteSecrets(phrase, AMBIRE_CHAIN_ID, entrypoint);
  const deposits = new Map(
    pools.flatMap((pool) => pool.deposits.map((deposit) => [deposit.precommitment, { pool, deposit }] as const)),
  );
  const spent = new Map(pools.map((pool) => [pool, new Map(pool.withdrawals.map((w) => [w.spentNullifier, w]))]));
  const next = new Map<bigint, (note: number) => Promise<Secrets>>();
  for (let index = 0, missed = 0; missed < MISSES; index += 1) {
    const first = await secretsOf(index, 0);
    const found = deposits.get(hashPrecommitment(first.nullifier, first.secret));
    if (!found) {
      missed += 1;
      continue;
    }
    missed = 0;
    const { pool, deposit } = found;
    const label = deposit.label as Hash;
    // The commitment is what the pool holds, so it settles whether these secrets open it.
    if (getCommitment(deposit.value, label, first.nullifier, first.secret).hash !== deposit.commitment) continue;
    // Not one of v1's own numbered deposits, so it must not move v1's next number.
    const account = service.addPoolAccount(
      pool.scope as Hash,
      deposit.value,
      first.nullifier,
      first.secret,
      label,
      deposit.blockNumber,
      deposit.transactionHash,
      { isMigrationDerived: true },
    );
    let note: AccountCommitment = account.deposit;
    for (;;) {
      const withdrawal = spent.get(pool)!.get(spentHash(note));
      if (!withdrawal) break;
      const change = await secretsOf(index, account.children.length + 1);
      note = service.addWithdrawalCommitment(
        note,
        note.value - withdrawal.withdrawn,
        change.nullifier,
        change.secret,
        withdrawal.blockNumber,
        withdrawal.transactionHash,
      );
    }
    const exit = pool.ragequits.find((event) => event.label === label);
    if (exit) service.addRagequitToAccount(label, exit as RagequitEvent);
    next.set(label, (number) => secretsOf(index, number));
  }
  nextNote.set(service, next);
}

/** The secrets of the note a withdrawal leaves behind, wherever the deposit was made. */
export async function withdrawalSecrets(service: AccountService, note: AccountCommitment): Promise<Secrets> {
  const own = nextNote.get(service)?.get(note.label);
  if (!own) return service.createWithdrawalSecrets(note);
  const account = [...service.account.poolAccounts.values()].flat().find(({ label }) => label === note.label);
  if (!account) throw new Error('No such deposit');
  return own(account.children.length + 1);
}
