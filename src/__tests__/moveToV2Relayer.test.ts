/** @jest-environment node */
import { describe, expect, it } from '@jest/globals';
import type { PublicClient } from 'viem';

describe('a test relayer for the one-step move', () => {
  it('is not asked about the other chains, which it does not list', async () => {
    process.env.NEXT_PUBLIC_V2_RELAYER_URL = 'https://test-relayer.example';
    const { heldAs, moveAsset, ONE_STEP_RELAYER_URL, V2_RELAYER_URL } = await import('~/moveToV2/config');
    const { readMoveRoute } = await import('~/moveToV2/route');
    expect(ONE_STEP_RELAYER_URL).toBe('https://test-relayer.example');

    const asset = moveAsset(56, 'BNB')!;
    const listed = { chains: [{ id: 56, assets: [{ address: heldAs(asset) }] }] };
    const asked: string[] = [];
    global.fetch = (async (url: string) => {
      asked.push(url);
      return { ok: true, json: async () => (url.startsWith(V2_RELAYER_URL) ? listed : { chains: [{ id: 1 }] }) };
    }) as unknown as typeof fetch;
    const client = {
      readContract: async () => ({ enabled: true, minAmount: 10_000n, vettingFeeBPS: 0n, maxRelayFee: 0n }),
    } as unknown as PublicClient;

    await expect(readMoveRoute(client, asset)).resolves.toEqual({ minimum: 10_000n, vettingFeeBps: 0n });
    expect(asked).toEqual(['https://v2.fastrelay.xyz/v1/details']);
  });
});

describe('the v2 minimums', () => {
  it('are read for everything a chain has, and are the ones a move is held to', async () => {
    const { moveAssetsOn } = await import('~/moveToV2/config');
    const { readMinimums } = await import('~/moveToV2/route');
    const asked: unknown[] = [];
    let fails = false;
    const client = {
      readContract: async ({ functionName, args }: { functionName: string; args: unknown[] }) => {
        if (fails) throw new Error('down');
        asked.push(args[0]);
        return functionName === 'quote' ? [11n, 12n] : { enabled: true, minAmount: 10_000n, vettingFeeBPS: 100n };
      },
    } as unknown as PublicClient;
    await expect(readMinimums(client, 56)).resolves.toEqual({ '56-BNB': 10_100n, '56-USDT': 11n });
    // No amount or address of the user is in it: only our assets and their own minimum.
    expect(asked).toHaveLength(moveAssetsOn(56).length + 1);
    fails = true;
    await expect(readMinimums(client, 56)).rejects.toThrow();
  });
});
