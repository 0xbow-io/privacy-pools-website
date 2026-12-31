'use client';

import { useCallback } from 'react';
import { isAddressEqual, type Address, type Hex, type PublicClient } from 'viem';
import type { PoolInfo } from '~/config';
import type { generateWithdrawalProof, getMerkleProof } from '~/utils';
import { hasOneStep, NATIVE_ASSET, V1_MIGRATOR, type MoveAsset } from './config';
import { findPublished, roundedStart, type Landed } from './landing';
import {
  checkOneStepFee,
  isWorseQuote,
  migrateTx,
  oneStepWithdrawal,
  quoteOneStep,
  relayOneStep,
  toCalldataProof,
} from './oneStep';
import { readPendingMove, writePendingMove, type PendingMove } from './pending';
import { noteMove } from './queue';
import { MoveRefusal } from './refusal';
import { readMoveRoute, requireMinimum } from './route';
import { forgetTry, rememberTry, type Spend } from './settle';
import { NotSent, sendOwnMove } from './wallet';
import { isClearRefusal } from './withdrawal';
import type { Destination } from './destination';
import type { Ready } from './list';
import type { OneStepReview } from './review';
import type { Target } from './target';
import type { Run } from './useRun';
import type { Config } from 'wagmi';

type MerkleProof = Awaited<ReturnType<typeof getMerkleProof>>;

type Shared = {
  address: Address | undefined;
  config: Config;
  review: OneStepReview | null;
  setReview: (review: OneStepReview | null) => void;
  run: Run;
  setBusy: (text: string) => void;
  clientFor: (chainId: number) => PublicClient;
  requireSpendable: () => Ready;
  unlock: (chainId: number, destination: Destination) => Promise<Target>;
  currentLeaves: (
    rpc: PublicClient,
    pool: PoolInfo,
    label: bigint,
    commitment: bigint,
  ) => Promise<{ approval: MerkleProof; inclusion: MerkleProof }>;
  readySpend: (rpc: PublicClient, ready: Ready) => Promise<{ spend: Spend; lookBack: bigint } | null>;
  settle: (landed: Landed, asset: MoveAsset, current: PendingMove | null, spend: Spend) => void;
  prove: (
    rpc: PublicClient,
    pool: PoolInfo,
    amount: bigint,
    spend: Spend,
    withdrawal: { processooor: Address; data: Hex },
    approval: MerkleProof,
    inclusion: MerkleProof,
  ) => Promise<{
    proof: Awaited<ReturnType<typeof generateWithdrawalProof>>;
    published: bigint;
    scope: unknown;
  }>;
};

const NOTHING_SENT = 'Something went wrong. Nothing was sent. Try again.';

/** The move in one transaction, by a relayer or by the user's own wallet, as it was reviewed. */
export const useOneStep = ({
  address,
  clientFor,
  config,
  currentLeaves,
  prove,
  readySpend,
  requireSpendable,
  review,
  run,
  setBusy,
  setReview,
  settle,
  unlock,
}: Shared) =>
  useCallback(
    () =>
      run(
        'Preparing',
        async () => {
          const ready = requireSpendable();
          const { deposit, asset, pool } = ready;
          if (!hasOneStep(asset) || !review) throw new MoveRefusal('Pick the deposit again.');
          const { wallet, destination, amount } = review;
          const own = review.ownGasWei !== null;
          if (wallet && (!address || !isAddressEqual(address, wallet))) {
            throw new MoveRefusal('Your wallet changed. Nothing was sent. Skip this deposit, then pick it again.');
          }
          const rpc = clientFor(asset.chainId);
          const route = await readMoveRoute(rpc, asset);
          const opened = await unlock(asset.chainId, destination);
          if ((await opened.missing()).length > 0) {
            throw new MoveRefusal('The v2 account is not set up yet. Skip this deposit, then pick it again.');
          }
          const free = await readySpend(rpc, ready);
          if (!free) {
            setReview(null);
            return;
          }
          const { spend, lookBack } = free;
          const { label, hash } = deposit.lastCommitment;
          const { approval, inclusion } = await currentLeaves(rpc, pool, BigInt(label), BigInt(hash));

          // The relayer's quote is short-lived, so the one that is proved is asked for now.
          const quote = own ? review.quote : await quoteOneStep(asset.token ?? NATIVE_ASSET, amount, V1_MIGRATOR);
          if (isWorseQuote(quote, review.quote)) {
            setReview({ ...review, quote });
            throw new MoveRefusal('The fee went up. Check it and confirm again.');
          }
          const { received } = quote;
          requireMinimum(received, route.minimum, asset);

          setBusy('Proving');
          const prepared = await opened.prepare(asset, {
            amount: received,
            // All there is, so the shares give way to rate movement, never the fee.
            available: received,
            vettingFeeBps: route.vettingFeeBps,
          });
          checkOneStepFee(amount, prepared.needed, quote);
          const withdrawal = oneStepWithdrawal(prepared.tx, V1_MIGRATOR, quote.feeRecipient);
          const { proof, published, scope } = await prove(rpc, pool, amount, spend, withdrawal, approval, inclusion);
          const calldataProof = toCalldataProof(proof as unknown as Parameters<typeof toCalldataProof>[0]);

          const record: PendingMove = {
            chainId: asset.chainId,
            symbol: asset.symbol,
            received,
            recipient: null,
            ...(destination.kind === 'wallet' ? {} : { destination }),
            published,
            fromBlock: roundedStart(await rpc.getBlockNumber({ cacheTime: 0 }), asset.chainId),
            startedAt: Date.now(),
            landed: false,
          };

          if (own && wallet) {
            setBusy('Checking the transaction');
            const tx = migrateTx(withdrawal, calldataProof, BigInt(scope as bigint));
            const sent: PendingMove = { ...record, sender: wallet };
            rememberTry(sent, spend);
            try {
              const moveTx = await sendOwnMove(config, rpc, wallet, tx, () => {
                setBusy('Confirm in your wallet');
                // Written first: a page closed with the prompt open still knows what to look for.
                writePendingMove(sent);
                void noteMove(sent, spend.parentCommitment);
              });
              writePendingMove({ ...sent, moveTx });
            } catch (error) {
              if (error instanceof NotSent) {
                forgetTry(sent);
                writePendingMove(null);
                throw error;
              }
              // The wallet did not say. The record stays, and the history decides.
            }
            setReview(null);
            return;
          }

          setBusy('Sending');
          rememberTry(record, spend);
          writePendingMove(record);
          await noteMove(record, spend.parentCommitment);
          const outcome = await relayOneStep(withdrawal, calldataProof, BigInt(scope as bigint)).catch(
            (error: unknown) => (error instanceof Error ? error : new Error('No answer from the relayer')),
          );
          if (isClearRefusal(outcome)) {
            // It can also be a broadcast that failed halfway. Null when that could not be read: then
            // the record stays, and keeps looking.
            const sought = { published, spent: spend.spent };
            const history = await findPublished(rpc, asset, sought, lookBack).catch(() => null);
            if (history?.landed) {
              setReview(null);
              // The watcher may have been first.
              if (readPendingMove() === record) settle(history.landed, asset, record, spend);
              return;
            }
            if (history) {
              forgetTry(record);
              writePendingMove(null);
              // The proof fixes the fee, so another try needs a new quote and a new proof.
              setReview({ ...review, quote: await quoteOneStep(asset.token ?? NATIVE_ASSET, amount, V1_MIGRATOR) });
              throw new MoveRefusal('The relayer refused this. Nothing was sent. Check the fee, then try again.');
            }
          }
          setReview(null);
        },
        NOTHING_SENT,
      ),
    [
      address,
      clientFor,
      config,
      currentLeaves,
      prove,
      readySpend,
      requireSpendable,
      review,
      run,
      setBusy,
      setReview,
      settle,
      unlock,
    ],
  );
