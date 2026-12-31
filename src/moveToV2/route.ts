// Whether v2 takes this asset right now, asked before anything leaves v1 and again before the
// shield. All of it is about public contracts and the relayer's own list, never about the user.
import { isAddressEqual, parseAbi, type PublicClient } from 'viem';
import { amountText } from './amount';
import { heldAs, moveAssetsOn, V2_CONTRACTS, V2_RELAYER_URL, type MoveAsset, type MoveVault } from './config';
import { minimumKey, type Minimums } from './list';
import { MoveRefusal } from './refusal';

const ROUTER_ABI = parseAbi([
  'function VAULT() view returns (address)',
  'function ENTRYPOINT() view returns (address)',
  'function POOL_VAULT() view returns (address)',
  'function NATIVE_MODE() view returns (bool)',
  'function quote(uint256 value) view returns (uint256 underlyingNeeded, uint256 total)',
]);
const ENTRYPOINT_ABI = parseAbi([
  'struct Config { bool enabled; uint256 minAmount; uint256 vettingFeeBPS; uint256 maxRelayFee; }',
  'function assets(address _asset) view returns (Config config_)',
]);

/** `minimum` is in the asset the user pays with. */
export type MoveRoute = { minimum: bigint; vettingFeeBps: bigint };

/** What a deposit is held in must be something the v2 relayer can send out again. */
export const relayerLists = (details: unknown, chainId: number, held: string): boolean => {
  const chains = (details as { chains?: { id?: unknown; assets?: { address?: unknown }[] }[] } | null)?.chains;
  if (!Array.isArray(chains)) return false;
  return chains.some(
    (chain) =>
      Number(chain?.id) === chainId &&
      (chain.assets ?? []).some((asset) => String(asset?.address).toLowerCase() === held.toLowerCase()),
  );
};

const relayerSupports = async (chainId: number, held: string): Promise<boolean | null> => {
  try {
    const response = await fetch(`${V2_RELAYER_URL}/v1/details`, { signal: AbortSignal.timeout(10_000) });
    return response.ok ? relayerLists(await response.json(), chainId, held) : null;
  } catch {
    return null;
  }
};

/** Whether the router is the one that makes this share, for our v2 contracts. */
const routerMatches = async (client: PublicClient, { share, router }: MoveVault, native: boolean): Promise<boolean> => {
  const read = <T extends 'VAULT' | 'ENTRYPOINT' | 'POOL_VAULT'>(functionName: T) =>
    client.readContract({ address: router, abi: ROUTER_ABI, functionName });
  const [code, vault, entrypoint, poolVault, nativeMode] = await Promise.all([
    client.getCode({ address: share }),
    read('VAULT'),
    read('ENTRYPOINT'),
    read('POOL_VAULT'),
    client.readContract({ address: router, abi: ROUTER_ABI, functionName: 'NATIVE_MODE' }).catch(() => undefined),
  ]);
  return (
    !!code &&
    isAddressEqual(vault, share) &&
    isAddressEqual(entrypoint, V2_CONTRACTS.entrypoint) &&
    isAddressEqual(poolVault, V2_CONTRACTS.poolVault) &&
    (nativeMode === true) === native
  );
};

export const requireMinimum = (received: bigint, minimum: bigint, asset: MoveAsset): void => {
  if (received < minimum) {
    throw new MoveRefusal(`After the fee this is below the ${amountText(minimum, asset)} v2 minimum.`);
  }
};

const readConfig = (client: PublicClient, asset: MoveAsset) =>
  client.readContract({
    address: V2_CONTRACTS.entrypoint,
    abi: ENTRYPOINT_ABI,
    functionName: 'assets',
    args: [heldAs(asset)],
  });

/** In the asset the user pays with. */
const minimumOf = async (
  client: PublicClient,
  { vault }: MoveAsset,
  { minAmount, vettingFeeBPS }: { minAmount: bigint; vettingFeeBPS: bigint },
): Promise<bigint> => {
  // The smallest amount that still leaves the minimum once the fee is out of it.
  if (!vault) return (minAmount * (10_000n + vettingFeeBPS) + 9_999n) / 10_000n;
  const [minimum] = await client.readContract({
    address: vault.router,
    abi: ROUTER_ABI,
    functionName: 'quote',
    args: [minAmount],
  });
  return minimum;
};

/** Of everything this chain has on v2, whatever the user holds. One that cannot be read is left out. */
export const readMinimums = async (client: PublicClient, chainId: number): Promise<Minimums> => {
  const assets = moveAssetsOn(chainId);
  const read = await Promise.allSettled(
    assets.map(async (asset) => minimumOf(client, asset, await readConfig(client, asset))),
  );
  if (read.every(({ status }) => status === 'rejected')) throw new Error('Could not read the v2 minimums');
  return Object.fromEntries(
    read.flatMap((one, index) => (one.status === 'fulfilled' ? [[minimumKey(assets[index]), one.value]] : [])),
  );
};

export const readMoveRoute = async (client: PublicClient, asset: MoveAsset): Promise<MoveRoute> => {
  const { chainId, symbol, token, vault } = asset;
  const held = heldAs(asset);
  const [supported, reads] = await Promise.all([
    relayerSupports(chainId, held),
    Promise.all([vault ? routerMatches(client, vault, token === null) : true, readConfig(client, asset)]).catch(
      () => null,
    ),
  ]);
  if (reads === null || supported === null) {
    throw new MoveRefusal('Could not check v2 right now. Nothing was sent. Try again in a minute.');
  }
  const [matches, config] = reads;
  if (!matches || !config.enabled || !supported) {
    throw new MoveRefusal(`${symbol} deposits are not open on v2 right now. Nothing was sent.`);
  }
  const minimum = await minimumOf(client, asset, config).catch(() => {
    throw new MoveRefusal('Could not check v2 right now. Nothing was sent. Try again in a minute.');
  });
  return { minimum, vettingFeeBps: config.vettingFeeBPS };
};
