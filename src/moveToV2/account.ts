// The v2 account, opened inside this page with the v2 SDK. The SDK and its proving files load the
// first time an account is opened, so no other page carries them. Keys live in the returned object
// only: nothing here is stored, logged or sent.
import {
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  parseAbi,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { DEPOSIT_PROVING_FILES, moveAssetsOn, NATIVE_ASSET, V2_ASP_URL, V2_CONTRACTS, type MoveAsset } from './config';
import {
  checkPlainDeposit,
  checkPreparedDeposit,
  depositSignals,
  plainValue,
  sizeDeposit,
  type WalletTx,
} from './deposit';
import { v2AddressHash } from './derivation';
import { localReads } from './reads';
import { MoveRefusal } from './refusal';
import { missingKeys, requireReceiver, type AccountKeys } from './registration';
import type { V1Key } from './v1Key';
import type { PendingNote } from '@0xbow/privacy-pools-v2-sdk';

const SIGNED_REGISTRATION_ABI = parseAbi([
  'function setAuthPolicyWithSig(address account, uint256 authDigest, uint256 nullifyingKeyHash, uint256 deadline, bytes signature)',
]);

const loadSdk = () => import('@0xbow/privacy-pools-v2-sdk');

const fetchProvingFile = async ({ path, sha256 }: { path: string; sha256: string }): Promise<Uint8Array> => {
  const response = await fetch(path);
  if (!response.ok) throw new Error('A proving file could not be loaded');
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== sha256) throw new Error('A proving file is not the expected one');
  return new Uint8Array(bytes);
};

/** Only the deposit circuit. This page never spends from v2. */
const circuitArtifacts = () => {
  const load = (file: { path: string; sha256: string }) => (circuit: string) =>
    circuit === 'deposit' ? fetchProvingFile(file) : Promise.reject(new Error('Not available here'));
  return {
    getWasm: load(DEPOSIT_PROVING_FILES.wasm),
    getProvingKey: load(DEPOSIT_PROVING_FILES.zkey),
    getVerificationKey: load(DEPOSIT_PROVING_FILES.vkey),
  };
};

/** The public key v2 deposits are encrypted to for its reviewers. The same answer for everyone. */
const getASPPublicKey = async (): Promise<Hex> => {
  const response = await fetch(`${V2_ASP_URL}/public-key`);
  const key = response.ok ? ((await response.json()) as { publicKey?: unknown }).publicKey : undefined;
  if (typeof key !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new MoveRefusal('Could not reach v2. Nothing was sent. Try again in a minute.');
  }
  return key as Hex;
};

/** A part of the SDK this page has no use for. Anything that reaches for it fails. */
const unused = <T extends object>(methods: Partial<NoInfer<T>> = {}): T =>
  new Proxy(methods, {
    get: (target, key) => {
      if (key in target) return target[key as keyof typeof target];
      // Not a promise, and not a function to anything that only looks.
      if (key === 'then' || typeof key === 'symbol') return undefined;
      return () => Promise.reject(new Error('Not available here'));
    },
  }) as T;

/** The same keys on every chain. What it reads and prepares is for `chainId`, the client's chain. */
export const openV2Account = async ({
  chainId,
  client,
  owner,
  signature,
}: {
  chainId: number;
  client: PublicClient;
  owner: Address;
  signature: Hex;
}) => {
  const sdk = await loadSdk();
  const cryptoService = new sdk.CryptoService();
  const hashService = await sdk.PoseidonHashService.create();
  const merkleService = new sdk.MerkleService({ hashService });
  const noteComputationService = new sdk.NoteComputationService({ hashService, cryptoService });
  const keystoreManager = sdk.KeystoreManager.fromSignature(
    { signature, signerAddress: owner, addressHash: v2AddressHash(owner), revocableKeyIndex: '0x0' },
    { cryptoService },
  );
  const witnessPreparationService = new sdk.WitnessPreparationService({
    hashService,
    merkleService,
    noteComputationService,
  });
  const proofService = new sdk.ProofService({
    circuitArtifacts: circuitArtifacts(),
    groth16Prover: new sdk.Groth16Prover(),
  });
  // The SDK brings its own viem. It only calls this client's read methods.
  const rpcInteractor = new sdk.ViemRPCInteractor({ publicClient: localReads(client, chainId, owner) as never });
  const keystore = sdk.createEvmKeystoreInteractor({ rpcInteractor, contractAddress: V2_CONTRACTS.keystore });
  const session = sdk.createEvmPoolSession({
    ownerAddress: owner,
    chainId,
    cryptoService,
    merkleService,
    noteComputationService,
    witnessPreparationService,
    proofService,
    hashService,
    noteManager: new sdk.NoteManager({}),
    keystoreManager,
    rpcInteractor,
    entrypointInteractor: sdk.createEvmEntrypointInteractor({
      rpcInteractor,
      contractAddress: V2_CONTRACTS.entrypoint,
    }),
    poolVaultInteractor: sdk.createEvmPoolVaultInteractor({ rpcInteractor, contractAddress: V2_CONTRACTS.poolVault }),
    keystoreInteractor: keystore,
    aspClient: unused({ getASPPublicKey }),
    aspDataProvider: unused(),
    relayerInteractor: unused({ getRelayers: async () => [] }),
    yieldDeployments: moveAssetsOn(chainId).flatMap(({ symbol, vault, token, decimals }) =>
      vault
        ? {
            ppUSDC: vault.share,
            ppUSDCDecimals: 18,
            ppRouter: vault.router,
            underlying: vault.underlying,
            underlyingDecimals: decimals,
            underlyingSymbol: symbol,
            nativeMode: token === null,
          }
        : [],
    ),
  });
  return { chainId, owner: getAddress(owner), keystoreManager, keystore, session, notes: noteComputationService };
};

export type V2Account = Awaited<ReturnType<typeof openV2Account>>;

const DIFFERENT_KEYS =
  'This wallet already has a v2 account that opens another way, for example with a passkey. Use v2 for this one.';

const DIFFERENT_V1_KEY = 'The address of your v1 phrase already has a v2 account that opens another way. Pick another.';

const unreadable = () => new MoveRefusal('Could not check the v2 account. Nothing was sent. Try again.');

const registeredKeys = async (account: V2Account, owner: Address): Promise<AccountKeys> => {
  const [nullifying, viewing] = await Promise.all([
    account.keystore.getNullifyingKeyHash(owner),
    account.keystore.getViewingKey(owner),
  ]).catch(() => {
    throw unreadable();
  });
  return { nullifying: BigInt(nullifying), viewing: BigInt(viewing) };
};

const prepareRegistration = async (account: V2Account) => {
  const prepared = await account.session.prepareRegisterKeystore().catch(() => {
    throw unreadable();
  });
  const own: AccountKeys = {
    nullifying: BigInt(prepared.nullifyingKeyHash),
    viewing: BigInt(account.keystoreManager.getViewingKeyPair().publicKey),
  };
  return { prepared, own };
};

/**
 * The transactions that still have to run before this wallet's account can receive, none when it is
 * ready. An account with other keys is refused here.
 */
export const missingRegistration = async (account: V2Account): Promise<WalletTx[]> => {
  const [{ prepared, own }, registered] = await Promise.all([
    prepareRegistration(account),
    registeredKeys(account, account.owner),
  ]);
  const needs = missingKeys(registered, own, { text: DIFFERENT_KEYS, openV2: true });
  const missing = [
    ...(needs.nullifying ? [prepared.keystoreCalldata] : []),
    ...(needs.viewing ? [prepared.viewingKeyCalldata] : []),
  ];
  return missing.map((tx) => {
    if (!tx || !isAddressEqual(tx.to as Address, V2_CONTRACTS.keystore) || BigInt(tx.value ?? 0) !== 0n) {
      throw unreadable();
    }
    return { to: V2_CONTRACTS.keystore, data: tx.data as Hex, value: 0n };
  });
};

/** How long a signed registration can be sent for. Long enough for a computer clock that is hours off. */
const SIGNED_FOR_S = 24n * 60n * 60n;

/** The registration of the key's own account, signed here, for any wallet to send. */
export const signedRegistration = async (account: V2Account, key: V1Key, now: bigint): Promise<WalletTx> => {
  const typedData = account.session.buildSetAuthPolicyTypedData(toHex(now + SIGNED_FOR_S));
  const { domain, message } = typedData;
  if (
    !isAddressEqual(key.address, account.owner) ||
    !isAddressEqual(message.account as Address, account.owner) ||
    !isAddressEqual(domain.verifyingContract as Address, V2_CONTRACTS.keystore) ||
    Number(domain.chainId) !== account.chainId
  ) {
    throw unreadable();
  }
  const signature = await key.signTypedData(typedData as Parameters<V1Key['signTypedData']>[0]);
  const { authDigest, nullifyingKeyHash, deadline } = message;
  const data = encodeFunctionData({
    abi: SIGNED_REGISTRATION_ABI,
    functionName: 'setAuthPolicyWithSig',
    args: [account.owner, BigInt(authDigest), BigInt(nullifyingKeyHash), BigInt(deadline), signature],
  });
  return { to: V2_CONTRACTS.keystore, data, value: 0n };
};

/**
 * The same for the account of the v1 phrase, whose key sends nothing itself. The contract takes a
 * viewing key from its owner only, and the owner does not need one to find its own deposits, so a
 * missing one is fine.
 */
export const missingSignedRegistration = async (account: V2Account, key: V1Key): Promise<WalletTx[]> => {
  const [{ own }, registered] = await Promise.all([
    prepareRegistration(account),
    registeredKeys(account, account.owner),
  ]);
  if (!missingKeys(registered, own, { text: DIFFERENT_V1_KEY, openV2: false }).nullifying) return [];
  return [await signedRegistration(account, key, BigInt(Math.floor(Date.now() / 1000)))];
};

/** Refuses an address that could not open what it is sent. `account` only does the reading. */
export const requireRegistered = async (account: V2Account, receiver: Address): Promise<void> =>
  requireReceiver(await registeredKeys(account, receiver));

/**
 * Works the commitment out again from the address that must own the note, and refuses a proof of any
 * other one.
 */
export const checkOwner = (
  { notes }: Pick<V2Account, 'notes'>,
  tx: WalletTx,
  { noteSecret, label }: Pick<PendingNote, 'noteSecret' | 'label'>,
  { owner, held, value }: { owner: Address; held: Address; value: bigint },
): void => {
  const [commitment, asset, amount] = depositSignals(tx);
  const expected = notes.computeFullCommitment({
    noteAddressHash: notes.computeNoteAddressHash(owner, noteSecret),
    tokenId: held,
    value: toHex(value),
    label,
  });
  if (commitment !== BigInt(expected) || asset !== BigInt(held) || amount !== value) {
    throw new MoveRefusal('The prepared deposit is not for the account you picked. Nothing was sent. Try again.');
  }
};

type SizedDeposit = { amount: bigint; available: bigint; vettingFeeBps: bigint };

/**
 * Proves a deposit of `amount` and returns the one transaction that makes it. It belongs to
 * `account`, or to `receiver` when there is one.
 */
export const prepareV2Deposit = async (
  account: V2Account,
  asset: MoveAsset,
  { amount, available, vettingFeeBps }: SizedDeposit,
  receiver?: Address,
): Promise<{ tx: WalletTx; spendCap: bigint; needed: bigint }> => {
  const { chainId, token, vault } = asset;
  if (account.chainId !== chainId) throw new Error('The v2 account is open on another chain');
  const owner = receiver ?? account.owner;
  const discoveryData = receiver && { evmAddress: receiver };
  if (!vault) {
    const value = plainValue(amount < available ? amount : available, vettingFeeBps);
    const params = { tokenId: NATIVE_ASSET, value: toHex(value) };
    const { depositTx, pendingNote } = discoveryData
      ? await account.session.prepareDepositFor({ ...params, discoveryData })
      : await account.session.prepareDeposit(params);
    const tx = checkPlainDeposit(depositTx, { amount, value });
    checkOwner(account, tx, pendingNote, { owner, held: NATIVE_ASSET, value });
    return { tx, spendCap: tx.value, needed: tx.value };
  }
  const { share, router } = vault;
  const target = account.session.yieldFor(share);
  if (!target || !isAddressEqual(target.deployment.ppRouter as Address, router)) {
    throw new Error('No v2 deposit route');
  }
  const { shares, spendCap } = sizeDeposit({
    amount,
    available,
    previewShares: await target.token.previewDeposit(amount),
    vettingFeeBps,
  });
  const params = { value: shares, maxUnderlyingIn: spendCap };
  const prepared = discoveryData
    ? await target.deposit.prepareYieldDepositFor({ ...params, discoveryData })
    : await target.deposit.prepareYieldDeposit(params);
  const tx = checkPreparedDeposit(prepared, { router, spendCap, native: token === null });
  checkOwner(account, tx, prepared.pendingNote, { owner, held: share, value: shares });
  return { tx, spendCap, needed: prepared.underlyingNeeded };
};
