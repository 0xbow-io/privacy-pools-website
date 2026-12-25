// The v1 notice: a header banner and a switch that stops new deposits on this site.
// Both are off by default and set at build time, so turning them on or off takes a redeploy.

/** NEXT_PUBLIC_V1_DEPOSITS_PAUSED=true stops new deposits here. Withdrawals and exits are untouched. */
export const V1_DEPOSITS_PAUSED = process.env.NEXT_PUBLIC_V1_DEPOSITS_PAUSED === 'true';

/** Banner text. The banner only shows when this is set. */
export const V1_NOTICE_TEXT = (process.env.NEXT_PUBLIC_V1_NOTICE_TEXT || '').trim();

/** Optional page explaining the notice. Only https links are used. */
export const V1_NOTICE_URL = /^https:\/\//.test(process.env.NEXT_PUBLIC_V1_NOTICE_URL || '')
  ? process.env.NEXT_PUBLIC_V1_NOTICE_URL
  : undefined;

export const DEPOSITS_PAUSED_MESSAGE = 'New deposits are closed on v1. You can still withdraw.';
