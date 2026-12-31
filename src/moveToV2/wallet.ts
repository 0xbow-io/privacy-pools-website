// Everything the connected wallet is asked to do.
import { formatEther, isAddressEqual, type Address, type Hex, type PublicClient } from 'viem';
import { getAccount, sendTransaction, signTypedData, switchChain } from 'wagmi/actions';
import { assertSignedByAddress } from '~/utils/seedSignature';
import { MOVE_CHAIN_ID, MOVE_CHAINS, V1_MIGRATOR } from './config';
import { walletFees, withGasHeadroom, type WalletTx } from './deposit';
import { isContractWallet, signsDeterministically, v2AccountTypedData } from './derivation';
import { oneTimeTypedData, openOneTimeAccounts, requirePlainWallet, type OneTimeAccounts } from './oneTime';
import { PENDING_LIMIT_MS } from './pending';
import { isUserRejection, moveErrorText, MoveRefusal } from './refusal';
import type { Config } from 'wagmi';

const UNSUPPORTED_WALLET = 'This wallet cannot open a v2 account from here. Use v2 for this one.';

const requireWallet = (config: Config, owner: Address) => {
  const account = getAccount(config);
  if (!account.address || !isAddressEqual(account.address, owner)) {
    throw new MoveRefusal('The connected wallet changed. Connect it again to continue.');
  }
  return account;
};

/**
 * The signature the v2 account comes from. It is as secret as the account, so it is returned to
 * the caller and kept nowhere else (wagmi's hook would keep its last result, its action does not).
 */
export const signForV2Account = async (
  config: Config,
  client: PublicClient,
  owner: Address,
  onStep: (text: string) => void,
): Promise<Hex> => {
  const { connector } = requireWallet(config, owner);
  const code = await client.getCode({ address: owner }).catch(() => {
    throw new MoveRefusal('Could not check your wallet. Try again.');
  });
  if (isContractWallet(code)) throw new MoveRefusal(UNSUPPORTED_WALLET, true);

  const typedData = v2AccountTypedData(owner);
  const sign = async () => {
    const signature = await signTypedData(config, { ...typedData, account: owner, connector });
    // One plain signature by this address. Smart wallets answer with something else.
    await assertSignedByAddress(typedData, signature, owner).catch(() => {
      throw new MoveRefusal(UNSUPPORTED_WALLET, true);
    });
    return signature;
  };
  onStep('Sign in your wallet to open your v2 account');
  const signature = await sign();
  if (!(await signsDeterministically(connector))) {
    onStep('Sign once more, to check it gives the same account');
    if ((await sign()).toLowerCase() !== signature.toLowerCase()) {
      throw new MoveRefusal(
        'This wallet signs differently each time, so it cannot open a v2 account. Use another one.',
      );
    }
  }
  requireWallet(config, owner);
  return signature;
};

/** Rounded up to five decimals, so the figure is always enough. */
export const ethAtLeast = (wei: bigint): string => {
  const step = 10n ** 13n;
  return formatEther(((wei + step - 1n) / step) * step);
};

export const needsGasText = (wei: bigint): string => `This wallet needs ${ethAtLeast(wei)} ETH for gas.`;

/** Always two signatures, whatever the wallet: the addresses are only safe to use when they can be made again. */
export const signForOneTime = async (
  config: Config,
  client: PublicClient,
  owner: Address,
  onStep: (text: string) => void,
): Promise<OneTimeAccounts> => {
  const { connector } = requireWallet(config, owner);
  await requirePlainWallet(client, owner);
  const sign = () => signTypedData(config, { ...oneTimeTypedData(owner), account: owner, connector });
  onStep('Sign in your wallet to make the one-time address (1 of 2)');
  const first = await sign();
  onStep('Sign once more, to check it gives the same address (2 of 2)');
  const accounts = await openOneTimeAccounts(owner, [first, await sign()]);
  requireWallet(config, owner);
  return accounts;
};

/** `client` reads the chain `chainId` names. */
export const readWalletFees = async (client: PublicClient, chainId: number) => {
  const [history, tip] = await Promise.all([
    client.getFeeHistory({ blockCount: 1, rewardPercentiles: [] }),
    client.estimateMaxPriorityFeePerGas().catch(() => 0n),
  ]);
  return walletFees(history.baseFeePerGas[history.baseFeePerGas.length - 1], tip, MOVE_CHAINS[chainId]);
};

export const switchTo = async (config: Config, owner: Address, chainId: number) => {
  if (requireWallet(config, owner).chainId !== chainId) await switchChain(config, { chainId });
};

export const sendFromWallet = async (
  config: Config,
  { client, chainId }: { client: PublicClient; chainId: number },
  owner: Address,
  tx: WalletTx,
  fallbackGas: bigint,
): Promise<Hex> => {
  const [fees, estimate] = await Promise.all([
    readWalletFees(client, chainId),
    client.estimateGas({ account: owner, ...tx }).catch(() => fallbackGas),
  ]);
  await switchTo(config, owner, chainId);
  return sendTransaction(config, {
    account: owner,
    connector: requireWallet(config, owner).connector,
    chainId,
    ...tx,
    ...(MOVE_CHAINS[chainId].walletPriced ? {} : fees),
    gas: withGasHeadroom(estimate),
  });
};

/** Certain that no transaction left the wallet. */
export class NotSent extends MoveRefusal {}

const isInsufficientFunds = (error: unknown): boolean =>
  /insufficient funds|exceeds the balance/i.test(error instanceof Error ? error.message : '');

/**
 * On Ethereum. Sends the one-transaction move from the user's own wallet, once the exact call works against the
 * chain. `NotSent` means nothing left it. Any other error means the wallet did not say, and then only
 * the pool's history knows. `onAsk` runs right before the wallet is asked.
 */
export const sendOwnMove = async (
  config: Config,
  client: PublicClient,
  owner: Address,
  tx: WalletTx,
  onAsk: () => void,
): Promise<Hex> => {
  const wouldFail = () => new NotSent('This would not go through right now. Nothing was sent. Try again in a moment.');
  await client.call({ account: owner, ...tx }).catch(() => {
    throw wouldFail();
  });
  const estimate = await client.estimateGas({ account: owner, ...tx }).catch(() => {
    throw wouldFail();
  });
  const gas = withGasHeadroom(estimate);
  const [fees, balance] = await Promise.all([
    readWalletFees(client, MOVE_CHAIN_ID),
    client.getBalance({ address: owner }),
  ]).catch(() => {
    throw new NotSent('Could not read the gas price. Nothing was sent. Try again.');
  });
  if (balance < gas * fees.maxFeePerGas) throw new NotSent(needsGasText(gas * fees.maxFeePerGas));
  const { connector } = await switchTo(config, owner, MOVE_CHAIN_ID)
    .then(() => requireWallet(config, owner))
    .catch((error: unknown) => {
      throw new NotSent(moveErrorText(error, 'Could not switch your wallet to Ethereum. Nothing was sent. Try again.'));
    });
  onAsk();
  try {
    return await sendTransaction(config, {
      account: owner,
      connector,
      chainId: MOVE_CHAIN_ID,
      ...tx,
      ...fees,
      gas,
    });
  } catch (error) {
    if (isUserRejection(error)) throw new NotSent('Cancelled in your wallet. Nothing was sent.');
    if (isInsufficientFunds(error)) throw new NotSent('This wallet needs more ETH for gas. Nothing was sent.');
    throw error;
  }
};

/**
 * The block where a one-transaction move this wallet sent ended without moving: it reverted, or
 * another transaction took its place. Null when not seen yet, and when it worked: then the pool's
 * history has it, and a history that does not show it is incomplete.
 */
export const failedMoveBlock = (
  client: Pick<PublicClient, 'waitForTransactionReceipt'>,
  hash: Hex,
): Promise<bigint | null> =>
  client.waitForTransactionReceipt({ hash, timeout: PENDING_LIMIT_MS }).then(
    ({ status, to, blockNumber }) =>
      status === 'success' && to && isAddressEqual(to, V1_MIGRATOR) ? null : blockNumber,
    () => null,
  );

const hasMigrator = async (client: Pick<PublicClient, 'getCode'>): Promise<boolean> => {
  const code = await client.getCode({ address: V1_MIGRATOR });
  return !!code && code !== '0x';
};

/** The gas to deploy the one-transaction contract, and the ETH the wallet has to hold for it. */
export const priceDeployment = async (client: PublicClient, owner: Address, tx: WalletTx) => {
  const [estimate, fees, balance] = await Promise.all([
    client.estimateGas({ account: owner, ...tx }),
    readWalletFees(client, MOVE_CHAIN_ID),
    client.getBalance({ address: owner }),
  ]).catch(() => {
    throw new MoveRefusal('This cannot be deployed right now. Try again.');
  });
  const gas = withGasHeadroom(estimate);
  return { gas, fees, balance, likely: (estimate * (fees.maxFeePerGas + fees.maxPriorityFeePerGas)) / 2n };
};

const CODE_READS = 10;
const CODE_WAIT_MS = 3_000;

/**
 * Puts the one-transaction contract on chain from the user's own wallet. Returns once its code is
 * there, whoever put it there: the receipt alone does not say that.
 */
export const deployMigrator = async (
  config: Config,
  client: PublicClient,
  owner: Address,
  tx: WalletTx,
  onStep: (text: string) => void,
): Promise<void> => {
  // The factory refuses only what already exists, so somebody else may have been first.
  if (await hasMigrator(client)) return;
  const { gas, fees, balance } = await priceDeployment(client, owner, tx);
  if (balance < gas * fees.maxFeePerGas) throw new MoveRefusal(needsGasText(gas * fees.maxFeePerGas));
  await switchTo(config, owner, MOVE_CHAIN_ID);
  const { connector } = requireWallet(config, owner);
  onStep('Confirm in your wallet');
  const hash = await sendTransaction(config, {
    account: owner,
    connector,
    chainId: MOVE_CHAIN_ID,
    ...tx,
    ...fees,
    gas,
  }).catch((error: unknown) => {
    if (isUserRejection(error)) throw new MoveRefusal('Cancelled in your wallet. Nothing was deployed.');
    throw new MoveRefusal('Your wallet did not confirm this. Check it, then try again.');
  });
  onStep('Deploying the contract');
  const receipt = await waitForOwnTx(client, hash, tx.to);
  onStep('Checking the contract');
  for (let read = 0; read < CODE_READS; read += 1) {
    if (await hasMigrator(client).catch(() => false)) return;
    if (receipt === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, CODE_WAIT_MS));
  }
  throw new MoveRefusal(
    receipt === 'failed'
      ? 'The transaction failed. The contract is not deployed.'
      : 'Not confirmed yet. Check your wallet, then try again.',
  );
};

export type OwnReceipt = 'success' | 'failed' | 'unknown';

/**
 * The outcome of a transaction this wallet sent. `unknown` means not seen yet, never that it
 * failed. A transaction the user sped up is still theirs; one they cancelled did not run.
 */
export const waitForOwnTx = async (
  client: PublicClient,
  hash: Hex,
  to: Address,
  timeout = 5 * 60_000,
): Promise<OwnReceipt> => {
  let cancelled = false;
  try {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout,
      onReplaced: ({ reason }) => {
        cancelled = reason !== 'repriced';
      },
    });
    if (cancelled || !receipt.to || !isAddressEqual(receipt.to, to)) return 'failed';
    return receipt.status === 'success' ? 'success' : 'failed';
  } catch {
    return 'unknown';
  }
};
