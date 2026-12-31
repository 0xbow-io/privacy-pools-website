/** @jest-environment node */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { getAddress, type Hex } from 'viem';

const OWNER = getAddress(`0x${'22'.repeat(20)}`);
const OTHER = getAddress(`0x${'33'.repeat(20)}`);
const HASH: Hex = `0x${'a'.repeat(64)}`;

const getAccount = jest.fn<() => { address: string; chainId: number; connector: object }>();
const switchChain = jest.fn<() => Promise<void>>();
const sendTransaction = jest.fn<() => Promise<Hex>>();
jest.unstable_mockModule('wagmi/actions', () => ({
  getAccount,
  switchChain,
  sendTransaction,
  signTypedData: jest.fn(),
}));
const { NotSent, sendOwnMove } = await import('~/moveToV2/wallet');

const rejected = () => Object.assign(new Error('User rejected the request.'), { code: 4001 });
const working = {
  call: async () => ({}),
  estimateGas: async () => 1_600_000n,
  getFeeHistory: async () => ({ baseFeePerGas: [10n ** 9n, 10n ** 9n] }),
  estimateMaxPriorityFeePerGas: async () => 10n ** 8n,
  getBalance: async () => 10n ** 18n,
};
const tx = { to: OTHER, data: '0x12' as Hex, value: 0n };
const send = async (change: object = {}) => {
  const onAsk = jest.fn();
  const client = { ...working, ...change } as unknown as Parameters<typeof sendOwnMove>[1];
  const result = await sendOwnMove({} as Parameters<typeof sendOwnMove>[0], client, OWNER, tx, onAsk).catch(
    (error: Error) => error,
  );
  return { result, onAsk };
};

beforeEach(() => {
  jest.resetAllMocks();
  getAccount.mockReturnValue({ address: OWNER, chainId: 1, connector: {} });
  sendTransaction.mockResolvedValue(HASH);
});

describe('a move sent from the user’s own wallet', () => {
  it('asks once everything is checked', async () => {
    const { result, onAsk } = await send();
    expect(result).toBe(HASH);
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  const fails = async () => {
    throw new Error('reverted');
  };
  it.each<[string, object, RegExp]>([
    ['the call would revert', { call: fails }, /would not go through/],
    ['the gas estimate fails', { estimateGas: fails }, /would not go through/],
    ['the gas price cannot be read', { getFeeHistory: fails }, /gas price/],
    ['there is not enough ETH', { getBalance: async () => 1n }, /needs [\d.]+ ETH for gas/],
  ])('is not sent when %s', async (_name, change, text) => {
    const { result, onAsk } = await send(change);
    expect(result).toBeInstanceOf(NotSent);
    expect((result as Error).message).toMatch(text);
    expect(onAsk).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it('is not sent when the network switch is refused or fails', async () => {
    getAccount.mockReturnValue({ address: OWNER, chainId: 10, connector: {} });
    for (const [error, text] of [
      [rejected(), /Cancelled in your wallet/],
      [new Error('unsupported chain'), /Could not switch/],
    ] as const) {
      switchChain.mockRejectedValue(error);
      const { result, onAsk } = await send();
      expect(result).toBeInstanceOf(NotSent);
      expect((result as Error).message).toMatch(text);
      expect(onAsk).not.toHaveBeenCalled();
    }
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it('is not sent from another wallet', async () => {
    getAccount.mockReturnValue({ address: OTHER, chainId: 1, connector: {} });
    const { result, onAsk } = await send();
    expect(result).toBeInstanceOf(NotSent);
    expect((result as Error).message).toMatch(/wallet changed/);
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('is not sent when the user says no', async () => {
    sendTransaction.mockRejectedValue(rejected());
    expect((await send()).result).toBeInstanceOf(NotSent);
  });

  it('is not sent when the wallet finds too little for the gas', async () => {
    sendTransaction.mockRejectedValue(new Error('insufficient funds for gas * price + value'));
    const { result, onAsk } = await send();
    expect(result).toBeInstanceOf(NotSent);
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it('may have been sent when the wallet gives any other error', async () => {
    sendTransaction.mockRejectedValue(new Error('timeout'));
    const { result, onAsk } = await send();
    expect(result).toBeInstanceOf(Error);
    expect(result).not.toBeInstanceOf(NotSent);
    expect(onAsk).toHaveBeenCalledTimes(1);
  });
});
