export interface SearchRateLimits {
  /** Minimum ms between two searches. */
  minInterval: number;
  /** Most searches allowed within any window of `windowMs`. */
  maxPerWindow: number;
  windowMs: number;
}

/** Sliding-window limit on location searches, to go easy on the shared geocoder. */
export class SearchRateLimiter {
  private readonly sentAt: number[] = [];

  constructor(private readonly limits: SearchRateLimits) {}

  /** Record a search and return 0, or return the ms to wait without recording it. */
  tryAcquire(now: number): number {
    const { minInterval, maxPerWindow, windowMs } = this.limits;
    while (this.sentAt.length > 0 && now - this.sentAt[0] >= windowMs) this.sentAt.shift();

    const last = this.sentAt[this.sentAt.length - 1];
    const intervalWait = last === undefined ? 0 : last + minInterval - now;
    const windowWait = this.sentAt.length < maxPerWindow ? 0 : this.sentAt[0] + windowMs - now;
    const wait = Math.max(0, intervalWait, windowWait);
    if (wait === 0) this.sentAt.push(now);
    return wait;
  }
}
