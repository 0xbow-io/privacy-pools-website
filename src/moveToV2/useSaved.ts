'use client';

import { useSyncExternalStore } from 'react';
import { laterStore, progressStore, shieldedStore, type Progress, type Shielded } from './saved';
import type { PendingMove } from './pending';

const NONE: never[] = [];

export const useLater = (): PendingMove[] =>
  useSyncExternalStore(laterStore.subscribe, laterStore.read, () => NONE as PendingMove[]);
export const useShielded = (): Shielded[] =>
  useSyncExternalStore(shieldedStore.subscribe, shieldedStore.read, () => NONE as Shielded[]);
export const useProgress = (): Progress | null =>
  useSyncExternalStore(progressStore.subscribe, progressStore.read, () => null);
