/** @jest-environment node */
import { describe, expect, it } from '@jest/globals';
import {
  createPublicClient,
  custom,
  HttpRequestError,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  type Hex,
  type TransactionSerialized,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { MOVE_ASSETS, moveAsset } from '~/moveToV2/config';
import {
  findOneTimeAccount,
  hasOneTime,
  isNodeRefusal,
  oneTimeFees,
  oneTimeReserve,
  oneTimeTypedData,
  openOneTimeAccounts,
  requirePlainWallet,
  returnFromOneTime,
  sendFromOneTime,
} from '~/moveToV2/oneTime';

// Printed by the v1 migration script's own `deriveStepAccounts` (tools/v1-migration/src/step.ts) for
// the wallet below. If one of these changes, the script no longer finds what this page left behind.
const WALLET = privateKeyToAccount(`0x${'42'.repeat(32)}`);
const SIGNATURE =
  '0x462deffeef5153c40b6ba73d7f7ce506b2eba3d37167f20b1d636256362403b44da369e7540eca87f32f766be6fd157de354f034b7bcdda0ec879b625aa193e81c';
const LONG = 123456789012345678901234567890n;
const FROM_THE_SCRIPT: [number, bigint, string][] = [
  [1, 7n, '0xFa0Dafd7CC58Bcc9da61c5E4a121Ed0877Cd15c0'],
  [1, LONG, '0xd8a64864aABf582900e66E8C5BF7b30c9d0bd054'],
  [10, 7n, '0x7e6eB829e02F2a3D750ae963aA071ED4D2784cE4'],
  [10, LONG, '0x69565C0eeE9D6c492f9eFE9a5466c9ae489DfB40'],
  [56, 7n, '0x3960877027B91bD428b1aD5D1289aEeE8c149AB1'],
  [56, LONG, '0x83e802F8d5301C0F280D210b6ae65d43bAC2d211'],
  [42161, 7n, '0xc58D25dcAE7c1a2f5bA19f2B7a3e71f9BE2e8C2f'],
  [42161, LONG, '0x054714D373759e7203Dd51Fb1137c133bddDc37f'],
];

describe('the one-time address', () => {
  it('asks the wallet for what the script asks', async () => {
    expect(await WALLET.signTypedData(oneTimeTypedData(WALLET.address))).toBe(SIGNATURE);
  });

  it.each(FROM_THE_SCRIPT)(
    'is the one the script makes, on chain %s for deposit %s',
    async (chainId, label, address) => {
      // Whatever way the wallet writes its own address.
      for (const owner of [WALLET.address, WALLET.address.toLowerCase() as Hex]) {
        const accounts = await openOneTimeAccounts(owner, [SIGNATURE, SIGNATURE]);
        expect(accounts(chainId, label).address).toBe(address);
      }
    },
  );

  it('is refused to a wallet that signs differently, or is not the one connected', async () => {
    const other = `0x${SIGNATURE.slice(2, -2)}1b` as Hex;
    await expect(openOneTimeAccounts(WALLET.address, [SIGNATURE, other])).rejects.toThrow('signs differently');
    const stranger = privateKeyToAccount(generatePrivateKey()).address;
    await expect(openOneTimeAccounts(stranger, [SIGNATURE, SIGNATURE])).rejects.toThrow('cannot make');
    const long = `${SIGNATURE}00` as Hex;
    await expect(openOneTimeAccounts(WALLET.address, [long, long])).rejects.toThrow('cannot make');
  });

  it('is refused to smart wallets, not to delegated ones', async () => {
    const withCode = (code: Hex | undefined) => ({ getCode: async () => code });
    await expect(requirePlainWallet(withCode('0x6080'), WALLET.address)).rejects.toThrow('Smart wallets');
    await expect(requirePlainWallet(withCode(`0xef0100${'11'.repeat(21)}`), WALLET.address)).rejects.toThrow();
    for (const code of [undefined, '0x', `0xef0100${'11'.repeat(20)}`] as (Hex | undefined)[]) {
      await expect(requirePlainWallet(withCode(code), WALLET.address)).resolves.toBeUndefined();
    }
  });

  it('is found again from the address alone, on its own chain only', async () => {
    const accounts = await openOneTimeAccounts(WALLET.address, [SIGNATURE, SIGNATURE]);
    const [chainId, label, address] = FROM_THE_SCRIPT[5];
    const find = (chain: number, labels: bigint[]) => findOneTimeAccount(accounts, chain, labels, address as Hex);
    expect(find(chainId, [1n, 2n, label])?.address).toBe(address);
    expect(find(1, [1n, 2n, label])).toBeNull();
    expect(find(chainId, [1n, 2n])).toBeNull();
  });

  it('is for what pays its own gas', () => {
    expect([moveAsset(1, 'ETH')!, moveAsset(56, 'BNB')!, moveAsset(10, 'ETH')!].map(hasOneTime)).toEqual([
      true,
      true,
      true,
    ]);
    expect([MOVE_ASSETS.USDC, MOVE_ASSETS.USDT, moveAsset(56, 'USDT')!].some(hasOneTime)).toBe(false);
  });
});

describe('the gas of a one-time address', () => {
  it('is kept as the script keeps it', () => {
    expect(oneTimeReserve(3n)).toBe(3n * 2n * 1_900_000n);
  });

  it('never offers more than is left', () => {
    const price = 10n;
    const estimate = 1_000_000n;
    const fees = (left: bigint, tipOnly = false) =>
      oneTimeFees({ balance: 500n + left, value: 500n, estimate, price }, tipOnly);
    const plenty = fees(100_000_000n);
    expect(plenty).toEqual({ gas: 1_150_000n, maxFeePerGas: 20n, maxPriorityFeePerGas: 1n });
    const tight = fees(1_150_000n * 13n);
    expect(tight.maxFeePerGas).toBe(13n);
    expect(tight.gas * tight.maxFeePerGas).toBeLessThanOrEqual(1_150_000n * 13n);
    expect(() => fees(1_150_000n * 9n)).toThrow('needs more gas');
    expect(() => oneTimeFees({ balance: 1n, value: 2n, estimate, price }, false)).toThrow('needs more gas');
    // With no base fee, a tenth of the price would never be mined.
    expect(fees(100_000_000n, true).maxPriorityFeePerGas).toBe(10n);
  });
});

describe('what a one-time address sends', () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const GWEI = 10n ** 9n;
  const ETH = 10n ** 18n;
  const TO = `0x${'5a'.repeat(20)}` as Hex;
  const tx = { to: TO, data: '0x1234', value: ETH / 2n } as const;
  const hex = (value: bigint | number): Hex => `0x${value.toString(16)}`;

  /** A node, through viem's own client, so errors look as they do in the page. */
  const node = ({ balance = ETH, estimate = 21_000n, pending = 0, refuse = undefined as Error | undefined } = {}) => {
    const events: string[] = [];
    const raws: Hex[] = [];
    const answers: Record<string, (params: unknown[]) => unknown> = {
      eth_estimateGas: () => hex(estimate),
      eth_getBalance: () => hex(balance),
      eth_gasPrice: () => hex(GWEI),
      eth_getTransactionCount: ([, block]) => hex(block === 'pending' ? pending : 0),
      eth_sendRawTransaction: ([raw]) => {
        events.push('sent');
        raws.push(raw as Hex);
        if (refuse) throw refuse;
        return keccak256(raw as Hex);
      },
    };
    const client = createPublicClient({
      transport: custom(
        { request: async ({ method, params }) => answers[method](params as unknown[]) },
        { retryCount: 0 },
      ),
    });
    return { client, events, raws };
  };
  const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });

  it('is known by its hash before it goes out', async () => {
    const { client, events, raws } = node({ estimate: 1_000_000n });
    const kept: (Hex | null)[] = [];
    const hash = await sendFromOneTime(client, 1, account, tx, (value) => {
      events.push('kept');
      kept.push(value);
    });
    expect(events).toEqual(['kept', 'sent']);
    expect(kept).toEqual([hash]);
    expect(keccak256(raws[0])).toBe(hash);
    expect(await recoverTransactionAddress({ serializedTransaction: raws[0] as TransactionSerialized })).toBe(
      account.address,
    );
    expect(parseTransaction(raws[0])).toMatchObject({ ...tx, chainId: 1, gas: 1_150_000n });
  });

  it('is forgotten when the node refuses it, and only then', async () => {
    const send = async (refuse: Error) => {
      const kept: (Hex | null)[] = [];
      const { client } = node({ estimate: 1_000_000n, refuse });
      const outcome = await sendFromOneTime(client, 1, account, tx, (value) => kept.push(value)).catch(
        (error: Error) => error.message,
      );
      return { kept, outcome };
    };
    const refused = await send(rpcError(-32000, 'insufficient funds for gas * price + value'));
    expect(refused.outcome).toBe('The network refused this. Nothing was sent. Try again.');
    expect(refused.kept).toEqual([expect.stringMatching(/^0x/), null]);
    for (const unclear of [
      rpcError(-32000, 'already known'),
      rpcError(-32000, 'nonce too low'),
      rpcError(-32603, 'internal error'),
      new HttpRequestError({ url: 'https://node.example', status: 502 }),
      new Error('Failed to fetch'),
    ]) {
      const { kept, outcome } = await send(unclear);
      expect(kept).toEqual([outcome]);
    }
    expect(isNodeRefusal(null)).toBe(false);
  });

  it('is not sent twice while the first is on its way', async () => {
    const { client, events } = node({ pending: 1 });
    await expect(sendFromOneTime(client, 1, account, tx, () => events.push('kept'))).rejects.toThrow('not confirmed');
    await expect(returnFromOneTime(client, 1, account, TO)).rejects.toThrow('not confirmed');
    expect(events).toEqual([]);
  });

  it.each([
    [1, 0n, GWEI / 10n],
    [10, 10n ** 13n, GWEI / 10n],
    [56, 10n ** 13n, GWEI],
  ])('goes back to the wallet minus the gas, on chain %s', async (chainId, flat, maxPriorityFeePerGas) => {
    const { client, raws } = node({ estimate: 30_000n });
    const hash = await returnFromOneTime(client, chainId, account, TO);
    const gas = 36_000n;
    const reserve = gas * GWEI * 2n + flat;
    const sent = parseTransaction(raws[0]);
    expect(sent).toMatchObject({ chainId, to: TO, value: ETH - reserve, gas, maxPriorityFeePerGas });
    // Whatever the gas costs, the value and the flat part stay covered.
    expect(sent.value! + gas * sent.maxFeePerGas! + flat).toBeLessThanOrEqual(ETH);
    expect(hash).toBe(keccak256(raws[0]));

    const atReserve = node({ estimate: 30_000n, balance: reserve });
    await expect(returnFromOneTime(atReserve.client, chainId, account, TO)).rejects.toThrow('Not enough');
    expect(atReserve.raws).toEqual([]);
    const above = node({ estimate: 30_000n, balance: reserve + 1n });
    await returnFromOneTime(above.client, chainId, account, TO);
    expect(parseTransaction(above.raws[0]).value).toBe(1n);
  });
});
