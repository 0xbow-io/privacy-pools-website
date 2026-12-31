import {
  AccountService,
  getCommitment,
  hashPrecommitment,
  type DataService,
  type Hash,
} from '@0xbow/privacy-pools-core-sdk';
import { poseidon1 } from 'poseidon-lite/poseidon1';
import { addAmbireDeposits, ambireNoteSecrets, spentHash, withdrawalSecrets, type AmbirePool } from '~/utils/ambire';

const PHRASE = 'test test test test test test test test test test test junk';
const ENTRYPOINT = '0x6818809EefCe719E480a7526D76bD3e561526b46';
const TX = `0x${'ab'.repeat(32)}` as const;
const POOL = 77n;
const secrets = ambireNoteSecrets(PHRASE, 1, ENTRYPOINT);
const account = () => new AccountService({} as DataService, { mnemonic: PHRASE });

type Spend = { withdrawn: bigint };
/** What the chain holds after Ambire made deposit `index` and spent it `spends` times. */
async function onChain(index: number, value: bigint, spends: Spend[] = []) {
  const label = BigInt(1000 + index);
  const at = { blockNumber: BigInt(10 + index), transactionHash: TX };
  const first = await secrets(index, 0);
  let left = value;
  const withdrawals: (AmbirePool['withdrawals'][number] & { newCommitment: bigint })[] = [];
  for (const [note, { withdrawn }] of spends.entries()) {
    const old = await secrets(index, note);
    const change = await secrets(index, note + 1);
    const spentNullifier = poseidon1([old.nullifier]);
    left -= withdrawn;
    withdrawals.push({
      withdrawn,
      spentNullifier,
      newCommitment: getCommitment(left, label, change.nullifier, change.secret).hash,
      ...at,
    });
  }
  return {
    scope: POOL,
    withdrawals,
    ragequits: [],
    deposits: [
      {
        label,
        value,
        commitment: getCommitment(value, label, first.nullifier, first.secret).hash,
        precommitment: hashPrecommitment(first.nullifier, first.secret),
        ...at,
      },
    ],
  };
}
const join = (...pools: AmbirePool[]): AmbirePool => ({
  scope: POOL,
  deposits: pools.flatMap((p) => p.deposits),
  withdrawals: pools.flatMap((p) => p.withdrawals),
  ragequits: pools.flatMap((p) => p.ragequits),
});
const found = (service: AccountService) => service.account.poolAccounts.get(POOL as Hash) ?? [];

describe('deposits made inside Ambire', () => {
  test("the secrets are Kohaku's, by its own vectors", async () => {
    const theirs = ambireNoteSecrets(PHRASE, 11155111, '0x34a2068192b1297f2a7f85d7d8cde66f8f0921cb');
    const deposit = await theirs(0, 0);
    expect(deposit.nullifier as bigint).toBe(
      79187742434600478394708012678223111747318812937440310089890643671062028158n,
    );
    expect(deposit.secret as bigint).toBe(355137781971518834209971558923619123690054102741066378631960578414092705249n);
    expect(hashPrecommitment(deposit.nullifier, deposit.secret) as bigint).toBe(
      9682061522539847992030542906227424428717656679108288622953328621290101424482n,
    );
    expect(spentHash(deposit)).toBe(17457538810094556447769473280452095080643703271673546451221632463904426704503n);
    const change = await theirs(0, 1);
    expect(spentHash(change)).toBe(12129769459415284144393512486170280948271049385098284646753879780963558712777n);
    expect(change.nullifier as bigint).toBe(
      430569006679998547317052511108972011000747861852088111660287613197867860823n,
    );
    expect(change.secret as bigint).toBe(263263324931655405853738581002991841419047763258419229975096372416118815464n);
  });

  test('a deposit after ones in a pool that is not read is still found', async () => {
    const service = account();
    await addAmbireDeposits(service, PHRASE, ENTRYPOINT, [join(await onChain(0, 5n), await onChain(9, 6n))]);
    expect(found(service).map((a) => a.deposit.value)).toEqual([5n, 6n]);
  });

  test('24 in a row that are not read are passed over, and the count starts again after each one found', async () => {
    const service = account();
    const pools = [await onChain(0, 5n), await onChain(25, 6n), await onChain(50, 7n)];
    await addAmbireDeposits(service, PHRASE, ENTRYPOINT, [join(...pools)]);
    expect(found(service).map((a) => a.deposit.value)).toEqual([5n, 6n, 7n]);
  });

  test('what is left after two withdrawals is the note the pool holds, and the next secrets follow on', async () => {
    const service = account();
    const pool = await onChain(0, 100n, [{ withdrawn: 30n }, { withdrawn: 20n }]);
    await addAmbireDeposits(service, PHRASE, ENTRYPOINT, [pool]);
    const [one] = found(service);
    expect(one.children.map((c) => c.value)).toEqual([70n, 50n]);
    const last = one.children.at(-1)!;
    expect(last.hash as bigint).toBe(pool.withdrawals[1].newCommitment);
    expect(await withdrawalSecrets(service, last)).toEqual(await secrets(0, 3));
    expect(await withdrawalSecrets(service, last)).toEqual(await secrets(0, 3));
  });

  test('a deposit that was withdrawn in full has nothing left', async () => {
    const service = account();
    await addAmbireDeposits(service, PHRASE, ENTRYPOINT, [await onChain(0, 100n, [{ withdrawn: 100n }])]);
    expect(found(service)[0].children.map((c) => c.value)).toEqual([0n]);
  });

  test('an exited deposit is marked, and another phrase finds nothing', async () => {
    const pool = await onChain(0, 5n);
    const exited = {
      ...pool,
      ragequits: [
        {
          ragequitter: ENTRYPOINT,
          commitment: pool.deposits[0].commitment,
          label: pool.deposits[0].label,
          value: 5n,
          blockNumber: 20n,
          transactionHash: TX,
        },
      ],
    };
    const service = account();
    await addAmbireDeposits(service, PHRASE, ENTRYPOINT, [exited]);
    expect(found(service)[0].ragequit).toBeDefined();
    const other = account();
    await addAmbireDeposits(
      other,
      'legal winner thank year wave sausage worth useful legal winner thank yellow',
      ENTRYPOINT,
      [pool],
    );
    expect(found(other)).toEqual([]);
  });

  test("v1's own deposits keep v1's secrets", async () => {
    const service = account();
    const { nullifier, secret } = service.createDepositSecrets(POOL as Hash, 0n);
    const own = service.addPoolAccount(POOL as Hash, 9n, nullifier, secret, 1n as Hash, 1n, TX);
    await addAmbireDeposits(service, PHRASE, ENTRYPOINT, [await onChain(0, 5n)]);
    expect(found(service)).toHaveLength(2);
    expect(await withdrawalSecrets(service, own.deposit)).toEqual(service.createWithdrawalSecrets(own.deposit));
  });
});
