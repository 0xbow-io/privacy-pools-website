/** @jest-environment node */
import { describe, expect, it, jest } from '@jest/globals';
import {
  encodeAbiParameters,
  encodeFunctionData,
  hashTypedData,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { chainData } from '~/config/chainData';
import { amountText } from '~/moveToV2/amount';
import {
  DEPOSIT_PROVING_FILES,
  depositTarget,
  heldAs,
  MOVE_ASSETS,
  MOVE_CHAINS,
  moveAsset,
  moveAssetsOn,
  NATIVE_ASSET,
  V2_CONTRACTS,
} from '~/moveToV2/config';
import {
  checkPreparedDeposit,
  checkPlainDeposit,
  gasReserve,
  isExpiredQuote,
  plainValue,
  planShield,
  sizeDeposit,
  walletFees,
} from '~/moveToV2/deposit';
import {
  isContractWallet,
  signsDeterministically,
  V2_APP_IDENTIFIER,
  v2AccountTypedData,
  v2AddressHash,
} from '~/moveToV2/derivation';
import { earlierBlocks, findPublished, relayedBlocks, roundedStart } from '~/moveToV2/landing';
import { decodePendingMove, encodePendingMove, type PendingMove } from '~/moveToV2/pending';
import { isUserRejection, MoveRefusal, moveErrorText } from '~/moveToV2/refusal';
import { relayerLists } from '~/moveToV2/route';
import { afterFee, checkCommitment, checkFee, isClearRefusal } from '~/moveToV2/withdrawal';
import { RelayerRequestError } from '~/utils/relayerClient';
import fixture from './fixtures/v2AccountKeys.json';

const { createHash } = jest.requireActual<typeof import('crypto')>('crypto');
const { readFileSync } = jest.requireActual<typeof import('fs')>('fs');

/** The public mnemonic every local chain starts with. */
const TEST_MNEMONIC = 'test test test test test test test test test test test junk';
const [ALICE, BOB] = fixture.accounts.map((account) => account.address as Address);

describe('the v2 account', () => {
  it.each([0, 1])('has the keys the v2 app derives for the same wallet (%i)', async (index) => {
    const expected = fixture.accounts[index];
    const wallet = mnemonicToAccount(TEST_MNEMONIC, { addressIndex: index });
    const typedData = v2AccountTypedData(wallet.address);
    expect(hashTypedData(typedData)).toBe(expected.typedDataHash);
    const signature = await wallet.signTypedData(typedData);
    expect(signature).toBe(expected.signature);

    const sdk = await import('@0xbow/privacy-pools-v2-sdk');
    const keys = sdk.KeystoreManager.fromSignature(
      {
        signature,
        signerAddress: wallet.address,
        addressHash: v2AddressHash(wallet.address),
        revocableKeyIndex: '0x0',
      },
      { cryptoService: new sdk.CryptoService() },
    );
    expect(String(keys.getViewingKeyPair().publicKey)).toBe(expected.viewingKey);
    expect(String(keys.getPrivateNullifyingKey())).toBe(expected.nullifyingKey);
    expect(String(keys.getPrivateRevocableKey())).toBe(expected.revocableKey);
  });

  it('uses the identifier of the bundled SDK', async () => {
    expect((await import('@0xbow/privacy-pools-v2-sdk')).APP_IDENTIFIER).toBe(V2_APP_IDENTIFIER);
  });

  it('is the same for every casing of the address', () => {
    expect(v2AddressHash(ALICE.toLowerCase() as Address)).toBe(v2AddressHash(ALICE));
  });

  it('is refused to contract wallets, not to delegated ones', () => {
    expect(isContractWallet(undefined)).toBe(false);
    expect(isContractWallet('0x')).toBe(false);
    expect(isContractWallet('0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b')).toBe(false);
    expect(isContractWallet('0x6080')).toBe(true);
    // Only the exact form is a delegation.
    expect(isContractWallet('0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b00')).toBe(true);
  });

  it('takes one signature only from wallets known to repeat it', async () => {
    expect(await signsDeterministically({ id: 'io.metamask' })).toBe(true);
    expect(await signsDeterministically({ id: 'x', getProvider: async () => ({ isRabby: true }) })).toBe(true);
    expect(await signsDeterministically({ id: 'metaMask', getProvider: async () => ({ isMetaMask: true }) })).toBe(
      false,
    );
    expect(await signsDeterministically({ getProvider: () => Promise.reject(new Error('gone')) })).toBe(false);
    expect(await signsDeterministically(undefined)).toBe(false);
  });
});

describe('the proving files', () => {
  it.each(Object.values(DEPOSIT_PROVING_FILES))('$path is the one the code expects', ({ path, sha256 }) => {
    expect(
      createHash('sha256')
        .update(readFileSync(`public${path}`))
        .digest('hex'),
    ).toBe(sha256);
  });
});

describe('sizing a shield', () => {
  const amount = 1_000_000_000n;

  it('adds headroom on top when the wallet can cover it', () => {
    expect(sizeDeposit({ amount, available: 2n * amount, previewShares: amount, vettingFeeBps: 0n })).toEqual({
      shares: amount,
      spendCap: amount + 1_002n,
    });
  });

  it('asks for fewer shares, and never more than the wallet has, when it cannot', () => {
    const { shares, spendCap } = sizeDeposit({ amount, available: amount, previewShares: amount, vettingFeeBps: 0n });
    expect(spendCap).toBe(amount);
    expect(shares).toBe(amount - 1_002n);
  });

  it('leaves room for the vetting fee', () => {
    const { shares } = sizeDeposit({ amount, available: 2n * amount, previewShares: amount, vettingFeeBps: 100n });
    expect(shares + (shares * 100n) / 10_000n).toBeLessThanOrEqual(amount);
  });

  it('refuses nothing', () => {
    expect(() => sizeDeposit({ amount: 0n, available: 1n, previewShares: 0n, vettingFeeBps: 0n })).toThrow(MoveRefusal);
    expect(() => sizeDeposit({ amount: 3n, available: 3n, previewShares: 3n, vettingFeeBps: 0n })).toThrow(MoveRefusal);
  });

  it('keeps gas back from ETH only when the wallet has no other', () => {
    const eth = { native: true, tokenBalance: 0n, received: 100n, reserve: 10n, gasCoin: 'ETH' as const };
    expect(planShield({ ...eth, gasBalance: 500n })).toEqual({ amount: 100n, available: 490n, keptForGas: 0n });
    expect(planShield({ ...eth, gasBalance: 100n })).toEqual({ amount: 90n, available: 90n, keptForGas: 10n });
    expect(() => planShield({ ...eth, gasBalance: 10n })).toThrow(/ETH for gas/);
    expect(() => planShield({ ...eth, gasCoin: 'BNB', gasBalance: 10n })).toThrow(/BNB for gas/);
  });

  it('needs ETH for gas, and the withdrawn tokens, to shield a token', () => {
    const usdc = { native: false, received: 100n, reserve: 10n, gasCoin: 'ETH' as const };
    expect(planShield({ ...usdc, tokenBalance: 150n, gasBalance: 10n }).amount).toBe(100n);
    expect(planShield({ ...usdc, tokenBalance: 40n, gasBalance: 10n }).amount).toBe(40n);
    expect(() => planShield({ ...usdc, tokenBalance: 100n, gasBalance: 9n })).toThrow(/ETH for gas/);
    expect(() => planShield({ ...usdc, tokenBalance: 0n, gasBalance: 10n })).toThrow(/no longer holds/);
  });

  it('prices gas with a floor on the tip', () => {
    expect(walletFees(1_000_000_000n, 0n, MOVE_CHAINS[1])).toEqual({
      maxPriorityFeePerGas: 100_000_000n,
      maxFeePerGas: 2_100_000_000n,
    });
    expect(gasReserve(100n, 10n, MOVE_CHAINS[1])).toBe(1_500n);
  });

  it('prices gas per chain', () => {
    // OP Mainnet: the tip is all there is to pay, and Ethereum's floor would be a hundred times it.
    expect(walletFees(10_000n, 1_000_000n, MOVE_CHAINS[10]).maxFeePerGas).toBe(1_020_000n);
    expect(gasReserve(100n, 10n, MOVE_CHAINS[10])).toBe(50_000_000_000_000n);
    // BNB Chain: the wallet picks the price, so count on more than the node says.
    expect(walletFees(0n, 50_000_000n, MOVE_CHAINS[56]).maxFeePerGas).toBe(1_000_000_000n);
  });
});

describe('the prepared deposit', () => {
  const { router } = MOVE_ASSETS.USDC.vault;
  const zero = [0n, 0n] as const;
  const proof = { pA: zero, pB: [zero, zero] as const, pC: zero, pubSignals: [0n, 0n, 0n, 0n] as const };
  const note = { hint: `0x${'0'.repeat(64)}` as Hex, data: '0x' as Hex };
  const tuple = (name: string, components: { name: string; type: string }[]) => ({ name, type: 'tuple', components });
  const inputs = [
    tuple('proof', [
      { name: 'pA', type: 'uint256[2]' },
      { name: 'pB', type: 'uint256[2][2]' },
      { name: 'pC', type: 'uint256[2]' },
      { name: 'pubSignals', type: 'uint256[4]' },
    ]),
    tuple('noteData', [
      { name: 'hint', type: 'bytes32' },
      { name: 'data', type: 'bytes' },
    ]),
    { name: 'aspCiphertext', type: 'bytes' },
  ];
  const encode = (name: string, more: { name: string; type: string }[], extra: unknown[]): Hex =>
    encodeFunctionData({
      abi: [{ type: 'function', name, inputs: [...inputs, ...more], outputs: [], stateMutability: 'payable' }],
      functionName: name,
      args: [proof, note, '0x', ...extra],
    });
  const tokenCall = (limit: bigint) =>
    encode('depositExactShares', [{ name: 'maxUnderlyingIn', type: 'uint256' }], [limit]);
  const ethCall = encode('depositExactSharesNative', [], []);
  const prepared = (data: Hex, value = 0n, to: string = router) => ({
    depositTx: { to, data, value },
    underlyingNeeded: 90n,
  });
  const token = { router, spendCap: 100n, native: false };
  const eth = { router, spendCap: 100n, native: true };

  it('passes when it is what was reviewed', () => {
    expect(checkPreparedDeposit(prepared(tokenCall(100n)), token).value).toBe(0n);
    expect(checkPreparedDeposit(prepared(ethCall, 100n), eth).value).toBe(100n);
  });

  it.each([
    ['goes to another contract', () => checkPreparedDeposit(prepared(tokenCall(100n), 0n, BOB), token)],
    ['may take more', () => checkPreparedDeposit(prepared(tokenCall(101n)), token)],
    ['sends ETH with a token', () => checkPreparedDeposit(prepared(tokenCall(100n), 1n), token)],
    ['sends more ETH', () => checkPreparedDeposit(prepared(ethCall, 101n), eth)],
    ['is the other kind of deposit', () => checkPreparedDeposit(prepared(tokenCall(100n), 100n), eth)],
    ['is some other call', () => checkPreparedDeposit(prepared('0xa9059cbb'), token)],
    ['needs more', () => checkPreparedDeposit({ ...prepared(tokenCall(100n)), underlyingNeeded: 101n }, token)],
  ])('is refused when it %s', (_name, check) => {
    expect(check).toThrow(MoveRefusal);
  });

  it('is prepared again only when the rate moved', () => {
    expect(isExpiredQuote(new Error('reverted with PPRouter_SlippageExceeded()'))).toBe(true);
    expect(isExpiredQuote(new Error('User rejected the request.'))).toBe(false);
  });
});

describe('the withdrawal', () => {
  const commitment = (to: Address, fee: bigint) => ({
    expiration: 0,
    signedRelayerCommitment: '0x' as Hex,
    withdrawalData: encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
      [to, BOB, fee],
    ),
  });

  it('caps the fee at 10%', () => {
    expect(checkFee(1000)).toBe(1000n);
    for (const fee of [1001, -1, 1.5, Number.NaN]) expect(() => checkFee(fee)).toThrow(MoveRefusal);
    expect(afterFee(1_000n, 10n)).toBe(999n);
  });

  it('refuses a quote for another address or a higher fee', () => {
    expect(checkCommitment(commitment(ALICE, 10n), ALICE, 10n)).toBeTruthy();
    expect(() => checkCommitment(commitment(BOB, 10n), ALICE, 10n)).toThrow(MoveRefusal);
    expect(() => checkCommitment(commitment(ALICE, 11n), ALICE, 10n)).toThrow(MoveRefusal);
    expect(() => checkCommitment({ ...commitment(ALICE, 10n), withdrawalData: '0x12' }, ALICE, 10n)).toThrow(
      MoveRefusal,
    );
  });

  it('calls it refused only when the relayer said so', () => {
    expect(isClearRefusal({ success: false })).toBe(true);
    expect(isClearRefusal(new RelayerRequestError('', 400, ''))).toBe(true);
    expect(isClearRefusal(new RelayerRequestError('', 500, ''))).toBe(false);
    expect(isClearRefusal(new Error('Failed to fetch'))).toBe(false);
    expect(isClearRefusal({ success: true })).toBe(false);
  });

  it('is found in the public history without naming it', async () => {
    const asked: Record<string, unknown>[] = [];
    const client = {
      getBlockNumber: async () => 10_000n,
      getLogs: async (query: Record<string, unknown>) => {
        asked.push(query);
        return [{ args: { _newCommitment: 7n, _value: 5n }, transactionHash: '0x01', blockNumber: 5n }];
      },
    } as unknown as PublicClient;
    const mainnetPool = { chainId: 1, v1Pool: ALICE };
    const landed = { transactionHash: '0x01', blockNumber: 5n, value: 5n, published: 7n };
    expect(await findPublished(client, mainnetPool, { published: 7n }, 5_000n)).toEqual({ landed, upTo: 10_000n });
    asked.length = 0;
    expect(await findPublished(client, mainnetPool, { published: 8n }, 5_000n)).toEqual({
      landed: null,
      upTo: 10_000n,
    });
    // Every block to the head, with no gap: a withdrawal in the newest one counts.
    expect(asked.map(({ fromBlock, toBlock }) => [fromBlock, toBlock])).toEqual([
      [5_000n, 6_999n],
      [7_000n, 8_999n],
      [9_000n, 10_000n],
    ]);
    for (const query of asked) expect(query).not.toHaveProperty('args');
    expect(await findPublished(client, mainnetPool, { published: 8n }, 5_000n, 6_000n)).toEqual({
      landed: null,
      upTo: 6_000n,
    });
    asked.length = 0;
    await findPublished(client, { chainId: 42161, v1Pool: ALICE }, { published: 8n }, 0n);
    expect(asked.map(({ fromBlock, toBlock }) => [fromBlock, toBlock])).toEqual([
      [0n, 9_999n],
      [10_000n, 10_000n],
    ]);
  });

  it('is looked for over the same stretch of time on every chain', () => {
    const seconds: Record<number, number> = { 1: 12, 10: 2, 56: 0.45, 42161: 0.3 };
    for (const [chain, block] of Object.entries(seconds)) {
      const hours = (blocks: bigint) => (Number(blocks) * block) / 3600;
      expect(hours(earlierBlocks(Number(chain)))).toBeGreaterThan(6);
      expect(hours(relayedBlocks(Number(chain)))).toBeGreaterThan(13);
      const head = 123_456_789n;
      const back = hours(head - roundedStart(head, Number(chain)));
      expect(back).toBeGreaterThan(0.3);
      expect(back).toBeLessThan(0.7);
    }
  });
});

describe('the saved step', () => {
  const move: PendingMove = {
    chainId: 10,
    symbol: 'USDC',
    received: 5n,
    recipient: ALICE,
    published: 7n,
    fromBlock: 100n,
    startedAt: 1,
    landed: true,
    shieldTx: `0x${'a'.repeat(64)}`,
  };

  it('survives a reload', () => {
    expect(decodePendingMove(encodePendingMove(move))).toEqual(move);
  });

  it('holds nothing but the public withdrawal', () => {
    expect(Object.keys(JSON.parse(encodePendingMove({ ...move, expired: true }))).sort()).toEqual(
      [
        'chainId',
        'fromBlock',
        'landed',
        'published',
        'received',
        'recipient',
        'shieldTx',
        'startedAt',
        'symbol',
      ].sort(),
    );
  });

  it('from before other chains is on Ethereum', () => {
    const { chainId, ...before } = JSON.parse(encodePendingMove(move));
    expect(chainId).toBe(10);
    expect(decodePendingMove(JSON.stringify(before))).toEqual({ ...move, chainId: 1 });
  });

  it('is ignored when it is not one of ours', () => {
    const with_ = (change: object) => JSON.stringify({ ...JSON.parse(encodePendingMove(move)), ...change });
    for (const raw of [
      null,
      '',
      '{',
      'null',
      with_({ symbol: 'DAI' }),
      with_({ symbol: 'USDT' }),
      with_({ chainId: 8453 }),
      with_({ chainId: '10' }),
      with_({ recipient: '0x1' }),
      with_({ received: -1 }),
    ]) {
      expect(decodePendingMove(raw)).toBeNull();
    }
  });
});

describe('what the user reads', () => {
  it('never shows a raw error', () => {
    const raw = new Error('execution reverted at 0xabc');
    expect(moveErrorText(raw, 'Try again.')).toBe('Try again.');
    expect(moveErrorText(new MoveRefusal('Ours.'), 'x')).toBe('Ours.');
    expect(isUserRejection({ cause: { code: 4001 } })).toBe(true);
    expect(isUserRejection(raw)).toBe(false);
  });

  it('rounds amounts down', () => {
    expect(amountText(1_999_999_999_999_999_999n, MOVE_ASSETS.ETH)).toBe('1.999999 ETH');
    expect(amountText(1_234_567_890_000n, MOVE_ASSETS.USDC)).toBe('1,234,567.89 USDC');
    expect(amountText(1n, MOVE_ASSETS.ETH)).toBe('<0.000001 ETH');
    expect(amountText(0n, MOVE_ASSETS.ETH)).toBe('0 ETH');
    // USDT has 18 decimals on BNB Chain.
    expect(amountText(25n * 10n ** 17n, moveAsset(56, 'USDT')!)).toBe('2.5 USDT');
  });
});

describe('the v2 relayer', () => {
  it('must list the asset on the same chain', () => {
    const { share } = MOVE_ASSETS.ETH.vault;
    const listed = (id: number) => ({ chains: [{ id, assets: [{ address: share.toLowerCase() }] }] });
    expect(relayerLists(listed(1), 1, share)).toBe(true);
    expect(relayerLists(listed(10), 1, share)).toBe(false);
    expect(relayerLists(listed(10), 10, share)).toBe(true);
    expect(relayerLists({}, 1, share)).toBe(false);
    expect(relayerLists(null, 1, share)).toBe(false);
  });
});

describe('what can move', () => {
  it('is, on each chain, a pool v1 has', () => {
    const names = [1, 10, 56, 42161].map((id) => moveAssetsOn(id).map(({ symbol }) => symbol));
    expect(names).toEqual([
      ['ETH', 'USDC', 'USDT'],
      ['ETH', 'USDC'],
      ['BNB', 'USDT'],
      ['ETH', 'USDC'],
    ]);
    for (const id of [1, 10, 56, 42161]) {
      for (const asset of moveAssetsOn(id)) {
        const pool = chainData[id].poolInfo.find((info) => info.asset === (asset.v1Name ?? asset.symbol))!;
        expect(pool.address).toBe(asset.v1Pool);
        expect(pool.assetDecimals).toBe(asset.decimals);
        expect(pool.isNativeToken ?? false).toBe(asset.token === null);
        expect(pool.assetAddress).toBe(asset.token ?? NATIVE_ASSET);
      }
    }
  });

  it('goes to the router of its share, and BNB to v2 itself', () => {
    const bnb = moveAsset(56, 'BNB')!;
    expect([heldAs(bnb), depositTarget(bnb)]).toEqual([NATIVE_ASSET, V2_CONTRACTS.entrypoint]);
    const { share, router } = MOVE_ASSETS.ETH.vault;
    expect([heldAs(MOVE_ASSETS.ETH), depositTarget(MOVE_ASSETS.ETH)]).toEqual([share, router]);
  });
});

describe('a deposit of BNB', () => {
  const zero = [0n, 0n] as const;
  const abi = [
    {
      type: 'function',
      name: 'deposit',
      stateMutability: 'payable',
      outputs: [],
      inputs: [
        {
          name: 'proof',
          type: 'tuple',
          components: [
            { name: 'pA', type: 'uint256[2]' },
            { name: 'pB', type: 'uint256[2][2]' },
            { name: 'pC', type: 'uint256[2]' },
            { name: 'pubSignals', type: 'uint256[4]' },
          ],
        },
        {
          name: 'noteData',
          type: 'tuple',
          components: [
            { name: 'hint', type: 'bytes32' },
            { name: 'data', type: 'bytes' },
          ],
        },
        { name: 'aspCiphertext', type: 'bytes' },
      ],
    },
  ] as const;
  const call = (token: bigint, value: bigint) =>
    encodeFunctionData({
      abi,
      args: [
        { pA: zero, pB: [zero, zero], pC: zero, pubSignals: [1n, token, value, 2n] },
        { hint: `0x${'0'.repeat(64)}`, data: '0x' },
        '0x',
      ],
    });
  const native = BigInt(NATIVE_ASSET);
  const good = { to: V2_CONTRACTS.entrypoint as string, data: call(native, 100n) as string, value: '0x64' };
  const reviewed = { amount: 100n, value: 100n };

  it('leaves room for the fee', () => {
    expect(plainValue(10_100n, 100n)).toBe(10_000n);
    expect(plainValue(100n, 0n)).toBe(100n);
    expect(() => plainValue(0n, 0n)).toThrow(MoveRefusal);
  });

  it('is sent as reviewed', () => {
    expect(checkPlainDeposit(good, reviewed)).toEqual({ to: V2_CONTRACTS.entrypoint, data: good.data, value: 100n });
  });

  it.each([
    ['goes elsewhere', { ...good, to: BOB }],
    ['takes more', { ...good, value: '0x65' }],
    ['pays less than the note says', { ...good, value: '0x63' }],
    ['is for another asset', { ...good, data: call(native + 1n, 100n) }],
    ['is for another amount', { ...good, data: call(native, 99n) }],
    ['is some other call', { ...good, data: '0xa9059cbb' }],
  ])('is refused when it %s', (_name, prepared) => {
    expect(() => checkPlainDeposit(prepared, reviewed)).toThrow(MoveRefusal);
  });
});
