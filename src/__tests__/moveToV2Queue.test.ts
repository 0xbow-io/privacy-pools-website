/** @jest-environment node */
import { describe, expect, it } from '@jest/globals';
import {
  decodeQueue,
  encodeQueue,
  isUnfinished,
  listKey,
  seal,
  unseal,
  type Queue,
  type QueueItem,
} from '~/moveToV2/queue';

const PHRASE = 'test test test test test test test test test test test junk';
const OTHER = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const TO = '0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a' as const;

const item = (label: number, over: Partial<QueueItem> = {}): QueueItem => ({
  id: `1-7-${label}`,
  chainId: 1,
  symbol: 'ETH',
  name: label,
  balance: 10n ** 30n,
  amount: 5n,
  received: 4n,
  note: 99n,
  state: 'waiting',
  ...over,
});
const queue = (items: QueueItem[]): Queue => ({
  setup: { destination: { kind: 'address', address: TO }, way: 'relayer', oneTime: true, typed: '', shieldEach: true },
  items,
});

describe('the saved list', () => {
  it('comes back as it was', () => {
    const all = queue([
      item(1, { state: 'done', published: 12n }),
      item(2, { state: 'failed', text: 'Nothing was sent.' }),
      item(3, { published: 13n, sent: '{}' }),
    ]);
    expect(decodeQueue(encodeQueue(all))).toEqual(all);
    const mine: Queue = { ...all, setup: { ...all.setup, destination: { kind: 'wallet' } } };
    expect(decodeQueue(encodeQueue(mine))).toEqual(mine);
  });

  it('is all or nothing', () => {
    const good = encodeQueue(queue([item(1), item(2)]));
    for (const bad of [
      '',
      '{}',
      good.replace('"items":[', '"items":[null,'),
      good.replace('"amount":"5"', '"amount":"-5"'),
      good.replace('"note":"99"', '"nothing":"99"'),
      good.replace('"state":"waiting"', '"state":"x"'),
      good.replace('"symbol":"ETH"', '"symbol":"DOGE"'),
      good.replace('"way":"relayer"', '"way":"x"'),
      good.replace(TO, '0x1'),
    ]) {
      expect(bad).not.toBe(good);
      expect(decodeQueue(bad)).toBeNull();
    }
  });

  it('opens with the same account only, and does not show how long it is', async () => {
    const [text, longer] = [encodeQueue(queue([item(1)])), encodeQueue(queue([item(1), item(2)]))];
    const key = await listKey(PHRASE);
    const sealed = await seal(text, key);
    expect(decodeQueue((await unseal(sealed, await listKey(PHRASE)))!)).toEqual(decodeQueue(text));
    expect(await unseal(sealed, await listKey(OTHER))).toBeNull();
    expect(await unseal(`${sealed.slice(0, -8)}AAAAAAA=`, key)).toBeNull();
    expect(await unseal('not base64 ', key)).toBeNull();
    expect(atob(sealed)).not.toContain(TO);
    expect((await seal(longer, key)).length).toBe(sealed.length);
    // Never the same bytes twice.
    expect(await seal(text, key)).not.toBe(sealed);
  });

  it('is finished when nothing can go on', () => {
    expect(isUnfinished(null)).toBe(false);
    for (const state of ['waiting', 'failed'] as const) {
      expect(isUnfinished(queue([item(1, { state: 'done' }), item(2, { state })]))).toBe(true);
    }
    for (const state of ['done', 'later', 'returned'] as const) {
      expect(isUnfinished(queue([item(1, { state })]))).toBe(false);
    }
  });
});
