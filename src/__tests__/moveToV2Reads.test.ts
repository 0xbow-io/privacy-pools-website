/** @jest-environment node */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { getAddress, toHex, type Address, type PublicClient } from 'viem';
import { openV2Account, requireRegistered } from '~/moveToV2/account';
import { COMMON_FROM, rareAmount } from '~/moveToV2/commonAmount';
import { MOVE_ASSETS, NATIVE_ASSET, V2_CONTRACTS } from '~/moveToV2/config';
import { previewDeposit, quoteShares, readKeyList, type VaultTotals } from '~/moveToV2/reads';
import { MoveRefusal } from '~/moveToV2/refusal';
import { signWithV1Key, v1KeyAccount } from '~/moveToV2/v1Key';

const key = v1KeyAccount('test test test test test test test test test test test junk');
const BOB = getAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
const CAROL = getAddress('0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC');
const { share, router } = MOVE_ASSETS.USDC.vault;
const AMOUNT = 1_234_567_891n;

/** Totals and answers of the live contracts, read at mainnet block 26748121. */
const LIVE = [
  {
    name: 'the ETH vault',
    decimals: 18,
    totalAssets: 389031585750972180575n,
    totalSupply: 387723958464345435641n,
    assets: 1234567890123456789n,
    shares: 1230418215085625733n,
    needed: 1234567890123456791n,
  },
  {
    name: 'the USDC vault',
    decimals: 6,
    totalAssets: 660783460573n,
    totalSupply: 654277122310279091647851n,
    assets: 1234567891n,
    shares: 1222411841724549940366n,
    needed: 1234567893n,
  },
];

const registries = (chainId: string, accounts: Address[]) => ({
  registries: [
    {
      chainId,
      keystore: V2_CONTRACTS.keystore.toLowerCase(),
      viewingKeys: { keys: accounts.map((account) => ({ account: account.toLowerCase(), viewingKey: toHex(7n) })) },
      nullifyingKeyHashes: {
        entries: accounts.map((account) => ({ account: account.toLowerCase(), nullifyingKeyHash: toHex(8n) })),
      },
    },
  ],
});

const setup = async (answer: unknown) => {
  const asked: string[] = [];
  const fetched: string[] = [];
  const text = (value: unknown) => JSON.stringify(value, (_, one) => (typeof one === 'bigint' ? one.toString() : one));
  const client = {
    readContract: async (request: { functionName: string; args?: unknown[] }) => {
      asked.push(text([request.functionName, request.args ?? []]));
      if (request.functionName === 'assets') return { vettingFeeBPS: 50n };
      return /viewing/.test(request.functionName) ? toHex(0n, { size: 32 }) : 0n;
    },
    multicall: async ({ contracts }: { contracts: { functionName: string; args?: unknown[] }[] }) => {
      for (const one of contracts) asked.push(text([one.functionName, one.args ?? []]));
      return [1_000_000_000_000n, 900_000_000_000_000_000_000_000n];
    },
  } as unknown as PublicClient;
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    fetched.push(String(url));
    return answer === null ? new Response('', { status: 503 }) : Response.json(answer);
  });
  const account = await openV2Account({
    chainId: 1,
    client,
    owner: key.address,
    signature: await signWithV1Key(key),
  });
  return { account, asked, fetched };
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('what a move reads', () => {
  it('looks another account up in the whole list, and never by its address', async () => {
    const { account, asked, fetched } = await setup(registries('1', [BOB]));
    await expect(requireRegistered(account, BOB)).resolves.toBeUndefined();
    await expect(requireRegistered(account, CAROL)).rejects.toThrow(MoveRefusal);
    expect(asked).toEqual([]);
    expect(fetched).toEqual(['https://api-v2.0xbow.io/global/public/keystore-registries']);
  });

  it('does not fall back to asking for that address when the list cannot be read', async () => {
    for (const answer of [null, {}, registries('10', [BOB])]) {
      const { account, asked } = await setup(answer);
      await expect(requireRegistered(account, BOB)).rejects.toThrow('Could not check the v2 account');
      expect(asked).toEqual([]);
    }
  });

  it('asks the chain about the open account only, when the list does not have it yet', async () => {
    const { account, asked } = await setup(registries('1', [BOB]));
    await account.keystore.getNullifyingKeyHash(key.address);
    expect(asked).toEqual([JSON.stringify(['nullifyingKeys', [key.address]])]);
    const listed = await setup(registries('1', [key.address]));
    expect(BigInt(await listed.account.keystore.getNullifyingKeyHash(key.address))).toBe(8n);
    expect(BigInt(await listed.account.keystore.getViewingKey(key.address))).toBe(7n);
    expect(listed.asked).toEqual([]);
  });

  it('prices a deposit without sending its amount', async () => {
    const { account, asked } = await setup(registries('1', []));
    const target = account.session.yieldFor(share)!;
    const shares = await target.token.previewDeposit(AMOUNT);
    const { underlyingNeeded, total } = await target.router.quote(shares);
    expect(total).toBe(shares + (shares * 50n) / 10_000n);
    expect(underlyingNeeded).toBeGreaterThan(AMOUNT);
    const sent = asked.join();
    expect(asked.map((one) => (JSON.parse(one) as [string])[0]).sort()).toEqual([
      'assets',
      'totalAssets',
      'totalAssets',
      'totalSupply',
      'totalSupply',
    ]);
    for (const secret of [AMOUNT, shares, total]) expect(sent).not.toContain(secret.toString());
    expect(target.deployment.ppRouter).toBe(router);
  });
});

describe('the prices worked out here', () => {
  it.each(LIVE)('are what $name answers', ({ decimals, totalAssets, totalSupply, assets, shares, needed }) => {
    const vault: VaultTotals = { decimals, totalAssets, totalSupply };
    expect(previewDeposit(vault, assets)).toBe(shares);
    expect(quoteShares(vault, shares, 0n)).toEqual([needed, shares]);
  });
});

describe('the list of keys', () => {
  it('is of one chain and the v2 contract only', () => {
    expect(readKeyList(registries('1', [BOB]), 1)?.get(BOB.toLowerCase())).toEqual({ viewing: 7n, nullifying: 8n });
    expect(readKeyList(registries('1', [BOB]), 10)).toBeNull();
    const [other] = registries('1', [BOB]).registries;
    expect(readKeyList({ registries: [{ ...other, keystore: NATIVE_ASSET }] }, 1)).toBeNull();
    for (const bad of [null, {}, { registries: [null] }, { registries: [{ ...other, viewingKeys: {} }] }]) {
      expect(readKeyList(bad, 1)).toBeNull();
    }
  });
});

describe('an amount few others have', () => {
  const times = (value: number, count: number) => Array.from({ length: count }, () => String(value));
  const amounts = [...times(100, COMMON_FROM), ...times(500, COMMON_FROM + 3), '640', ...times(700, COMMON_FROM - 1)];
  const ask = (balance: bigint, amount = balance, minimum: bigint | undefined = 50n) =>
    rareAmount(amounts, { balance, amount, minimum });

  it('is told apart from a common one', () => {
    expect(ask(500n)).toBeNull();
    expect(ask(640n, 500n)).toBeNull();
    expect(ask(700n)).toEqual({ instead: 500n });
  });

  it('does not count a whole deposit itself', () => {
    const same = times(100, COMMON_FROM);
    expect(rareAmount(same, { balance: 100n, amount: 100n, minimum: undefined })).toEqual({ instead: null });
    expect(rareAmount(same, { balance: 300n, amount: 100n, minimum: undefined })).toBeNull();
  });

  it('is offered another that leaves nothing too small on either side', () => {
    expect(ask(540n)).toEqual({ instead: 100n });
    expect(ask(500n, 450n)).toEqual({ instead: 500n });
    expect(ask(120n)).toEqual({ instead: null });
  });

  it('is not judged without a list, or with a broken one', () => {
    const of = { balance: 640n, amount: 640n, minimum: undefined };
    for (const bad of [undefined, [], ['0x5'], [...amounts, 'x']]) expect(rareAmount(bad, of)).toBeNull();
  });
});
