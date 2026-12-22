/** Pauses after each failure, in milliseconds. The last one repeats. */
const PAUSES = [2000, 8000, 45_000];

/** So often may a tile break a worker. */
const MOST_BREAKDOWNS = 4;

/** A worker broke down while it had a tile to do, maybe because of that tile. */
export class WorkerBrokenError extends Error {}

/** Lets a failing tile wait longer each time, and ends it when it breaks one worker after another. */
export class RetryPauses {
  private readonly failures = new Map<string, { count: number; breakdowns: number; until: number }>();

  /** Note a failure. Returns whether it was the last, so that the tile is not tried any more. */
  failed(key: string, error: unknown): boolean {
    let { count, breakdowns } = this.failures.get(key) ?? { count: 0, breakdowns: 0 };
    if (error instanceof WorkerBrokenError) breakdowns++;
    const isOver = breakdowns >= MOST_BREAKDOWNS;
    // A tile that breaks its worker fails the others there too. Spread the next
    // tries, so that it doesn't take the same ones down each time.
    const pause = PAUSES[Math.min(count, PAUSES.length - 1)] * (0.75 + Math.random() / 2);
    count++;
    this.failures.set(key, { count, breakdowns, until: isOver ? Infinity : performance.now() + pause });
    return isOver;
  }

  mayTry(key: string): boolean {
    return performance.now() >= (this.failures.get(key)?.until ?? 0);
  }

  forget(key: string): void {
    this.failures.delete(key);
  }

  clear(): void {
    this.failures.clear();
  }
}
