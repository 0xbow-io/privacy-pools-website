'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { isAddressEqual, type Address, type Hex, type PublicClient } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import { useAccountContext } from '~/hooks';
import { requirePlainWallet, type OneTimeAccounts } from './oneTime';
import { MoveRefusal } from './refusal';
import { isTargetFor, openTarget, type Target } from './target';
import { signForOneTime, signForV2Account } from './wallet';
import type { Destination } from './destination';

type OnStep = (text: string) => void;

/**
 * What was opened while the page is on screen, so several deposits ask for the same signature once.
 * In memory only. It goes with the wallet or the v1 account it was made for, and with the page.
 */
export const useMoveSession = () => {
  const config = useConfig();
  const { address } = useAccount();
  const { seed } = useAccountContext();
  const targets = useRef<Target[]>([]);
  const signed = useRef<{ owner: Address; signature: Hex } | null>(null);
  const oneTime = useRef<{ owner: Address; accounts: OneTimeAccounts } | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      targets.current = [];
      signed.current = null;
      oneTime.current = null;
    };
  }, []);

  useEffect(() => {
    const isMine = (owner: Address) => !!address && isAddressEqual(address, owner);
    targets.current = targets.current.filter(({ wallet }) => wallet === null || isMine(wallet));
    if (signed.current && !isMine(signed.current.owner)) signed.current = null;
    if (oneTime.current && !isMine(oneTime.current.owner)) oneTime.current = null;
  }, [address]);

  // The phrase's own v2 account is of the v1 account that was open.
  useEffect(() => {
    targets.current = [];
  }, [seed]);

  const clientFor = useCallback(
    (chainId: number): PublicClient => {
      const client = getPublicClient(config, { chainId }) as PublicClient | undefined;
      if (!client) throw new MoveRefusal('No connection to the network. Try again.');
      return client;
    },
    [config],
  );

  /** Opens the picked v2 account. Only the wallet's own one asks the wallet for a signature. */
  const unlock = useCallback(
    async (chainId: number, destination: Destination, onStep: OnStep): Promise<Target> => {
      const open = targets.current.find((target) => isTargetFor(target, chainId, destination, address));
      if (open) return open;
      const client = clientFor(chainId);
      onStep('Opening the v2 account');
      const opened = await openTarget({
        chainId,
        client,
        destination,
        wallet: address,
        phrase: seed,
        signWithWallet: async (owner) => {
          const known = signed.current;
          if (known && isAddressEqual(known.owner, owner)) return known.signature;
          const signature = await signForV2Account(config, client, owner, onStep);
          onStep('Opening your v2 account');
          if (mounted.current) signed.current = { owner, signature };
          return signature;
        },
      });
      if (mounted.current) targets.current = [...targets.current, opened];
      return opened;
    },
    [address, clientFor, config, seed],
  );

  /** The one-time addresses of the connected wallet. */
  const openOneTime = useCallback(
    async (chainId: number, onStep: OnStep): Promise<OneTimeAccounts> => {
      if (!address) throw new MoveRefusal('Connect the wallet that makes the one-time address.');
      const client = clientFor(chainId);
      const known = oneTime.current;
      if (known && isAddressEqual(known.owner, address)) {
        await requirePlainWallet(client, address);
        return known.accounts;
      }
      const accounts = await signForOneTime(config, client, address, onStep);
      if (mounted.current) oneTime.current = { owner: address, accounts };
      return accounts;
    },
    [address, clientFor, config],
  );

  return useMemo(() => ({ clientFor, unlock, openOneTime }), [clientFor, unlock, openOneTime]);
};

export type MoveSession = ReturnType<typeof useMoveSession>;
