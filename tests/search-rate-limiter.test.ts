import { describe, expect, it } from 'vitest';
import { SearchRateLimiter } from '../src/search-rate-limiter.js';

function createLimiter(): SearchRateLimiter {
  return new SearchRateLimiter({ minInterval: 1_000, maxPerWindow: 3, windowMs: 10_000 });
}

describe('location search rate limit', () => {
  it('spaces searches out and reports the remaining wait', () => {
    const limiter = createLimiter();
    expect(limiter.tryAcquire(0)).toBe(0);
    expect(limiter.tryAcquire(400)).toBe(600);
    expect(limiter.tryAcquire(1_000)).toBe(0);
  });

  it('does not extend the wait when a search is refused', () => {
    const limiter = createLimiter();
    limiter.tryAcquire(0);
    for (let now = 100; now < 1_000; now += 100) limiter.tryAcquire(now);
    expect(limiter.tryAcquire(1_000)).toBe(0);
  });

  it('caps searches within a sliding window', () => {
    const limiter = createLimiter();
    for (const now of [0, 2_000, 4_000]) expect(limiter.tryAcquire(now)).toBe(0);
    expect(limiter.tryAcquire(6_000)).toBe(4_000);
    expect(limiter.tryAcquire(10_000)).toBe(0);
    expect(limiter.tryAcquire(11_000)).toBe(1_000);
  });
});
