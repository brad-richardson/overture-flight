import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinDownloadMeter, startDownloadMeter } from '../src/download-meter.js';

const respondWith = (bytes: number | null): typeof fetch => vi.fn(async () => new Response('', {
  headers: bytes === null ? {} : { 'content-length': String(bytes) },
}));

/** Remembers what each worker was started with. */
class FakeWorker {
  static started: WorkerOptions[] = [];
  constructor(_url: string | URL, options: WorkerOptions = {}) {
    FakeWorker.started.push(options);
  }
}

describe('download meter', () => {
  let page: { fetch: typeof fetch; Worker: typeof Worker };

  beforeEach(() => {
    FakeWorker.started = [];
    page = { fetch: respondWith(1000), Worker: FakeWorker as unknown as typeof Worker };
    vi.stubGlobal('window', page);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('adds up what the page and its workers fetch', async () => {
    const total = startDownloadMeter();
    await page.fetch('a');
    expect(total()).toBe(1000);

    new page.Worker('worker.js', { type: 'module' });
    const [{ name, type }] = FakeWorker.started;
    expect(type).toBe('module');
    const worker = { name: name!, fetch: respondWith(500) };
    joinDownloadMeter(worker);
    await worker.fetch('b');
    await vi.waitFor(() => expect(total()).toBe(1500));
  });

  it('hands the response on, and skips one without a size', async () => {
    page.fetch = respondWith(null);
    const total = startDownloadMeter();
    expect(await page.fetch('a')).toBeInstanceOf(Response);
    expect(total()).toBe(0);
  });

  it('leaves workers alone when the page is not counting', () => {
    const fetch = respondWith(500);
    const worker = { name: '', fetch };
    joinDownloadMeter(worker);
    expect(worker.fetch).toBe(fetch);
  });
});
