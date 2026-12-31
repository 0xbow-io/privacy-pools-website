'use client';

import { useSyncExternalStore } from 'react';

/** What the modal's move is doing. The bar and the move page have to know, also while it is closed. */
export type Live = {
  /** A round was confirmed and is not over, or something runs. Closing the modal then only hides it. */
  working: boolean;
  /** Something is being proved or sent this moment. */
  busy: boolean;
  /** Nothing goes on until the user does something. Between two deposits that is not so. */
  needsUser: boolean;
} | null;

let live: Live = null;
const listeners = new Set<() => void>();

export const readLive = (): Live => live;
export const writeLive = (next: Live): void => {
  const same = live && next && live.working === next.working && live.busy === next.busy;
  if (live === next || (same && live?.needsUser === next?.needsUser)) return;
  live = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useLive = (): Live => useSyncExternalStore(subscribe, readLive, () => null);
