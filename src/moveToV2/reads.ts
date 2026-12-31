// The chain client the v2 SDK is given. Prices and registered keys are worked out here, from what is
// the same for everyone. Every other read goes to the chain as it is.
import { isAddressEqual, parseAbi, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { moveAssetsOn, V2_ASP_URL, V2_CONTRACTS } from './config';
import type { AccountKeys } from './registration';

const VAULT_ABI = parseAbi([
  'function totalAssets() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
]);
const CONFIG_ABI = parseAbi([
  'struct Config { bool enabled; uint256 minAmount; uint256 vettingFeeBPS; uint256 maxRelayFee; }',
  'function assets(address _asset) view returns (Config config_)',
]);

// ---- prices ----

const SHARE_DECIMALS = 18;
/** The router asks for this many extra units on every deposit. */
const ROUTER_BUFFER = 2n;

/** Both totals of one block. */
export type VaultTotals = { totalAssets: bigint; totalSupply: bigint; decimals: number };

const virtualShares = ({ decimals }: VaultTotals): bigint => 10n ** BigInt(SHARE_DECIMALS - decimals);

/** The vault's own `previewDeposit`, to the unit. */
export const previewDeposit = (vault: VaultTotals, assets: bigint): bigint =>
  (assets * (vault.totalSupply + virtualShares(vault))) / (vault.totalAssets + 1n);

/** The vault's own `previewMint`: rounded up. */
const previewMint = (vault: VaultTotals, shares: bigint): bigint => {
  const per = vault.totalSupply + virtualShares(vault);
  return (shares * (vault.totalAssets + 1n) + per - 1n) / per;
};

/** The router's own `quote`. */
export const quoteShares = (vault: VaultTotals, shares: bigint, vettingFeeBps: bigint): readonly [bigint, bigint] => {
  const total = shares + (shares * vettingFeeBps) / 10_000n;
  return [previewMint(vault, total) + ROUTER_BUFFER, total];
};

// ---- keys ----

type KeyList = Map<string, AccountKeys>;
type Registry = {
  chainId?: unknown;
  keystore?: unknown;
  viewingKeys?: { keys?: { account?: unknown; viewingKey?: unknown }[] };
  nullifyingKeyHashes?: { entries?: { account?: unknown; nullifyingKeyHash?: unknown }[] };
};

const isKey = (value: unknown): value is Hex => typeof value === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(value);

/** Everyone's registered keys on one chain. Null when the list does not have that chain. */
export const readKeyList = (answer: unknown, chainId: number): KeyList | null => {
  const { registries } = (answer ?? {}) as { registries?: Registry[] };
  if (!Array.isArray(registries)) return null;
  const registry = registries.find(
    (one) =>
      Number(one?.chainId) === chainId && String(one.keystore).toLowerCase() === V2_CONTRACTS.keystore.toLowerCase(),
  );
  const viewing = registry?.viewingKeys?.keys;
  const nullifying = registry?.nullifyingKeyHashes?.entries;
  if (!Array.isArray(viewing) || !Array.isArray(nullifying)) return null;
  const list: KeyList = new Map();
  const put = (account: unknown, kind: keyof AccountKeys, key: unknown) => {
    if (typeof account !== 'string' || !isKey(key)) return;
    const id = account.toLowerCase();
    list.set(id, { ...(list.get(id) ?? { nullifying: 0n, viewing: 0n }), [kind]: BigInt(key) });
  };
  for (const { account, viewingKey } of viewing) put(account, 'viewing', viewingKey);
  for (const { account, nullifyingKeyHash } of nullifying) put(account, 'nullifying', nullifyingKeyHash);
  return list;
};

/** One request, for the whole list, whoever is looked up in it. */
const fetchKeys = async (chainId: number): Promise<KeyList> => {
  const response = await fetch(`${V2_ASP_URL}/global/public/keystore-registries`, {
    signal: AbortSignal.timeout(20_000),
  });
  const list = response.ok ? readKeyList(await response.json(), chainId) : null;
  if (!list) throw new Error('The v2 account list could not be read');
  return list;
};

/** The list shows a new account within a minute or so. */
const KEYS_FRESH_MS = 60_000;

/** Kept for a minute, so opening and checking an account asks once. A failure is not kept. */
const keepKeys = (chainId: number): (() => Promise<KeyList>) => {
  let kept: { at: number; list: Promise<KeyList> } | null = null;
  return () => {
    if (kept && Date.now() - kept.at < KEYS_FRESH_MS) return kept.list;
    const list = fetchKeys(chainId);
    const mine = { at: Date.now(), list };
    kept = mine;
    list.catch(() => {
      if (kept === mine) kept = null;
    });
    return list;
  };
};

// ---- the client ----

type Read = { address: Address; functionName: string; args?: readonly unknown[] };

/**
 * `owner` is the account this page opened. When the list does not have it yet, the chain is asked:
 * its own registration may be a minute old. Any other account is looked up in the list only.
 */
export const localReads = (client: PublicClient, chainId: number, owner: Address): PublicClient => {
  const vaults = moveAssetsOn(chainId).flatMap(({ vault, decimals }) => (vault ? [{ ...vault, decimals }] : []));
  const keys = keepKeys(chainId);

  const totals = async (share: Address, decimals: number): Promise<VaultTotals> => {
    const vault = { address: share, abi: VAULT_ABI } as const;
    const [totalAssets, totalSupply] = await client.multicall({
      allowFailure: false,
      contracts: [
        { ...vault, functionName: 'totalAssets' },
        { ...vault, functionName: 'totalSupply' },
      ],
    });
    return { totalAssets, totalSupply, decimals };
  };

  const keyOf = async (request: Read, account: Address, kind: keyof AccountKeys): Promise<unknown> => {
    const own = isAddressEqual(account, owner);
    const list = await keys().catch((error: unknown) => {
      if (own) return null;
      throw error;
    });
    const key = list?.get(account.toLowerCase())?.[kind] ?? 0n;
    if (key === 0n && own) return client.readContract(request as never);
    return kind === 'viewing' ? toHex(key, { size: 32 }) : key;
  };

  const readContract = async (request: Read): Promise<unknown> => {
    const { address, functionName, args = [] } = request;
    if (isAddressEqual(address, V2_CONTRACTS.keystore)) {
      if (functionName === 'nullifyingKeys') return keyOf(request, args[0] as Address, 'nullifying');
      if (functionName === 'viewingKeys') return keyOf(request, args[0] as Address, 'viewing');
    }
    if (functionName === 'previewDeposit') {
      const vault = vaults.find(({ share }) => isAddressEqual(share, address));
      if (!vault) throw new Error('Not a v2 vault');
      return previewDeposit(await totals(vault.share, vault.decimals), args[0] as bigint);
    }
    if (functionName === 'quote') {
      const vault = vaults.find(({ router }) => isAddressEqual(router, address));
      if (!vault) throw new Error('Not a v2 router');
      const [read, { vettingFeeBPS }] = await Promise.all([
        totals(vault.share, vault.decimals),
        client.readContract({
          address: V2_CONTRACTS.entrypoint,
          abi: CONFIG_ABI,
          functionName: 'assets',
          args: [vault.share],
        }),
      ]);
      return quoteShares(read, args[0] as bigint, vettingFeeBPS);
    }
    return client.readContract(request as never);
  };

  return new Proxy(client, {
    get: (target, name) => (name === 'readContract' ? readContract : Reflect.get(target, name, target)),
  });
};
