import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetryPauses } from '../src/retry-pauses.js';

/** Fail at every try, ten times a second. Returns when the tries were. */
function failFor(seconds: number, retries: RetryPauses, key = 'a'): Array<[seconds: number, isLast: boolean]> {
  const tries: Array<[number, boolean]> = [];
  for (let tenths = 0; tenths < seconds * 10; tenths++) {
    if (retries.mayTry(key)) {
      tries.push([tenths / 10, retries.isLastTry(key)]);
      retries.failed(key);
    }
    vi.advanceTimersByTime(100);
  }
  return tries;
}

describe('retry pauses', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('grow, and end after four tries', () => {
    const retries = new RetryPauses();
    expect(failFor(600, retries)).toEqual([[0, false], [2, false], [10, false], [40, true]]);
    expect(retries.mayTry('b')).toBe(true);
    retries.clear();
    expect(retries.mayTry('a')).toBe(true);
  });

  it('do not end while there is no connection', () => {
    const retries = new RetryPauses();
    vi.stubGlobal('navigator', { onLine: false });
    expect(failFor(300, retries).some(([, isLast]) => isLast)).toBe(false);
    vi.stubGlobal('navigator', { onLine: true });
    expect(failFor(300, retries).length).toBeGreaterThan(1);
  });

  it('differ between tiles that failed together', () => {
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.9);
    const retries = new RetryPauses();
    retries.failed('a');
    retries.failed('b');
    vi.advanceTimersByTime(1500);
    expect([retries.mayTry('a'), retries.mayTry('b')]).toEqual([true, false]);
  });
});
