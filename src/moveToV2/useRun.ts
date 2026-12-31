'use client';

import { useCallback, useRef, useState } from 'react';
import { moveErrorText, MoveRefusal } from './refusal';

export type Problem = { text: string; openV2: boolean };
export type Run = (start: string, work: () => Promise<void>, fallback: string) => Promise<void>;

/** One thing at a time, with its progress, and its failure in our own words. */
export const useRun = () => {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const running = useRef(false);
  const run: Run = useCallback(async (start, work, fallback) => {
    if (running.current) return;
    running.current = true;
    setProblem(null);
    setBusy(start);
    try {
      await work();
    } catch (error) {
      setProblem({
        text: moveErrorText(error, fallback),
        openV2: error instanceof MoveRefusal && error.openV2,
      });
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);
  return { busy, setBusy, problem, setProblem, run };
};
