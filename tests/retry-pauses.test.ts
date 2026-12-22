import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetryPauses, WorkerBrokenError } from '../src/retry-pauses.js';

const download = new Error('Failed to fetch');
const breakdown = new WorkerBrokenError();

/** Fail at every try, ten times a second. Returns when the tries were, in seconds. */
function failFor(seconds: number, retries: RetryPauses, error: Error): number[] {
  const tries: number[] = [];
  for (let tenths = 0; tenths < seconds * 10; tenths++) {
    if (retries.mayTry('a')) {
      tries.push(tenths / 10);
      retries.failed('a', error);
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
    vi.restoreAllMocks();
  });

  it('grow, and end when a tile broke four workers', () => {
    const retries = new RetryPauses();
    expect(failFor(600, retries, breakdown)).toEqual([0, 2, 10, 55]);
    expect(retries.mayTry('b')).toBe(true);
    retries.clear();
    expect(retries.mayTry('a')).toBe(true);
  });

  it.each([[0, 34], [0.999, 57]])('go on for ever when downloads fail (chance %d)', (chance, longest) => {
    vi.mocked(Math.random).mockReturnValue(chance);
    const tries = failFor(3600, new RetryPauses(), download);
    const pauses = tries.slice(3).map((at, i) => at - tries[i + 2]);
    expect(pauses.length).toBeGreaterThan(50);
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(30);
    expect(Math.max(...pauses)).toBeLessThanOrEqual(longest);
  });

  it('count only the breakdowns towards the end', () => {
    const retries = new RetryPauses();
    for (let i = 0; i < 10; i++) expect(retries.failed('a', download)).toBe(false);
    expect([1, 2, 3, 4].map(() => retries.failed('a', breakdown))).toEqual([false, false, false, true]);
    retries.forget('a');
    expect(retries.failed('a', breakdown)).toBe(false);
  });

  it('differ between tiles that failed together', () => {
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.9);
    const retries = new RetryPauses();
    retries.failed('a', breakdown);
    retries.failed('b', breakdown);
    vi.advanceTimersByTime(1800);
    expect([retries.mayTry('a'), retries.mayTry('b')]).toEqual([true, false]);
  });
});
