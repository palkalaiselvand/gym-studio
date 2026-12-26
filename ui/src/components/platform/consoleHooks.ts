import { useCallback, useEffect, useState } from 'react';

// platformService throws only Errors with a message that is fit to show.
const messageOf = (error: unknown): string => (error as Error).message;

export interface Loaded<T> {
  /** Null until loaded, and after a failed first load. */
  data: T | null;
  setData: (data: T) => void;
  error: string;
  retry: () => void;
}

/** Loads a screen's data. `load` must stay the same between renders. */
export function useLoad<T>(load: () => Promise<T>): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    load().then(
      (loaded) => { if (current) setData(loaded); },
      (loadError: unknown) => { if (current) setError(messageOf(loadError)); }
    );
    return () => { current = false; };
  }, [load, attempt]);

  const retry = useCallback(() => {
    setError('');
    setAttempt((count) => count + 1);
  }, []);

  return { data, setData, error, retry };
}

/**
 * Runs one change at a time, and keeps the message of a failed one. Mark the button with aria-disabled={isBusy}, not
 * with disabled: a disabled button loses the focus, and a second press does nothing anyway.
 */
export function useAction() {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (work: () => Promise<void>): Promise<void> => {
    if (isBusy) return;
    setIsBusy(true);
    setError('');
    try {
      await work();
    } catch (workError) {
      setError(messageOf(workError));
    } finally {
      setIsBusy(false);
    }
  };

  return { isBusy, error, setError, run };
}
