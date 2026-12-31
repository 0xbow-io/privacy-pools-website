// Creates a v2 account from the connected wallet, when it does not exist yet.
import { MoveRefusal } from './refusal';
import { sendFromWallet, switchTo, waitForOwnTx } from './wallet';
import type { Target } from './target';
import type { Address, PublicClient } from 'viem';
import type { Config } from 'wagmi';

/** `client` reads the chain the account was opened on. */
export const registerAccount = async (
  config: Config,
  client: PublicClient,
  opened: Target,
  wallet: Address,
  onStep: (text: string) => void,
): Promise<void> => {
  const { chainId } = opened;
  await switchTo(config, wallet, chainId);
  // Read again before each one: another tab, or the v2 app, may have done it since.
  let both = false;
  for (let step = 0; step < 2; step += 1) {
    const [next, ...rest] = await opened.missing();
    if (!next) break;
    if (rest.length > 0) both = true;
    onStep(both ? `Confirm in your wallet (${step + 1} of 2)` : 'Confirm in your wallet');
    const hash = await sendFromWallet(config, { client, chainId }, wallet, next, opened.registrationGas);
    onStep('Creating the v2 account');
    const receipt = await waitForOwnTx(client, hash, next.to);
    if (receipt === 'unknown') throw new MoveRefusal('Not confirmed yet. Check your wallet, then continue.');
    if (receipt === 'failed') throw new MoveRefusal('That transaction did not go through. Try again.');
  }
  if ((await opened.missing()).length > 0) {
    throw new MoveRefusal('Not confirmed yet. Wait a moment, then continue.');
  }
};
