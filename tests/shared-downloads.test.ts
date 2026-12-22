import { EtagMismatch, type RangeResponse, type Source } from 'pmtiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serveDownloads, SharedDownloads } from '../src/shared-downloads.js';
import { joinSharedDownloads, openTiles } from '../src/workers/shared-source.js';

const MB = 1024 * 1024;

interface Fetch {
  offset: number;
  signal: AbortSignal;
  finish: (response?: Partial<RangeResponse>) => void;
  fail: (error: Error) => void;
}

let fetches: Fetch[];
let shared: SharedDownloads;

/** A server that answers when the test says so. */
function openSource(url: string): Source {
  return {
    getKey: () => url,
    getBytes: (offset, length, signal) => new Promise((resolve, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason));
      fetches.push({
        offset,
        signal: signal!,
        finish: response => resolve({ data: new ArrayBuffer(length), ...response }),
        fail: reject,
      });
    }),
  };
}

const tile = { url: 'roads', offset: 100, length: 8 };
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5));

beforeEach(() => {
  fetches = [];
  shared = new SharedDownloads(openSource);
});
afterEach(() => vi.useRealTimers());

describe('SharedDownloads', () => {
  it('downloads once for everyone who asks during and after the download', async () => {
    const first = shared.getBytes(tile);
    const second = shared.getBytes(tile);
    fetches[0].finish();
    expect((await first).data).toBe((await second).data);
    expect((await shared.getBytes(tile)).data).toBe((await first).data);
    expect(fetches).toHaveLength(1);
    expect(shared.bytes).toBe(8);
  });

  it('tells parts and files apart', () => {
    void shared.getBytes(tile);
    void shared.getBytes({ ...tile, offset: 101 });
    void shared.getBytes({ ...tile, length: 9 });
    void shared.getBytes({ ...tile, url: 'base' });
    expect(fetches).toHaveLength(4);
  });

  it('lets the others try for themselves when a download fails', async () => {
    const first = shared.getBytes(tile);
    const second = shared.getBytes(tile);
    const third = shared.getBytes(tile);
    fetches[0].fail(new Error('Bad response code: 503'));
    await expect(first).rejects.toThrow('503');
    await settle();
    expect(fetches).toHaveLength(2); // One new attempt for both
    fetches[1].finish();
    expect((await second).data.byteLength).toBe(8);
    expect((await third).data.byteLength).toBe(8);
  });

  it('does not remember a failure', async () => {
    const first = shared.getBytes(tile);
    fetches[0].fail(new Error('offline'));
    await expect(first).rejects.toThrow('offline');
    const again = shared.getBytes(tile);
    fetches[1].finish();
    await expect(again).resolves.toBeDefined();
  });

  it('keeps downloading for the others when one stops waiting', async () => {
    const leaving = new AbortController();
    const first = shared.getBytes(tile, leaving.signal);
    const second = shared.getBytes(tile, new AbortController().signal);
    leaving.abort();
    await expect(first).rejects.toThrow();
    expect(fetches[0].signal.aborted).toBe(false);
    fetches[0].finish();
    await expect(second).resolves.toBeDefined();
    expect(fetches).toHaveLength(1);
  });

  it('stops a download that nobody waits for, and starts again for the next', async () => {
    const leaving = new AbortController();
    const first = shared.getBytes(tile, leaving.signal);
    leaving.abort();
    await expect(first).rejects.toThrow();
    expect(fetches[0].signal.aborted).toBe(true);
    const next = shared.getBytes(tile);
    await settle();
    fetches[1].finish();
    await expect(next).resolves.toBeDefined();
  });

  it('does not wait for ever for a download that got stuck', async () => {
    vi.useFakeTimers();
    void shared.getBytes(tile);
    await vi.advanceTimersByTimeAsync(6_000);
    const second = shared.getBytes(tile);
    expect(fetches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(fetches).toHaveLength(2);
    const third = shared.getBytes(tile); // Joins the new one
    fetches[1].finish();
    await expect(second).resolves.toBeDefined();
    await expect(third).resolves.toBeDefined();
    expect(fetches).toHaveLength(2);
  });

  it('lets go of the oldest above the limit', async () => {
    for (let i = 0; i < 4; i++) {
      const load = shared.getBytes({ url: 'roads', offset: i, length: 7 * MB });
      fetches[i].finish();
      await load;
      if (i > 0) await shared.getBytes({ url: 'roads', offset: 0, length: 7 * MB });
    }
    expect(shared.bytes).toBe(21 * MB);
    expect(fetches).toHaveLength(4); // The first was used all the time
    void shared.getBytes({ url: 'roads', offset: 1, length: 7 * MB });
    expect(fetches).toHaveLength(5);
  });

  it('lets go of everything after a while', async () => {
    vi.useFakeTimers();
    const load = shared.getBytes(tile);
    fetches[0].finish();
    await load;
    await vi.advanceTimersByTimeAsync(6_000);
    await shared.getBytes(tile);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(shared.bytes).toBe(8);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(shared.bytes).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not keep what the last reader got', async () => {
    const page = shared.getBytes(tile);
    fetches[0].finish();
    await page;
    await shared.getBytes({ ...tile, isLast: true });
    expect(shared.bytes).toBe(0);
    const alone = shared.getBytes({ ...tile, offset: 5, isLast: true });
    fetches[1].finish();
    await alone;
    expect(fetches).toHaveLength(2);
    expect(shared.bytes).toBe(0);
  });

  it('frees the memory, but not before the last reader has copied the data', async () => {
    const page = shared.getBytes(tile);
    fetches[0].finish();
    const { data } = await page;
    const copy = shared.getBytes({ ...tile, isLast: true }).then(response => response.data.slice(0));
    expect((await copy).byteLength).toBe(8);
    await settle();
    expect(data.byteLength).toBe(0);
  });

  it('does not mix two versions of a file', async () => {
    const old = shared.getBytes({ ...tile, etag: 'a' });
    fetches[0].finish({ etag: 'a' });
    await old;
    const load = shared.getBytes({ ...tile, etag: 'b' });
    expect(fetches).toHaveLength(2);
    fetches[1].finish({ etag: 'b' });
    expect((await load).etag).toBe('b');

    const outdated = shared.getBytes({ ...tile, offset: 7, etag: 'b' });
    fetches[2].fail(new EtagMismatch('replaced'));
    await expect(outdated).rejects.toBeInstanceOf(EtagMismatch);
    expect(shared.bytes).toBe(0);
  });
});

describe('worker connection', () => {
  /** Reads through the page like a worker does. The module holds one connection, as each worker has its own. */
  function connect(): { read: (offset: number) => Promise<RangeResponse>; stop: () => void; seen: unknown[] } {
    const { port1, port2 } = new MessageChannel();
    const stop = serveDownloads(port1 as unknown as MessagePort, shared);
    const scope = new EventTarget();
    const seen: unknown[] = [];
    joinSharedDownloads(scope);
    scope.addEventListener('message', event => seen.push((event as MessageEvent).data));
    scope.dispatchEvent(new MessageEvent('message', { data: { type: 'SHARED_DOWNLOADS', port: port2 } }));
    const { source } = openTiles('roads');
    return { read: offset => source.getBytes(offset, 8), stop, seen };
  }
  const arrived = (count: number): Promise<void> => vi.waitFor(() => expect(fetches).toHaveLength(count));

  it('hands every worker its own copy', async () => {
    const [a, b] = [connect(), connect()];
    expect(a.seen).toEqual([]); // The worker's own messages start after this one
    const reads = [a.read(1), b.read(1)];
    await arrived(1);
    await settle();
    fetches[0].finish();
    const [first, second] = await Promise.all(reads);
    structuredClone(first.data, { transfer: [first.data] });
    expect(second.data.byteLength).toBe(8);
    expect((await a.read(1)).data.byteLength).toBe(8);
    expect(fetches).toHaveLength(1);
    a.stop();
    b.stop();
  });

  it('a stopped worker does not break the others', async () => {
    const [a, b] = [connect(), connect()];
    a.read(1).catch(() => {}); // Never answered
    await arrived(1);
    const joined = b.read(1);
    a.read(2).catch(() => {});
    await arrived(2);
    await settle();
    a.stop();
    expect(fetches[0].signal.aborted).toBe(false);
    await vi.waitFor(() => expect(fetches[1].signal.aborted).toBe(true));
    fetches[0].finish();
    expect((await joined).data.byteLength).toBe(8);
    b.stop();
  });

  it('a failure reaches only the worker whose attempt it was', async () => {
    const [a, b] = [connect(), connect()];
    const first = a.read(1);
    await arrived(1);
    const second = b.read(1);
    await settle();
    fetches[0].fail(new Error('Bad response code: 500'));
    await expect(first).rejects.toThrow('Bad response code: 500');
    await arrived(2);
    fetches[1].finish();
    expect((await second).data.byteLength).toBe(8);
    a.stop();
    b.stop();
  });

  it('tells the worker when the data could not be sent', async () => {
    const a = connect();
    const post = vi.spyOn(MessagePort.prototype, 'postMessage');
    const load = a.read(1);
    await arrived(1);
    post.mockImplementationOnce(() => { throw new Error('Out of memory'); });
    fetches[0].finish();
    await expect(load).rejects.toThrow('Out of memory');
    post.mockRestore();
    expect((await a.read(1)).data.byteLength).toBe(8);
    a.stop();
  });

  it('gives up on what it asked for when a reply is unreadable', async () => {
    const { port1, port2 } = new MessageChannel();
    const scope = new EventTarget();
    joinSharedDownloads(scope);
    scope.dispatchEvent(new MessageEvent('message', { data: { type: 'SHARED_DOWNLOADS', port: port2 } }));
    const load = openTiles('roads').source.getBytes(1, 8);
    port2.dispatchEvent(new Event('messageerror'));
    await expect(load).rejects.toThrow('Unreadable reply');
    port1.close();
  });

  it('passes on that a file was replaced', async () => {
    const a = connect();
    const load = a.read(1);
    await arrived(1);
    fetches[0].fail(new EtagMismatch('replaced'));
    await expect(load).rejects.toBeInstanceOf(EtagMismatch);
    a.stop();
  });
});
