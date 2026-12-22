import { describe, expect, it, vi } from 'vitest';
import { awakeTimeout } from '../src/workers/awake-timeout.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('awakeTimeout', () => {
  it('does not count time in which nothing could run', async () => {
    const callback = vi.fn();
    const plain = vi.fn();
    awakeTimeout(callback, 100, 20);
    setTimeout(plain, 100);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); // Suspended
    await sleep(5);
    expect(plain).toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(callback).toHaveBeenCalledOnce());
  });

  it('fires once, and not at all when cleared', () => {
    vi.useFakeTimers();
    try {
      const [callback, cleared] = [vi.fn(), vi.fn()];
      awakeTimeout(callback, 5_000);
      clearTimeout(awakeTimeout(cleared, 5_000));
      vi.advanceTimersByTime(4_999);
      expect(callback).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000);
      expect(callback).toHaveBeenCalledOnce();
      expect(cleared).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
