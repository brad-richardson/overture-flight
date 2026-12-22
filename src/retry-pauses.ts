/** Pauses after each failure, in milliseconds. Then it is over. */
const PAUSES = [2000, 8000, 30_000];

/** Keeps a tile that always fails from being tried without end. */
export class RetryPauses {
  private readonly failures = new Map<string, { count: number; until: number }>();

  failed(key: string): void {
    // Without a connection every tile fails, so that alone never ends it.
    const most = navigator.onLine === false ? PAUSES.length - 1 : Infinity;
    const count = Math.min((this.failures.get(key)?.count ?? 0) + 1, most);
    // A tile that breaks its worker fails the others there too. Spread the next
    // tries, so that it doesn't take the same ones down each time.
    const spread = 0.5 + Math.random();
    this.failures.set(key, { count, until: performance.now() + (PAUSES[count - 1] ?? Infinity) * spread });
  }

  mayTry(key: string): boolean {
    return performance.now() >= (this.failures.get(key)?.until ?? 0);
  }

  /** Whether there will be no other try after this one. */
  isLastTry(key: string): boolean {
    return (this.failures.get(key)?.count ?? 0) >= PAUSES.length;
  }

  clear(): void {
    this.failures.clear();
  }
}
