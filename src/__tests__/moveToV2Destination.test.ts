/** @jest-environment node */
import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  parseAbi,
  recoverTypedDataAddress,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import {
  checkOwner,
  missingSignedRegistration,
  openV2Account,
  prepareV2Deposit,
  requireRegistered,
  signedRegistration,
  type V2Account,
} from '~/moveToV2/account';
import { MOVE_ASSETS, V2_CONTRACTS } from '~/moveToV2/config';
import { NOTE, PROOF, ROUTER_ABI, type WalletTx } from '~/moveToV2/deposit';
import { sameDestination } from '~/moveToV2/destination';
import { decodePendingMove, destinationOf, encodePendingMove, type PendingMove } from '~/moveToV2/pending';
import { MoveRefusal } from '~/moveToV2/refusal';
import { missingKeys, requireReceiver } from '~/moveToV2/registration';
import { isTargetFor, openTarget } from '~/moveToV2/target';
import { accountKeyOf, encodeAccountKey, signWithV1Key, v1KeyAccount } from '~/moveToV2/v1Key';
import fixture from './fixtures/v2AccountKeys.json';

const PHRASE = 'test test test test test test test test test test test junk';
const K = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const BOB = fixture.accounts[1].address as Address;
const [KEYS] = fixture.accounts;
const ZERO = `0x${'0'.repeat(64)}`;

/** Nothing is registered. */
const client = {
  readContract: async ({ functionName }: { functionName: string }) => (/viewing/i.test(functionName) ? ZERO : 0n),
} as unknown as PublicClient;

/** The same account, with these keys on chain. */
const registered = (account: V2Account, nullifying: bigint, viewing: bigint): V2Account => ({
  ...account,
  keystore: {
    getNullifyingKeyHash: async () => toHex(nullifying),
    getViewingKey: async () => toHex(viewing),
  } as unknown as V2Account['keystore'],
});

let mine: V2Account;
beforeAll(async () => {
  const key = v1KeyAccount(PHRASE);
  mine = await openV2Account({ chainId: 1, client, owner: key.address, signature: await signWithV1Key(key) });
});

describe('the v2 account of the v1 phrase', () => {
  it('is the first address of the phrase', () => {
    expect(v1KeyAccount(PHRASE).address).toBe(K);
    expect(v1KeyAccount(`  ${PHRASE.replace(/ /g, '  ')}\n`).address).toBe(K);
  });

  it('opens with the signature a wallet with that key would give', async () => {
    expect(await signWithV1Key(v1KeyAccount(PHRASE))).toBe(KEYS.signature);
    expect(mine.owner).toBe(K);
    expect(mine.keystoreManager.getViewingKeyPair().publicKey).toBe(KEYS.viewingKey);
  });

  it('has an account key the v2 app reads', async () => {
    const key = await accountKeyOf(PHRASE);
    // The v2 app's own order of fields, byte for byte.
    expect(Buffer.from(key, 'base64').toString()).toBe(
      `{"kind":"ppv2-account-key","v":1,"address":"${K}","signature":"${KEYS.signature}"}`,
    );
    expect(encodeAccountKey({ address: K, signature: KEYS.signature as Hex })).toBe(key);
  });

  it('is refused when another v1 account is open', async () => {
    const open = (phrase: string | null, address: Address) =>
      openTarget({
        chainId: 1,
        client,
        destination: { kind: 'v1-key', address },
        wallet: BOB,
        phrase,
        signWithWallet: () => Promise.reject(new Error('The wallet is not asked')),
      });
    await expect(open(null, K)).rejects.toThrow(MoveRefusal);
    await expect(open(PHRASE, BOB)).rejects.toThrow(MoveRefusal);
    const target = await open(PHRASE, K);
    expect(target.wallet).toBeNull();
    expect(isTargetFor(target, 1, { kind: 'v1-key', address: K }, undefined)).toBe(true);
    expect(isTargetFor(target, 10, { kind: 'v1-key', address: K }, undefined)).toBe(false);
    expect(isTargetFor(target, 1, { kind: 'address', address: K }, undefined)).toBe(false);
  });
});

describe('registering it from another wallet', () => {
  const ABI = parseAbi([
    'function setAuthPolicyWithSig(address account, uint256 authDigest, uint256 nullifyingKeyHash, uint256 deadline, bytes signature)',
  ]);
  const types = {
    SetAuthPolicy: [
      { name: 'account', type: 'address' },
      { name: 'authDigest', type: 'uint256' },
      { name: 'nullifyingKeyHash', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  } as const;

  it('is signed by the phrase, for the keystore of that chain only', async () => {
    const tx = await signedRegistration(mine, v1KeyAccount(PHRASE), 1_000n);
    expect(tx.to).toBe(V2_CONTRACTS.keystore);
    expect(tx.value).toBe(0n);
    const [account, authDigest, nullifyingKeyHash, deadline, signature] = decodeFunctionData({
      abi: ABI,
      data: tx.data,
    }).args;
    expect(account).toBe(K);
    expect(deadline).toBe(87_400n);
    const signer = (chainId: number) =>
      recoverTypedDataAddress({
        domain: { name: 'PrivacyPoolsKeystore', version: '1', chainId, verifyingContract: V2_CONTRACTS.keystore },
        types,
        primaryType: 'SetAuthPolicy',
        message: { account, authDigest, nullifyingKeyHash, deadline },
        signature,
      });
    expect(await signer(1)).toBe(K);
    expect(await signer(10)).not.toBe(K);
    await expect(signedRegistration(mine, mnemonicToAccount(PHRASE, { addressIndex: 1 }), 1_000n)).rejects.toThrow(
      MoveRefusal,
    );
  });

  it('needs the nullifying key only, and refuses any other key', async () => {
    const key = v1KeyAccount(PHRASE);
    const own = BigInt((await mine.session.prepareRegisterKeystore()).nullifyingKeyHash);
    const viewing = BigInt(mine.keystoreManager.getViewingKeyPair().publicKey);
    const missing = (nullifyingKey: bigint, viewingKey: bigint) =>
      missingSignedRegistration(registered(mine, nullifyingKey, viewingKey), key);
    expect(await missing(0n, 0n)).toHaveLength(1);
    expect(await missing(own, 0n)).toHaveLength(0);
    expect(await missing(own, viewing)).toHaveLength(0);
    await expect(missing(own + 1n, 0n)).rejects.toThrow(MoveRefusal);
    await expect(missing(own, viewing + 1n)).rejects.toThrow(MoveRefusal);
    await expect(missing(0n, viewing + 1n)).rejects.toThrow(MoveRefusal);
  });

  it('says which keys are missing', () => {
    const own = { nullifying: 1n, viewing: 2n };
    const text = { text: 'other', openV2: true };
    expect(missingKeys({ nullifying: 0n, viewing: 0n }, own, text)).toEqual({ nullifying: true, viewing: true });
    expect(missingKeys({ nullifying: 1n, viewing: 0n }, own, text)).toEqual({ nullifying: false, viewing: true });
    expect(() => missingKeys({ nullifying: 2n, viewing: 0n }, own, text)).toThrow('other');
  });
});

describe('a deposit for another account', () => {
  it('needs both keys of that account', async () => {
    expect(() => requireReceiver({ nullifying: 1n, viewing: 1n })).not.toThrow();
    for (const keys of [
      { nullifying: 0n, viewing: 1n },
      { nullifying: 1n, viewing: 0n },
    ]) {
      expect(() => requireReceiver(keys)).toThrow(MoveRefusal);
    }
    await expect(requireRegistered(registered(mine, 1n, 1n), BOB)).resolves.toBeUndefined();
    await expect(requireRegistered(registered(mine, 1n, 0n), BOB)).rejects.toThrow(MoveRefusal);
  });

  const asset = MOVE_ASSETS.USDC;
  const { share, router } = asset.vault;
  const zero = [0n, 0n] as const;
  const secret = toHex(11n) as never;
  const label = toHex(12n) as never;
  const noteOf = (owner: Address, value: bigint) =>
    BigInt(
      mine.notes.computeFullCommitment({
        noteAddressHash: mine.notes.computeNoteAddressHash(owner, secret),
        tokenId: share,
        value: toHex(value),
        label,
      }),
    );
  const depositTx = (owner: Address, value: bigint, cap: bigint): WalletTx => ({
    to: router,
    data: encodeFunctionData({
      abi: ROUTER_ABI,
      functionName: 'depositExactShares',
      args: [
        { pA: zero, pB: [zero, zero], pC: zero, pubSignals: [noteOf(owner, value), BigInt(share), value, 0n] },
        { hint: `0x${'0'.repeat(64)}`, data: '0x' },
        '0x',
        cap,
      ],
    }),
    value: 0n,
  });

  it('is refused when its note belongs to anybody else', () => {
    const check = (tx: WalletTx, owner: Address, value = 50n) =>
      checkOwner(mine, tx, { noteSecret: secret, label }, { owner, held: share, value });
    const tx = depositTx(BOB, 50n, 100n);
    expect(() => check(tx, BOB)).not.toThrow();
    expect(() => check(tx, K)).toThrow(MoveRefusal);
    expect(() => check(tx, BOB, 51n)).toThrow(MoveRefusal);
  });

  it('reads the owner from a deposit straight to v2 as well', () => {
    const { data } = depositTx(BOB, 50n, 100n);
    const [proof, note, aspCiphertext] = decodeFunctionData({ abi: ROUTER_ABI, data }).args;
    const abi = [
      {
        type: 'function',
        name: 'deposit',
        inputs: [PROOF, NOTE, { name: 'aspCiphertext', type: 'bytes' }],
        outputs: [],
        stateMutability: 'payable',
      },
    ] as const;
    const tx = { to: V2_CONTRACTS.entrypoint, data: encodeFunctionData({ abi, args: [proof, note, aspCiphertext] }) };
    const check = (owner: Address) =>
      checkOwner(mine, { ...tx, value: 0n }, { noteSecret: secret, label }, { owner, held: share, value: 50n });
    expect(() => check(BOB)).not.toThrow();
    expect(() => check(K)).toThrow(MoveRefusal);
  });

  it('goes to the router, for the address the user picked', async () => {
    const asked = jest.fn();
    /** An account whose SDK makes the deposit for `owner`, whoever was asked for. */
    const accountThatPays = (owner: Address): V2Account => ({
      ...mine,
      session: {
        yieldFor: () => ({
          deployment: { ppRouter: router },
          token: { previewDeposit: async (amount: bigint) => amount },
          deposit: {
            prepareYieldDepositFor: async (params: { value: bigint; maxUnderlyingIn: bigint }) => {
              asked(params);
              return {
                depositTx: depositTx(owner, params.value, params.maxUnderlyingIn),
                underlyingNeeded: params.maxUnderlyingIn,
                pendingNote: { noteSecret: secret, label },
              };
            },
          },
        }),
      } as unknown as V2Account['session'],
    });
    const sizes = { amount: 1_000n, available: 1_000n, vettingFeeBps: 0n };
    const { tx, spendCap } = await prepareV2Deposit(accountThatPays(BOB), asset, sizes, BOB);
    expect(tx.to).toBe(router);
    expect(spendCap).toBe(1_000n);
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ discoveryData: { evmAddress: BOB } }));
    await expect(prepareV2Deposit(accountThatPays(K), asset, sizes, BOB)).rejects.toThrow(MoveRefusal);
  });
});

describe('the saved destination', () => {
  const move: PendingMove = {
    chainId: 1,
    symbol: 'USDC',
    received: 5n,
    recipient: BOB,
    published: 7n,
    fromBlock: 100n,
    startedAt: 1,
    landed: true,
  };
  const raw = (destination: unknown) => JSON.stringify({ ...JSON.parse(encodePendingMove(move)), destination });

  it('survives a reload, as a kind and an address', () => {
    for (const kind of ['address', 'v1-key'] as const) {
      const saved = encodePendingMove({ ...move, destination: { kind, address: K } });
      expect(JSON.parse(saved).destination).toEqual({ kind, address: K });
      expect(destinationOf(decodePendingMove(saved)!)).toEqual({ kind, address: K });
    }
  });

  it('survives a reload of a move in one transaction, sent by the wallet', () => {
    const destination = { kind: 'v1-key', address: K } as const;
    const saved = encodePendingMove({ ...move, recipient: null, sender: BOB, landed: false, destination });
    const read = decodePendingMove(saved)!;
    expect([read.recipient, read.sender, destinationOf(read)]).toEqual([null, BOB, destination]);
  });

  it('is the wallet in records from before there was a choice', () => {
    expect(encodePendingMove(move)).not.toContain('destination');
    expect(destinationOf(decodePendingMove(encodePendingMove(move))!)).toEqual({ kind: 'wallet' });
  });

  it('never turns into the wallet when it cannot be read', () => {
    for (const bad of [null, 'v1-key', {}, { kind: 'address' }, { kind: 'other', address: K }, { kind: 'wallet' }]) {
      expect(decodePendingMove(raw(bad))).toBeNull();
    }
    expect(decodePendingMove(raw({ kind: 'address', address: '0x1' }))).toBeNull();
    expect(decodePendingMove(raw({ kind: 'address', address: `0x${'0'.repeat(40)}` }))).toBeNull();
  });

  it('is the same whatever the casing', () => {
    const lower = K.toLowerCase() as Address;
    expect(sameDestination({ kind: 'address', address: K }, { kind: 'address', address: lower })).toBe(true);
    expect(sameDestination({ kind: 'address', address: K }, { kind: 'v1-key', address: K })).toBe(false);
    expect(sameDestination({ kind: 'wallet' }, { kind: 'address', address: getAddress(K) })).toBe(false);
  });
});
