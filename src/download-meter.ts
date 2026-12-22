/**
 * Counts how much the page and its workers download, for the ?perf=1 report.
 *
 * Off unless `startDownloadMeter` runs, and then only before the first worker
 * starts: a worker learns that it should count from the name it is given.
 */

const CHANNEL_PREFIX = 'download-meter:';

/** Report the size of every response `scope.fetch` gets from now on. */
export function countFetches(scope: { fetch: typeof fetch }, onBytes: (bytes: number) => void): void {
  const original = scope.fetch;
  scope.fetch = async (...args) => {
    const response = await original.apply(scope, args);
    const bytes = Number(response.headers.get('content-length'));
    if (bytes > 0) onBytes(bytes);
    return response;
  };
}

/** Start counting. Returns a function that gives the total so far, in bytes. */
export function startDownloadMeter(): () => number {
  let total = 0;
  const add = (bytes: number): void => { total += bytes; };
  countFetches(window, add);

  // One name per page, so two open tabs don't count each other's downloads.
  const name = `${CHANNEL_PREFIX}${Math.random().toString(36).slice(2)}`;
  new BroadcastChannel(name).onmessage = (event: MessageEvent<number>) => add(event.data);
  const OriginalWorker = window.Worker;
  window.Worker = class extends OriginalWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, { ...options, name });
    }
  };
  return () => total;
}

/** Called by each worker that downloads. Does nothing unless the page is counting. */
export function joinDownloadMeter(scope: { name: string; fetch: typeof fetch }): void {
  if (!scope.name.startsWith(CHANNEL_PREFIX)) return;
  const channel = new BroadcastChannel(scope.name);
  countFetches(scope, bytes => channel.postMessage(bytes));
}
