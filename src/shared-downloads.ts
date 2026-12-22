import { EtagMismatch, FetchSource, PMTiles, type RangeResponse, type Source } from 'pmtiles';

/**
 * Downloads map tiles for the page and its workers, each part of a file only once.
 *
 * Several workers need the same tile, usually within a second or two. A browser
 * may not reuse a part of a file from its cache, and Safari never does, so
 * without this every worker downloads it again.
 *
 * Only what arrived is shared, never a failure: whoever waited for a download
 * that failed or got stuck for someone else makes an attempt of their own.
 */

/** Most bytes to keep for others who may ask. As downloaded, so still compressed. */
const MAX_KEPT_BYTES = 24 * 1024 * 1024;
/** Let go of what nobody asked for in this time, in ms. */
const KEEP_TIME = 10_000;
/** A download that takes this long, in ms, may never end, so others stop waiting for it. */
const PATIENCE = 10_000;

export interface RangeRequest {
  url: string;
  offset: number;
  length: number;
  etag?: string;
  /** Nobody else will ask for this, so don't keep it. */
  isLast?: boolean;
}

export type RangeReply =
  | { id: number; response: RangeResponse }
  | { id: number; error: string; isEtagMismatch: boolean };

interface Download {
  response: Promise<RangeResponse>;
  controller: AbortController;
  waiting: number;
  /** Whether others still join it */
  isOpen: boolean;
  /** When they stop waiting */
  closed: Promise<void>;
}

interface Kept {
  url: string;
  response: RangeResponse;
  lastUse: number;
}

/** Free memory now, or else it stays until the browser next cleans up, on top of everything newer. */
function free(data: ArrayBuffer & { transfer?: (size: number) => ArrayBuffer }): void {
  // Not before those who just got it have copied it.
  setTimeout(() => data.transfer?.(0), 0);
}

export class SharedDownloads {
  private readonly sources = new Map<string, Source>();
  private readonly loading = new Map<string, Download>();
  /** Oldest use first */
  private readonly kept = new Map<string, Kept>();
  private keptBytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly openSource: (url: string) => Source = url => new FetchSource(url)) {}

  /** For how much memory this takes */
  get bytes(): number {
    return this.keptBytes;
  }

  /**
   * Get part of a file. The data is shared and freed later, so copy it at once.
   * Aborting only stops the download if nobody else waits for it.
   */
  async getBytes(request: RangeRequest, signal?: AbortSignal): Promise<RangeResponse> {
    signal?.throwIfAborted();
    const { url, offset, length, etag, isLast } = request;
    const key = `${url}|${offset}|${length}`;
    const isSameFile = (response: RangeResponse): boolean => !etag || !response.etag || response.etag === etag;

    const kept = this.kept.get(key);
    if (kept && isSameFile(kept.response)) {
      if (isLast) {
        this.drop(key);
      } else {
        // Move it to the end
        this.kept.delete(key);
        this.kept.set(key, { ...kept, lastUse: Date.now() });
      }
      return kept.response;
    }
    this.drop(key);

    const joined = this.loading.get(key);
    if (joined?.isOpen) {
      const response = await this.wait(joined, signal, joined.closed).catch(() => undefined);
      signal?.throwIfAborted();
      if (response && isSameFile(response)) {
        if (isLast) this.drop(key);
        return response;
      }
      return this.getBytes(request, signal);
    }

    const controller = new AbortController();
    const response = this.openedSource(url).getBytes(offset, length, controller.signal, etag);
    let close = (): void => {};
    const closed = new Promise<void>(resolve => { close = resolve; });
    const download: Download = { response, controller, waiting: 0, isOpen: true, closed };
    this.loading.set(key, download);
    const patience = setTimeout(() => {
      download.isOpen = false;
      close();
    }, PATIENCE);
    const end = (): void => {
      clearTimeout(patience);
      if (this.loading.get(key) === download) this.loading.delete(key);
    };
    // Whoever waits for it hears about a failure, but maybe nobody does any more.
    response.then(
      result => {
        end();
        if (!isLast) this.keep(key, url, result);
      },
      error => {
        end();
        // The file was replaced, so nothing that came from it fits any more.
        if (error instanceof EtagMismatch) this.dropFile(url);
      }
    );
    return this.wait(download, signal);
  }

  private openedSource(url: string): Source {
    let source = this.sources.get(url);
    if (!source) {
      source = this.openSource(url);
      this.sources.set(url, source);
    }
    return source;
  }

  private wait(download: Download, signal?: AbortSignal): Promise<RangeResponse>;
  private wait(download: Download, signal?: AbortSignal, until?: Promise<void>): Promise<RangeResponse | void>;
  private async wait(download: Download, signal?: AbortSignal, until?: Promise<void>): Promise<RangeResponse | void> {
    download.waiting++;
    let leave = (): void => {};
    const left = new Promise<never>((_, reject) => { leave = () => reject(signal?.reason); });
    signal?.addEventListener('abort', leave);
    try {
      return await Promise.race([download.response, left, ...(until ? [until] : [])]);
    } finally {
      signal?.removeEventListener('abort', leave);
      download.waiting--;
      if (download.waiting === 0 && signal?.aborted) download.controller.abort();
    }
  }

  private keep(key: string, url: string, response: RangeResponse): void {
    this.drop(key);
    this.kept.set(key, { url, response, lastUse: Date.now() });
    this.keptBytes += response.data.byteLength;
    for (const oldest of this.kept.keys()) {
      if (this.keptBytes <= MAX_KEPT_BYTES) break;
      this.drop(oldest);
    }
    this.timer ??= setTimeout(this.dropUnused, KEEP_TIME);
  }

  private drop(key: string): void {
    const kept = this.kept.get(key);
    if (!kept) return;
    this.kept.delete(key);
    this.keptBytes -= kept.response.data.byteLength;
    free(kept.response.data);
  }

  private dropFile(url: string): void {
    for (const [key, kept] of this.kept) {
      if (kept.url === url) this.drop(key);
    }
  }

  private readonly dropUnused = (): void => {
    this.timer = undefined;
    const now = Date.now();
    for (const [key, { lastUse }] of this.kept) {
      const left = lastUse + KEEP_TIME - now;
      if (left > 0) {
        this.timer = setTimeout(this.dropUnused, left);
        return;
      }
      this.drop(key);
    }
  };
}

const downloads = new SharedDownloads();

/** Read a map file on the page itself, together with the workers. */
export function openSharedTiles(url: string): PMTiles {
  return new PMTiles({
    getKey: () => url,
    getBytes: async (offset, length, signal, etag) => {
      const response = await downloads.getBytes({ url, offset, length, etag }, signal);
      return { ...response, data: response.data.slice(0) }; // The page hands its tiles over to workers
    },
  });
}

/** Answer one worker's requests until the returned function is called. */
export function serveDownloads(port: MessagePort, shared: SharedDownloads): () => void {
  const stopped = new AbortController();
  port.onmessage = async ({ data: { id, ...request } }: MessageEvent<RangeRequest & { id: number }>) => {
    const send = (reply: RangeReply): void => {
      if (!stopped.signal.aborted) port.postMessage(reply);
    };
    try {
      // Sending copies the data, which can fail too, and the worker waits until it hears something.
      send({ id, response: await shared.getBytes(request, stopped.signal) });
    } catch (error) {
      send({
        id,
        error: error instanceof Error ? error.message : String(error),
        isEtagMismatch: error instanceof EtagMismatch,
      });
    }
  };
  return () => {
    stopped.abort();
    port.close();
  };
}

const connections = new WeakMap<Worker, () => void>();

/** Let a new worker download through the page. Must come before its first task. */
export function shareDownloads(worker: Worker): void {
  const { port1, port2 } = new MessageChannel();
  connections.set(worker, serveDownloads(port1, downloads));
  worker.postMessage({ type: 'SHARED_DOWNLOADS', port: port2 }, [port2]);
}

/** Stop a worker, and the downloads that only it was waiting for. */
export function stopWorker(worker: Worker): void {
  connections.get(worker)?.();
  worker.terminate();
}
