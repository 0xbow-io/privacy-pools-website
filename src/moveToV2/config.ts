import { getAddress } from 'viem';
import type { Address } from 'viem';

/** Ethereum. */
export const MOVE_CHAIN_ID = 1;

export type MoveSymbol = 'ETH' | 'USDC' | 'USDT' | 'BNB';

export type MoveChain = {
  /** What gas is paid in. */
  gasCoin: 'ETH' | 'BNB';
  /** The smallest tip to offer. Wallets grey out an Ethereum transaction with less than this. */
  minTip: bigint;
  /** The wallet sets its own gas price here. The value is what to count on per unit of gas, at least. */
  walletPriced?: bigint;
  /** The least to keep for gas: these chains also charge for the data, which has no gas price. */
  minReserve: bigint;
  /** Blocks in the time Ethereum takes for one. */
  blocksPerSlot: bigint;
};

export const MOVE_CHAINS: Record<number, MoveChain> = {
  1: { gasCoin: 'ETH', minTip: 100_000_000n, minReserve: 0n, blocksPerSlot: 1n },
  10: { gasCoin: 'ETH', minTip: 0n, minReserve: 50_000_000_000_000n, blocksPerSlot: 6n },
  56: { gasCoin: 'BNB', minTip: 0n, walletPriced: 1_000_000_000n, minReserve: 0n, blocksPerSlot: 27n },
  42161: { gasCoin: 'ETH', minTip: 0n, minReserve: 200_000_000_000_000n, blocksPerSlot: 40n },
};

/** The v2 contracts, the same on every chain. Never taken from a server: a deposit only ever goes to these. */
export const V2_CONTRACTS = {
  entrypoint: getAddress('0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3'),
  poolVault: getAddress('0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed'),
  keystore: getAddress('0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71'),
} as const;

/** The v1 contract every withdrawal goes through. */
export const V1_ENTRYPOINT = getAddress('0x6818809EefCe719E480a7526D76bD3e561526b46');

/** Moves a v1 deposit into v2 in one call. Its address is a hash of its code, so nothing else can be there. */
export const V1_MIGRATOR = getAddress('0x289dd0ddA2CaA7401E481bdD5924e59914bbF767');

export const V2_ASP_URL = 'https://api-v2.0xbow.io';
export const V2_RELAYER_URL = 'https://v2.fastrelay.xyz';
/** Serves the one-step move, on Ethereum. A test relayer set here does not list the other chains. */
export const ONE_STEP_RELAYER_URL = process.env.NEXT_PUBLIC_V2_RELAYER_URL?.trim() || V2_RELAYER_URL;

/** How the contracts name a chain's own coin. */
export const NATIVE_ASSET = getAddress('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE');

/** The v2 share a deposit is held in, and the router that makes it. */
export type MoveVault = {
  share: Address;
  router: Address;
  /** What the router wraps: WETH for ETH, the token itself otherwise. */
  underlying: Address;
};

export type MoveAsset = {
  chainId: number;
  symbol: MoveSymbol;
  /** What v1 calls it, when that is something else. */
  v1Name?: string;
  decimals: number;
  /** The v1 pool the deposit leaves. */
  v1Pool: Address;
  /** What the connected wallet pays with. Null is the chain's own coin. */
  token: Address | null;
  /** Null when v2 holds the coin as it is. */
  vault: MoveVault | null;
};

const USDC = getAddress('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
const USDT = getAddress('0xdAC17F958D2ee523a2206206994597C13D831ec7');

/** On Ethereum. */
export const MOVE_ASSETS = {
  ETH: {
    chainId: 1,
    symbol: 'ETH',
    decimals: 18,
    v1Pool: getAddress('0xF241d57C6DebAe225c0F2e6eA1529373C9A9C9fB'),
    token: null,
    vault: {
      share: getAddress('0x66051920D25af4E3596A8a46309F4D045F9D83B7'),
      router: getAddress('0x77613D670BB9fD48A9898D0eac8ebf21B566F960'),
      underlying: getAddress('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'),
    },
  },
  USDC: {
    chainId: 1,
    symbol: 'USDC',
    decimals: 6,
    v1Pool: getAddress('0xb419c2867aB3CBc78921660cB95150d95A94ce86'),
    token: USDC,
    vault: {
      share: getAddress('0xC246aFb23482fF9596E9cee5f1f678eFe0EB1ad6'),
      router: getAddress('0xe76E793d776c1e207aD7a7fa7C57d27420d85110'),
      underlying: USDC,
    },
  },
  USDT: {
    chainId: 1,
    symbol: 'USDT',
    decimals: 6,
    v1Pool: getAddress('0xe859C0bD25f260BaEE534Fb52e307D3b64D24572'),
    token: USDT,
    vault: {
      share: getAddress('0xA4cF419558Ef36CC6FfB666195684dC963910426'),
      router: getAddress('0x13a0b86bac3e0C29bd64fED7BCD2EE84f371f41C'),
      underlying: USDT,
    },
  },
} satisfies Partial<Record<MoveSymbol, MoveAsset>>;

/** OP Mainnet and Arbitrum have the same v1 ETH pool address, and the same v2 shares and routers. */
const L2_ETH = {
  symbol: 'ETH',
  decimals: 18,
  v1Pool: getAddress('0x4626A182030D9e98b13f690FFF3C443191a918ff'),
  token: null,
} as const;
const L2_ETH_VAULT = {
  share: getAddress('0x319aBEE703b5f6c3dB9c2f126475ef49B20Fdd49'),
  router: getAddress('0xc0FBB5D5936a6f089C1B30Ff0Fd0BEAd27b9F766'),
};
const L2_USDC_VAULT = {
  share: getAddress('0x4a5B11c3898367664D94B43bE1DcEA163BB1D094'),
  router: getAddress('0xaaE55aFcF94c1604C5713CD19510c5140e8Afa0e'),
};
const OP_USDC = getAddress('0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85');
const ARBITRUM_USDC = getAddress('0xaf88d065e77c8cC2239327C5EDb3A432268e5831');
const BSC_USDT = getAddress('0x55d398326f99059fF775485246999027B3197955');

const ALL_ASSETS: MoveAsset[] = [
  ...Object.values(MOVE_ASSETS),
  {
    ...L2_ETH,
    chainId: 10,
    vault: { ...L2_ETH_VAULT, underlying: getAddress('0x4200000000000000000000000000000000000006') },
  },
  {
    chainId: 10,
    symbol: 'USDC',
    decimals: 6,
    v1Pool: getAddress('0xe4410f6827FA04cE096975D07A9924ABb65316e3'),
    token: OP_USDC,
    vault: { ...L2_USDC_VAULT, underlying: OP_USDC },
  },
  {
    ...L2_ETH,
    chainId: 42161,
    vault: { ...L2_ETH_VAULT, underlying: getAddress('0x82aF49447D8a07e3bd95BD0d56f35241523fBab1') },
  },
  {
    chainId: 42161,
    symbol: 'USDC',
    decimals: 6,
    v1Pool: getAddress('0x3706e38af05bf0158BCdbB46239f8289980b093f'),
    token: ARBITRUM_USDC,
    vault: { ...L2_USDC_VAULT, underlying: ARBITRUM_USDC },
  },
  {
    chainId: 56,
    symbol: 'BNB',
    decimals: 18,
    v1Pool: getAddress('0x4626A182030D9e98b13f690FFF3C443191a918ff'),
    token: null,
    vault: null,
  },
  {
    chainId: 56,
    symbol: 'USDT',
    v1Name: 'BSCUSD',
    decimals: 18,
    v1Pool: getAddress('0x2ad9802Dc8b9b4022aDED1C6c8A7261970D84855'),
    token: BSC_USDT,
    vault: {
      share: getAddress('0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2'),
      router: getAddress('0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16'),
      underlying: BSC_USDT,
    },
  },
];

export const moveAssetsOn = (chainId: number): MoveAsset[] => ALL_ASSETS.filter((asset) => asset.chainId === chainId);

export const moveAsset = (chainId: unknown, symbol: unknown): MoveAsset | null =>
  ALL_ASSETS.find((asset) => asset.chainId === chainId && asset.symbol === symbol) ?? null;

/** By the name v1 gives its pool. */
export const v1MoveAsset = (chainId: number, name: string | undefined): MoveAsset | null =>
  ALL_ASSETS.find((asset) => asset.chainId === chainId && (asset.v1Name ?? asset.symbol) === name) ?? null;

/** Whether it can move in one transaction. The contract for that is on Ethereum only. */
export const hasOneStep = (asset: MoveAsset | null): asset is MoveAsset => asset?.chainId === MOVE_CHAIN_ID;

/** What v2 holds a deposit in. */
export const heldAs = ({ vault }: MoveAsset): Address => vault?.share ?? NATIVE_ASSET;
/** The contract a v2 deposit is sent to. */
export const depositTarget = ({ vault }: MoveAsset): Address => vault?.router ?? V2_CONTRACTS.entrypoint;

/** The most a relayer may take. The v1 entrypoint enforces the same limit. */
export const MAX_RELAY_FEE_BPS = 1000n;

/** SHA-256 of the v2 deposit proving files in public/artifacts/v2. */
export const DEPOSIT_PROVING_FILES = {
  wasm: {
    path: '/artifacts/v2/deposit.wasm',
    sha256: '833e7b3c44a900a95496009a36284e11f57ba0385fab6b63f92075750817550a',
  },
  zkey: {
    path: '/artifacts/v2/deposit.zkey',
    sha256: 'e6fb5283c7b7511b0422a773d9f054925969e47e8ddf55a6b38b590c951a73a4',
  },
  vkey: {
    path: '/artifacts/v2/deposit.vkey.json',
    sha256: '923f71ca381d6f8ee07c18807f738c4b2617494388efc4b1f914c3253f01da86',
  },
} as const;
