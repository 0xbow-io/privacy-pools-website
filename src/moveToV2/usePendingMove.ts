'use client';

import { useSyncExternalStore } from 'react';
import { readPendingMove, subscribePendingMove, type PendingMove } from './pending';

export const usePendingMove = (): PendingMove | null =>
  useSyncExternalStore(subscribePendingMove, readPendingMove, () => null);
