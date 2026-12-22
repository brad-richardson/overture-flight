import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMVTAsync } from '../src/tile-manager.js';
import { resetMVTWorkerPool } from '../src/workers/index.js';

/** A map tile with one point in a layer named "building". */
const TILE = [
  0x1a, 24, 0x0a, 8, ...new TextEncoder().encode('building'),
  0x12, 7, 0x18, 1, 0x22, 3, 9, 0, 0, 0x28, 0x80, 0x20, 0x78, 2,
];

let fails: 'at the start' | 'while reading' | 'never';

class FakeWorker {
  onmessage = (_event: object): void => {};
  onerror = (_event: object): void => {};

  constructor() {
    if (fails === 'at the start') setTimeout(() => this.onerror({ message: 'no network' }), 10);
  }

  postMessage(message: { type: string; id: string }, transfer: Transferable[] = []): void {
    structuredClone(message, { transfer }); // Takes the data away, as a real worker does
    if (fails === 'at the start') return;
    if (message.type === 'CAPABILITY_CHECK') {
      setTimeout(() => this.onmessage({ data: { type: 'CAPABILITY_CHECK_RESULT', id: message.id, supported: true } }), 10);
    } else if (fails === 'while reading') {
      setTimeout(() => this.onerror({ message: 'out of memory' }), 10);
    }
  }

  terminate(): void {}
}

const read = () => parseMVTAsync(new Uint8Array(TILE).buffer, 1, 1, 14);

describe('when the worker that reads map tiles fails', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    for (const method of ['warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
    resetMVTWorkerPool();
  });

  afterEach(() => {
    resetMVTWorkerPool();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(['at the start', 'while reading'] as const)('%s, the page reads the tile itself', async when => {
    fails = when;
    const features = read();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await features).toMatchObject([{ type: 'Point', layer: 'building' }]);
  });

  it('leaves the tile when a teleport stopped the worker', async () => {
    fails = 'never';
    const features = read();
    await vi.advanceTimersByTimeAsync(100);
    const outcome = expect(features).rejects.toThrow('Stopped');
    resetMVTWorkerPool();
    await outcome;
  });
});
