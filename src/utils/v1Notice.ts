// The v1 notice: a header banner, a window to agree to, and a switch that stops new deposits on this site.
// All are off by default and set at build time, so changing one takes a redeploy.

/** NEXT_PUBLIC_V1_DEPOSITS_PAUSED=true stops new deposits here. Withdrawals and exits are untouched. */
export const V1_DEPOSITS_PAUSED = process.env.NEXT_PUBLIC_V1_DEPOSITS_PAUSED === 'true';

/** Banner text. The banner only shows when this is set. */
export const V1_NOTICE_TEXT = (process.env.NEXT_PUBLIC_V1_NOTICE_TEXT || '').trim();

/** Optional page explaining the notice. Only https links are used. */
export const V1_NOTICE_URL = /^https:\/\//.test(process.env.NEXT_PUBLIC_V1_NOTICE_URL || '')
  ? process.env.NEXT_PUBLIC_V1_NOTICE_URL
  : undefined;

export const DEPOSITS_PAUSED_MESSAGE = 'New deposits are closed on v1. You can still withdraw.';

/** A window to agree to before the site can be used. It only shows when both are set. */
export const V1_DIALOG_TITLE = (process.env.NEXT_PUBLIC_V1_DIALOG_TITLE || '').trim();
export const V1_DIALOG_TEXT = (process.env.NEXT_PUBLIC_V1_DIALOG_TEXT || '').trim();

type NoticePart = { text: string; url?: string };

/** Paragraphs are split by `|`, and a link is written `[text](https://...)`. Anything else stays text. */
export const parseNotice = (notice: string): NoticePart[][] =>
  notice
    .split('|')
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) =>
      paragraph
        .split(/(\[[^\]]+\]\(https:\/\/[^\s)]+\))/)
        .filter(Boolean)
        .map((part) => {
          const link = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/.exec(part);
          return link ? { text: link[1], url: link[2] } : { text: part };
        }),
    );

/** Under the button that connects a wallet: no invitation to deposit while deposits are closed. */
export const SIGN_IN_CAPTION = V1_DEPOSITS_PAUSED ? 'to Sign in' : 'to Sign in and Deposit';
