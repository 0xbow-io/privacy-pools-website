import { afterEach, describe, expect, it, jest } from '@jest/globals';

const KEYS = [
  'NEXT_PUBLIC_V1_DEPOSITS_PAUSED',
  'NEXT_PUBLIC_V1_NOTICE_TEXT',
  'NEXT_PUBLIC_V1_NOTICE_URL',
  'NEXT_PUBLIC_V1_DIALOG_TITLE',
  'NEXT_PUBLIC_V1_DIALOG_TEXT',
] as const;

const load = async (env: Partial<Record<(typeof KEYS)[number], string>>) => {
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, env);
  jest.resetModules();
  return import('~/utils/v1Notice');
};

describe('v1 notice', () => {
  afterEach(() => {
    for (const key of KEYS) delete process.env[key];
  });

  it('is off by default: deposits open, no banner', async () => {
    const notice = await load({});
    expect(notice.V1_DEPOSITS_PAUSED).toBe(false);
    expect(notice.V1_NOTICE_TEXT).toBe('');
    expect(notice.V1_NOTICE_URL).toBeUndefined();
    expect(notice.V1_DIALOG_TITLE).toBe('');
    expect(notice.V1_DIALOG_TEXT).toBe('');
  });

  it('trims the title and text of the window', async () => {
    const notice = await load({ NEXT_PUBLIC_V1_DIALOG_TITLE: ' Title ', NEXT_PUBLIC_V1_DIALOG_TEXT: ' One. | Two. ' });
    expect(notice.V1_DIALOG_TITLE).toBe('Title');
    expect(notice.V1_DIALOG_TEXT).toBe('One. | Two.');
  });

  it('reads paragraphs and https links of the window, and nothing else', async () => {
    const { parseNotice } = await load({});
    expect(parseNotice('See [this page](https://0xbow.io/x), please. | Second.')).toEqual([
      [{ text: 'See ' }, { text: 'this page', url: 'https://0xbow.io/x' }, { text: ', please.' }],
      [{ text: 'Second.' }],
    ]);
    expect(parseNotice('[x](javascript:alert(1)) <b>y</b>')).toEqual([[{ text: '[x](javascript:alert(1)) <b>y</b>' }]]);
    expect(parseNotice(' | ')).toEqual([]);
  });

  it('pauses deposits only on the exact value true', async () => {
    expect((await load({ NEXT_PUBLIC_V1_DEPOSITS_PAUSED: 'true' })).V1_DEPOSITS_PAUSED).toBe(true);
    expect((await load({ NEXT_PUBLIC_V1_DEPOSITS_PAUSED: 'false' })).V1_DEPOSITS_PAUSED).toBe(false);
  });

  it('invites people to deposit only while deposits are open', async () => {
    expect((await load({})).SIGN_IN_CAPTION).toBe('to Sign in and Deposit');
    expect((await load({ NEXT_PUBLIC_V1_DEPOSITS_PAUSED: 'true' })).SIGN_IN_CAPTION).toBe('to Sign in');
  });

  it('treats blank text as no banner and takes only https links', async () => {
    expect((await load({ NEXT_PUBLIC_V1_NOTICE_TEXT: '  ' })).V1_NOTICE_TEXT).toBe('');
    expect((await load({ NEXT_PUBLIC_V1_NOTICE_URL: 'javascript:alert(1)' })).V1_NOTICE_URL).toBeUndefined();
    expect((await load({ NEXT_PUBLIC_V1_NOTICE_URL: 'https://0xbow.io/x' })).V1_NOTICE_URL).toBe('https://0xbow.io/x');
  });
});
