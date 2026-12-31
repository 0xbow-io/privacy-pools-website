'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddressEqual,
  maxUint256,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { chainData, getBrevisAspLeavesConfig, type PoolInfo } from '~/config';
import { useAccountContext } from '~/hooks';
import type { BrevisAspLeavesResponse, MtLeavesResponse, ProofRelayerPayload, WithdrawalRelayerPayload } from '~/types';
import {
  aspClient,
  createWithdrawalSecrets,
  generateWithdrawalProof,
  getContext,
  getMerkleProof,
  getScope,
  mergeAndSortAspLeaves,
  prepareWithdrawalProofInput,
  relayerClient,
  verifyWithdrawalProof,
} from '~/utils';
import { spentHash } from '~/utils/ambire';
import { fetchCommitQuote } from '~/utils/quotePhases';
import { assertWithdrawable } from '~/utils/selectedPoolAccount';
import { amountText, readAmount } from './amount';
import { depositTarget, MOVE_CHAINS, type MoveAsset } from './config';
import { DEPOSIT_GAS, gasReserve, isExpiredQuote, planShield, type ShieldPlan, type WalletTx } from './deposit';
import { earlierBlocks, findPublished, roundedStart, type Landed } from './landing';
import { findOneTimeAccount, returnFromOneTime, sendFromOneTime } from './oneTime';
import { assetOf, destinationOf, readPendingMove, writePendingMove, type PendingMove } from './pending';
import { noteMove } from './queue';
import { MoveRefusal } from './refusal';
import { registerAccount } from './register';
import { isOneStep, quoteFrom, quoteParams, readOneTimeReserve, type AnyReview } from './review';
import { readMoveRoute, requireMinimum } from './route';
import { addShielded, dropLaterAt } from './saved';
import { forgetTry, overtakenText, rememberTry, settleLanding, type Spend } from './settle';
import { useOneStep } from './useOneStep';
import { usePendingMove } from './usePendingMove';
import { useRun } from './useRun';
import { readWalletFees, sendFromWallet, switchTo, waitForOwnTx } from './wallet';
import { afterFee, checkCommitment, checkFee, isClearRefusal, readApprovalRoot } from './withdrawal';
import type { Destination } from './destination';
import type { Ready } from './list';
import type { MoveSession } from './useMoveSession';

type Shield = ShieldPlan & { vettingFeeBps: bigint; wanted: bigint };

/** Who makes the v2 deposit. */
type Sender = {
  address: Address;
  /** The connected wallet, which sets up its v2 account. */
  wallet: Address;
  oneTime: boolean;
  switchChain: () => Promise<void>;
  /** `keep` hears the hash before the transaction goes out, when it is signed here. */
  send: (tx: WalletTx, keep: (hash: Hex | null) => void) => Promise<Hex>;
  /** From a one-time address to the wallet that made it. */
  giveBack?: () => Promise<Hex>;
};

/** How many times a proof waits for v1's approval list to match the chain. */
const LIST_RETRIES = 8;
const LIST_WAIT_MS = 5_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One deposit on its way, or the move that a reload found. Both are one at a time. */
export const useMoveToV2 = ({
  ready,
  review: agreed,
  relayerUrl,
  session,
}: {
  /** Null when only the saved move is known. */
  ready: Ready | null;
  /** What the user confirmed for it. */
  review: AnyReview | null;
  relayerUrl: string;
  session: MoveSession;
}) => {
  const config = useConfig();
  const { address, isConnected } = useAccount();
  const pending = usePendingMove();
  const queryClient = useQueryClient();
  const { accountService, addWithdrawal, isScopeComplete, poolAccountsByChainScope, seed } = useAccountContext();
  const { busy, setBusy, problem, setProblem, run } = useRun();
  const { clientFor } = session;

  const [review, setReview] = useState<AnyReview | null>(agreed);
  const [needsRegistration, setNeedsRegistration] = useState(false);
  const [shield, setShield] = useState<Shield | null>(null);
  const [done, setDone] = useState<{ asset: MoveAsset; amount: bigint; destination: Destination } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  /** What to shield, when it is not all that arrived. Kept here so a rejected signature does not clear it. */
  const [typedShield, setTypedShield] = useState('');
  const cachedListIsGood = useRef(true);

  // A plan belongs to the wallet it was made for.
  useEffect(() => {
    setShield(null);
    setNeedsRegistration(false);
  }, [address]);

  // The review is of the v1 account that was open.
  const reviewedSeed = useRef(seed);
  useEffect(() => {
    if (reviewedSeed.current === seed) return;
    reviewedSeed.current = seed;
    setReview(null);
    setShield(null);
  }, [seed]);

  const unlock = useCallback(
    (chainId: number, destination: Destination) => session.unlock(chainId, destination, setBusy),
    [session, setBusy],
  );

  /** The deposit as v1 has it now, in the pool it was picked from. */
  const requireDeposit = useCallback(() => {
    if (!ready) throw new MoveRefusal('Pick the deposit again.');
    const { deposit, asset, pool } = ready;
    const live = (poolAccountsByChainScope[`${pool.chainId}-${pool.scope}`] ?? []).find(
      ({ label }) => label === deposit.label,
    );
    if (
      deposit.chainId !== asset.chainId ||
      deposit.scope !== pool.scope ||
      pool.chainId !== asset.chainId ||
      !isAddressEqual(pool.address, asset.v1Pool) ||
      live?.lastCommitment.hash !== deposit.lastCommitment.hash
    ) {
      throw new MoveRefusal('This deposit changed. Pick it again.');
    }
    // As it was when picked: the status is read again after each move. The approval itself is checked below.
    assertWithdrawable(deposit);
    return ready;
  }, [poolAccountsByChainScope, ready]);

  // ---- the v1 withdrawal ----

  const getQuote = useMemo(() => quoteFrom(relayerUrl), [relayerUrl]);

  /**
   * Goes on from a withdrawal of this deposit that landed. It may be an earlier try, also one for
   * another amount: then the screen follows that one, or says what happened when it is not ours.
   */
  const settle = useCallback(
    (landed: Landed, asset: MoveAsset, current: PendingMove | null, spend: Spend) => {
      const move = settleLanding(
        landed,
        current,
        (withdrawal) => {
          if (accountService) addWithdrawal(accountService, withdrawal);
        },
        spend,
      );
      writePendingMove(move);
      setReview(null);
      if (!move) throw new MoveRefusal(overtakenText(landed.value, asset));
    },
    [accountService, addWithdrawal],
  );

  /** v1's lists, and the approval path in them, once they agree with the chain. */
  const currentLeaves = useCallback(
    async (rpc: PublicClient, pool: PoolInfo, label: bigint, commitment: bigint) => {
      const { chainId } = pool;
      const scope = pool.scope.toString();
      const { aspUrl } = chainData[chainId];
      // On BNB Chain v1's approvals come from two lists, and its contract holds the root of both.
      const second = getBrevisAspLeavesConfig(pool);
      const readLists = async () => {
        const [lists, more] = await Promise.all([
          aspClient.fetchMtLeaves(aspUrl, chainId, scope),
          second ? aspClient.fetchBrevisAspLeaves(second.baseUrl) : undefined,
        ]);
        return { ...lists, brevisAspLeaves: more?.aspLeaves };
      };
      // The lists the account was checked against, when they are still here.
      const readCached = () => {
        const lists = queryClient.getQueryData<MtLeavesResponse>(['asp_mt_leaves', chainId, scope, aspUrl]);
        const more = second && queryClient.getQueryData<BrevisAspLeavesResponse>(['brevis_asp_leaves', second.baseUrl]);
        return lists && (!second || more) ? { ...lists, brevisAspLeaves: more?.aspLeaves } : undefined;
      };
      let leaves = cachedListIsGood.current ? readCached() : undefined;
      for (let attempt = 0; attempt < LIST_RETRIES; attempt += 1) {
        leaves ??= await readLists();
        const approved = (
          second ? (mergeAndSortAspLeaves(leaves.aspLeaves, leaves.brevisAspLeaves) ?? []) : leaves.aspLeaves
        ).map(BigInt);
        const state = leaves.stateTreeLeaves.map(BigInt);
        if (approved.includes(label) && state.includes(commitment)) {
          const [approval, root] = await Promise.all([
            getMerkleProof(approved, label),
            readApprovalRoot(rpc, getAddress(pool.entryPointAddress)),
          ]);
          if (approval.root === root) return { approval, inclusion: await getMerkleProof(state, commitment) };
        }
        leaves = undefined;
        cachedListIsGood.current = false;
        setBusy('Waiting for v1 to update');
        await pause(LIST_WAIT_MS);
      }
      throw new MoveRefusal('v1 is still updating. Nothing was sent. Try again in a few minutes.');
    },
    [queryClient, setBusy],
  );

  /**
   * What a withdrawal of this deposit spends, once it is sure that no earlier one landed. Null when
   * one did, and the screen goes on with that one.
   */
  const readySpend = useCallback(
    async (
      rpc: PublicClient,
      { deposit: { lastCommitment }, asset }: Ready,
    ): Promise<{ spend: Spend; lookBack: bigint } | null> => {
      if (!accountService) throw new MoveRefusal('Pick the deposit again.');
      const secrets = await createWithdrawalSecrets(accountService, lastCommitment);
      const spend: Spend = { parentCommitment: lastCommitment, ...secrets, spent: spentHash(lastCommitment) };
      const head = await rpc.getBlockNumber({ cacheTime: 0 });
      const lookBack = roundedStart(head, asset.chainId) - earlierBlocks(asset.chainId);
      const { landed } = await findPublished(rpc, asset, { spent: spend.spent }, lookBack);
      if (!landed) return { spend, lookBack };
      settle(landed, asset, null, spend);
      return null;
    },
    [accountService, settle],
  );

  /** v1's own withdrawal proof, for `amount`. It binds `withdrawal`, so nobody can change it. */
  const prove = useCallback(
    async (
      rpc: PublicClient,
      pool: PoolInfo,
      amount: bigint,
      { parentCommitment: commitment, secret, nullifier }: Spend,
      withdrawal: { processooor: Address; data: Hex },
      approval: Awaited<ReturnType<typeof getMerkleProof>>,
      inclusion: Awaited<ReturnType<typeof getMerkleProof>>,
    ) => {
      const scope = await getScope(rpc as Parameters<typeof getScope>[0], pool.address);
      const context = await getContext(withdrawal, scope as Parameters<typeof getContext>[1]);
      approval.index = Number.isNaN(approval.index) ? 0 : approval.index; // SDK: a one-leaf tree gives NaN
      const proof = await generateWithdrawalProof(
        commitment,
        prepareWithdrawalProofInput(commitment, amount, inclusion, approval, BigInt(context), secret, nullifier),
      );
      if (!(await verifyWithdrawalProof(proof))) throw new Error('Proof verification failed');
      return { proof, published: BigInt(proof.publicSignals[0]), scope };
    },
    [],
  );

  /** Refuses a deposit that cannot leave v1 now, or an account that may not know it was spent. */
  const requireSpendable = useCallback((): Ready => {
    if (!accountService) throw new MoveRefusal('Pick the deposit again.');
    const found = requireDeposit();
    // Another tab may have started one.
    if (readPendingMove()) throw new MoveRefusal('Another move is under way. Finish it first.');
    if (!isScopeComplete(found.pool.scope)) {
      throw new MoveRefusal('Your v1 account did not load completely. Reload it, then try again.');
    }
    return found;
  }, [accountService, isScopeComplete, requireDeposit]);

  const oneStepReview = review && isOneStep(review) ? review : null;
  const moveInOneStep = useOneStep({
    address,
    config,
    review: oneStepReview,
    setReview,
    clientFor,
    currentLeaves,
    prove,
    readySpend,
    requireSpendable,
    run,
    setBusy,
    settle,
    unlock,
  });

  const withdrawToAddress = useCallback(
    () =>
      run(
        'Preparing',
        async () => {
          if (!review || isOneStep(review)) throw new MoveRefusal('Pick the deposit again.');
          const ready = requireSpendable();
          const { deposit, asset, pool } = ready;
          const { chainId } = asset;
          const rpc = clientFor(chainId);
          const { recipient, destination, amount, oneTime } = review;
          const { minimum } = await readMoveRoute(rpc, asset);
          // Asked again: nothing leaves v1 for an account that is not the one in the review.
          if (oneTime || destination.kind !== 'wallet') await (await unlock(chainId, destination)).missing();
          const commitment = deposit.lastCommitment;
          const free = await readySpend(rpc, ready);
          if (!free) return;
          const { spend, lookBack } = free;
          const { approval, inclusion } = await currentLeaves(
            rpc,
            pool,
            BigInt(commitment.label),
            BigInt(commitment.hash),
          );

          // Signed for a minute only, so it is asked for right before the proof.
          setBusy('Getting the fee');
          const quote = await fetchCommitQuote(getQuote, quoteParams(pool, amount), recipient, Number(review.feeBps));
          if (quote.kind === 'fee-increased') {
            const feeBps = checkFee(quote.price.feeBPS);
            setReview({ ...review, feeBps, received: afterFee(amount, feeBps) });
            throw new MoveRefusal('The fee went up. Check it and confirm again.');
          }
          const feeCommitment = checkCommitment(quote.feeCommitment, recipient, review.feeBps);
          const received = afterFee(amount, checkFee(quote.price.feeBPS));
          requireMinimum(received, minimum, asset);

          setBusy('Proving');
          const withdrawal = {
            processooor: getAddress(pool.entryPointAddress),
            data: feeCommitment.withdrawalData as `0x${string}`,
          };
          const { proof, published, scope } = await prove(rpc, pool, amount, spend, withdrawal, approval, inclusion);

          setBusy('Sending');
          const fromBlock = roundedStart(await rpc.getBlockNumber({ cacheTime: 0 }), chainId);
          const record: PendingMove = {
            chainId: asset.chainId,
            symbol: asset.symbol,
            received,
            recipient,
            ...(oneTime ? { oneTime } : {}),
            ...(destination.kind === 'wallet' ? {} : { destination }),
            published,
            fromBlock,
            startedAt: Date.now(),
            landed: false,
          };
          rememberTry(record, spend);
          // Written first: a page closed from here on still knows what to look for.
          writePendingMove(record);
          await noteMove(record, commitment);
          const outcome = await relayerClient
            .relay(relayerUrl, {
              withdrawal: withdrawal as WithdrawalRelayerPayload,
              proof: proof.proof as unknown as ProofRelayerPayload,
              publicSignals: proof.publicSignals as unknown as string[],
              scope: scope.toString(),
              chainId,
              feeCommitment,
            })
            .catch((error: unknown) => (error instanceof Error ? error : new Error('No answer from the relayer')));
          // Anything but a clear no may still land, and then the pool's history says which it was.
          if (isClearRefusal(outcome)) {
            cachedListIsGood.current = false;
            // It may have landed all the same, or an earlier try did. Null when that could not be read:
            // then the record stays, and keeps looking.
            const history = await findPublished(rpc, asset, { published, spent: spend.spent }, lookBack).catch(
              () => null,
            );
            if (history?.landed) {
              // The watcher may have been first.
              if (readPendingMove() === record) settle(history.landed, asset, record, spend);
              setReview(null);
              return;
            }
            if (history) {
              forgetTry(record);
              writePendingMove(null);
              throw new MoveRefusal('The relayer refused this. Nothing was sent. Try again.');
            }
          }
          setReview(null);
        },
        'Something went wrong. Nothing was sent. Try again.',
      ),
    [
      clientFor,
      currentLeaves,
      getQuote,
      prove,
      readySpend,
      relayerUrl,
      requireSpendable,
      review,
      run,
      setBusy,
      settle,
      unlock,
    ],
  );

  const withdraw = oneStepReview ? moveInOneStep : withdrawToAddress;

  // ---- the v2 shield ----

  /** Who shields: the wallet the withdrawal went to, or the key of the one-time address. */
  const requireSender = useCallback(
    async (move: PendingMove): Promise<Sender> => {
      const { chainId, recipient } = move;
      if (!recipient) throw new MoveRefusal('This one is shielded already.');
      const rpc = clientFor(chainId);
      if (!move.oneTime) {
        if (!address || !isAddressEqual(address, recipient)) {
          throw new MoveRefusal('Connect the wallet the withdrawal went to.');
        }
        return {
          address,
          wallet: address,
          oneTime: false,
          switchChain: () => switchTo(config, address, chainId),
          send: (tx) => sendFromWallet(config, { client: rpc, chainId }, address, tx, DEPOSIT_GAS),
        };
      }
      if (!address) throw new MoveRefusal('Connect the wallet that made the one-time address.');
      const labels = Object.values(poolAccountsByChainScope)
        .flat()
        .filter((deposit) => deposit.chainId === chainId)
        .map(({ label }) => BigInt(label));
      if (labels.length === 0) {
        throw new MoveRefusal('Sign in to the v1 account this move started from, then continue.');
      }
      const account = findOneTimeAccount(await session.openOneTime(chainId, setBusy), chainId, labels, recipient);
      if (!account) {
        throw new MoveRefusal('This wallet and v1 account did not make this one-time address. Try the others you use.');
      }
      return {
        address: account.address,
        wallet: address,
        oneTime: true,
        switchChain: async () => {},
        send: (tx, keep) => sendFromOneTime(rpc, chainId, account, tx, keep),
        giveBack: () => returnFromOneTime(rpc, chainId, account, address),
      };
    },
    [address, clientFor, config, poolAccountsByChainScope, session, setBusy],
  );

  const planFor = useCallback(
    async (move: PendingMove, { address: owner, oneTime }: Sender, wanted: bigint): Promise<Shield> => {
      const { chainId } = move;
      const rpc = clientFor(chainId);
      const asset = assetOf(move);
      const { token } = asset;
      const route = await readMoveRoute(rpc, asset);
      const [gasBalance, tokenBalance, reserve] = await Promise.all([
        rpc.getBalance({ address: owner }),
        token
          ? rpc.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [owner] })
          : Promise.resolve(0n),
        oneTime
          ? readOneTimeReserve(rpc, chainId)
          : readWalletFees(rpc, chainId).then((fees) =>
              gasReserve(DEPOSIT_GAS, fees.maxFeePerGas, MOVE_CHAINS[chainId]),
            ),
      ]);
      const plan = planShield({
        received: wanted,
        native: token === null,
        tokenBalance,
        gasBalance,
        gasCoin: MOVE_CHAINS[chainId].gasCoin,
        reserve,
      });
      // All that arrived gives way to gas. An amount the user typed is that amount.
      if (wanted !== move.received && plan.amount < wanted) {
        throw new MoveRefusal(`This wallet can shield ${amountText(plan.available, asset)} at most.`);
      }
      if (plan.amount < route.minimum) {
        throw new MoveRefusal(
          `That is below the ${amountText(route.minimum, asset)} v2 minimum. Your funds stay where they are.`,
        );
      }
      return { ...plan, wanted, vettingFeeBps: route.vettingFeeBps };
    },
    [clientFor],
  );

  /** What the user wants to shield. A one-time address is emptied: nobody else uses it. */
  const wantedOf = useCallback(
    (move: PendingMove): bigint => {
      if (move.oneTime || typedShield.trim() === '') return move.received;
      const { amount, problem } = readAmount(typedShield, maxUint256, assetOf(move));
      if (amount === undefined) throw new MoveRefusal(problem);
      return amount;
    },
    [typedShield],
  );

  /** Opens the account, then shows either what is missing or what will be shielded. */
  const continueToShield = useCallback(
    () =>
      run(
        'Checking v2',
        async () => {
          const move = readPendingMove();
          if (!move?.landed) return;
          const wanted = wantedOf(move);
          const sender = await requireSender(move);
          await readMoveRoute(clientFor(move.chainId), assetOf(move));
          const opened = await unlock(move.chainId, destinationOf(move));
          if ((await opened.missing()).length > 0) {
            setNeedsRegistration(true);
            return;
          }
          setBusy('Checking your balance');
          setShield(await planFor(move, sender, wanted));
        },
        'Something went wrong. Nothing was sent. Try again.',
      ),
    [clientFor, planFor, requireSender, run, setBusy, unlock, wantedOf],
  );

  const register = useCallback(
    () =>
      run(
        'Checking your v2 account',
        async () => {
          const move = readPendingMove();
          if (!move) return;
          const { chainId } = move;
          const wanted = wantedOf(move);
          const sender = await requireSender(move);
          const owner = sender.wallet;
          const rpc = clientFor(chainId);
          const opened = await unlock(chainId, destinationOf(move));
          await registerAccount(config, rpc, opened, owner, setBusy);
          setNeedsRegistration(false);
          setShield(await planFor(move, sender, wanted));
        },
        'Something went wrong. Check your wallet, then try again.',
      ),
    [clientFor, config, planFor, requireSender, run, setBusy, unlock, wantedOf],
  );

  const followShield = useCallback(
    async (move: PendingMove, amount: bigint) => {
      setBusy('Shielding');
      setUnconfirmed(false);
      const outcome = await waitForOwnTx(clientFor(move.chainId), move.shieldTx!, depositTarget(assetOf(move)));
      if (outcome === 'success') {
        // Another tab may have been first.
        if (readPendingMove()?.shieldTx === move.shieldTx) {
          const { chainId, symbol, destination } = move;
          addShielded({ chainId, symbol, amount, ...(destination ? { destination } : {}) });
          writePendingMove(null);
        }
        setDone({ asset: assetOf(move), amount, destination: destinationOf(move) });
        return;
      }
      if (outcome === 'unknown') {
        setUnconfirmed(true);
        return;
      }
      writePendingMove({ ...move, shieldTx: undefined, shieldAmount: undefined });
      setShield(null);
      throw new MoveRefusal('The shield did not go through. Your funds are still there. Try again.');
    },
    [clientFor, setBusy],
  );

  const confirmShield = useCallback(
    () =>
      run(
        'Preparing',
        async () => {
          const move = readPendingMove();
          if (!move?.landed || move.shieldTx || !shield) return;
          const { chainId } = move;
          const sender = await requireSender(move);
          const owner = sender.address;
          const rpc = clientFor(chainId);
          const asset = assetOf(move);
          const opened = await unlock(chainId, destinationOf(move));
          if ((await opened.missing()).length > 0) {
            setShield(null);
            setNeedsRegistration(true);
            return;
          }
          const plan = await planFor(move, sender, shield.wanted);
          if (plan.amount < shield.amount) {
            // Gas went up, or the balance went down. The amount on screen is the one that is sent.
            setShield(plan);
            throw new MoveRefusal('The amount changed. Check it and confirm again.');
          }
          await sender.switchChain();

          for (let attempt = 0; ; attempt += 1) {
            setBusy('Proving');
            try {
              const { tx, spendCap } = await opened.prepare(asset, {
                amount: shield.amount,
                available: plan.available,
                vettingFeeBps: plan.vettingFeeBps,
              });
              if (asset.token) await approve(rpc, chainId, owner, asset.token, depositTarget(asset), spendCap);
              setBusy('Checking');
              await simulate(rpc, owner, tx);
              setBusy(sender.oneTime ? 'Shielding' : 'Confirm in your wallet');
              const withShield = (shieldTx: Hex) => ({ ...move, shieldTx, shieldAmount: shield.amount });
              // Kept before it goes out, so a page that dies in between still finds it.
              const keep = (hash: Hex | null) => writePendingMove(hash ? withShield(hash) : move);
              const sent = withShield(await sender.send(tx, keep));
              writePendingMove(sent);
              await followShield(sent, shield.amount);
              return;
            } catch (error) {
              if (attempt > 0 || !isExpiredQuote(error)) throw error;
            }
          }
        },
        'Something went wrong. Check your wallet before you try again.',
      ),
    // `approve` and `simulate` are plain functions of their arguments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clientFor, config, followShield, planFor, requireSender, run, shield, unlock],
  );

  const approve = async (
    rpc: PublicClient,
    chainId: number,
    owner: Address,
    token: Address,
    router: Address,
    amount: bigint,
  ) => {
    const allowance = () =>
      rpc.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [owner, router] });
    const current = await allowance();
    if (current >= amount) return;
    // USDT refuses to change one non-zero allowance into another.
    const values = current > 0n ? [0n, amount] : [amount];
    for (const value of values) {
      setBusy(value === 0n ? 'Confirm in your wallet: clear the old approval' : 'Confirm the approval in your wallet');
      const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [router, value] });
      const hash = await sendFromWallet(
        config,
        { client: rpc, chainId },
        owner,
        { to: token, data, value: 0n },
        80_000n,
      );
      setBusy('Approving');
      const outcome = await waitForOwnTx(rpc, hash, token);
      if (outcome === 'unknown') throw new MoveRefusal('Not confirmed yet. Check your wallet, then try again.');
      if (outcome === 'failed') throw new MoveRefusal('The approval did not go through. Try again.');
    }
    // Some wallets let the user lower it.
    if ((await allowance()) < amount) throw new MoveRefusal('The approval is lower than the amount. Try again.');
  };

  /** Asked twice before giving up: a node can lag one block behind the approval. */
  const simulate = async (
    rpc: PublicClient,
    owner: Address,
    tx: { to: Address; data: `0x${string}`; value: bigint },
  ) => {
    try {
      await rpc.call({ account: owner, ...tx });
    } catch {
      await pause(3_000);
      await rpc.call({ account: owner, ...tx }).catch((error: unknown) => {
        if (isExpiredQuote(error)) throw error;
        throw new MoveRefusal('v2 would not take this deposit right now. Nothing was sent. Try again in a minute.');
      });
    }
  };

  /** A shield that was sent before a reload, or that took long to confirm. */
  /** A move in one transaction that landed is shielded: there is nothing left to do. */
  const finishDirect = useCallback(() => {
    const move = readPendingMove();
    if (!move?.landed || move.recipient) return;
    const { chainId, symbol, received, destination, sender } = move;
    addShielded({
      chainId,
      symbol,
      amount: received,
      ...(destination ? { destination } : {}),
      ...(sender ? {} : { unsaved: true }),
    });
    writePendingMove(null);
  }, []);

  const shieldAgain = useCallback(() => {
    const move = readPendingMove();
    if (move) writePendingMove({ ...move, shieldTx: undefined, shieldAmount: undefined });
    setUnconfirmed(false);
    setShield(null);
  }, []);

  const checkShield = useCallback(
    () =>
      run(
        'Shielding',
        async () => {
          const move = readPendingMove();
          if (move?.shieldTx) await followShield(move, move.shieldAmount ?? move.received);
        },
        'Could not check it. Try again.',
      ),
    [followShield, run],
  );
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    if (readPendingMove()?.shieldTx) void checkShield();
  }, [checkShield]);

  /** Empties a one-time address into the wallet that made it. True once it arrived. */
  const giveBack = useCallback(async (): Promise<boolean> => {
    let returned = false;
    await run(
      'Preparing',
      async () => {
        const move = readPendingMove();
        if (!move?.landed || !move.oneTime) return;
        const refuse = () => {
          throw new MoveRefusal('A shield is on its way. Wait for it first.');
        };
        if (move.shieldTx) refuse();
        const sender = await requireSender(move);
        // The signatures take a while: another tab may have sent the shield since.
        const now = readPendingMove();
        if (!sender.giveBack || now?.published !== move.published) return;
        if (now.shieldTx) refuse();
        setBusy('Sending');
        const hash = await sender.giveBack();
        setBusy('Waiting for confirmation');
        const outcome = await waitForOwnTx(clientFor(move.chainId), hash, sender.wallet);
        if (outcome === 'unknown') throw new MoveRefusal('Sent, but not confirmed yet. Check your wallet in a minute.');
        if (outcome === 'failed')
          throw new MoveRefusal('That did not go through. Your funds are still there. Try again.');
        // That was all the address held, so parts of the deposit put aside there came back too.
        dropLaterAt(move);
        if (readPendingMove()?.published === move.published) writePendingMove(null);
        setShield(null);
        returned = true;
      },
      'Something went wrong. Check your wallet before you try again.',
    );
    return returned;
  }, [clientFor, requireSender, run, setBusy]);

  const clearShield = useCallback(() => setShield(null), []);

  return {
    address: isConnected ? address : undefined,
    signedIn: seed !== null,
    ready,
    pending,
    busy,
    problem,
    setProblem,
    typedShield,
    setTypedShield,
    clearShield,
    review,
    needsRegistration,
    shield,
    done,
    unconfirmed,
    withdraw,
    continueToShield,
    register,
    confirmShield,
    checkShield,
    shieldAgain,
    finishDirect,
    giveBack,
  };
};
