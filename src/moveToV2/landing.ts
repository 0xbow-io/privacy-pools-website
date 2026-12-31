// Did the withdrawal land? Answered from the pool's public events for a range of blocks, matched
// here. No request names the withdrawal, its hash or the commitment it published.
import { parseAbiItem, type Address, type Hex, type PublicClient } from 'viem';
import { MOVE_CHAINS } from './config';

const WITHDRAWN = parseAbiItem(
  'event Withdrawn(address indexed _processooor, uint256 _value, uint256 _spentNullifier, uint256 _newCommitment)',
);

/** Blocks per request. */
const STEP = 2_000n;
/** On chains with many more blocks. */
const LONG_STEP = 10_000n;

/** Blocks on this chain in the time Ethereum takes for `slots` of its own. */
export const blocksIn = (chainId: number, slots: bigint): bigint => slots * MOVE_CHAINS[chainId].blocksPerSlot;

/** 20 to 40 minutes back, on a round number. */
export const roundedStart = (head: bigint, chainId: number): bigint => {
  const unit = blocksIn(chainId, 100n);
  return (head / unit) * unit - unit;
};
/** Where to look for an earlier try of the same withdrawal: hours before this one. */
export const earlierBlocks = (chainId: number): bigint => blocksIn(chainId, 1_900n);
/** Where to stop looking for a relayed withdrawal: far longer than one can take. */
export const relayedBlocks = (chainId: number): bigint => blocksIn(chainId, 4_000n);

/** `published` is the commitment it left, which says how much of the deposit stays. */
export type Landed = { transactionHash: Hex; blockNumber: bigint; value: bigint; published: bigint };

/**
 * Looks from `fromBlock` to the head, or to `last`, for the withdrawal that published this commitment
 * or, for any amount, spent this note. `upTo` is the last block the answer covers.
 */
export const findPublished = async (
  client: Pick<PublicClient, 'getLogs' | 'getBlockNumber'>,
  { chainId, v1Pool }: { chainId: number; v1Pool: Address },
  { published, spent }: { published?: bigint; spent?: bigint },
  fromBlock: bigint,
  last?: bigint,
): Promise<{ landed: Landed | null; upTo: bigint }> => {
  const head = await client.getBlockNumber({ cacheTime: 0 });
  const upTo = last !== undefined && last < head ? last : head;
  const step = MOVE_CHAINS[chainId].blocksPerSlot > 1n ? LONG_STEP : STEP;
  for (let from = fromBlock; from <= upTo; from += step) {
    const to = from + step - 1n;
    const logs = await client.getLogs({
      address: v1Pool,
      event: WITHDRAWN,
      fromBlock: from,
      toBlock: to < upTo ? to : upTo,
      strict: true,
    });
    const log = logs.find(
      ({ args }) => args._newCommitment === published || (spent !== undefined && args._spentNullifier === spent),
    );
    if (log) {
      const { transactionHash, blockNumber } = log;
      return {
        landed: { transactionHash, blockNumber, value: log.args._value, published: log.args._newCommitment },
        upTo,
      };
    }
  }
  return { landed: null, upTo };
};
