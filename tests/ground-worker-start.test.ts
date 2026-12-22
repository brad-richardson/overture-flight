import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The real number depends on the processor. */
const POOL_SIZE = 2;

const mocks = vi.hoisted(() => ({
  showNoGroundNotice: vi.fn(),
  stored: undefined as object | undefined,
  /** Tiles whose ground can be clicked. */
  clickable: new Set<string>(),
}));

vi.mock('../src/workers/budget.js', () => ({ getWorkerPoolSize: () => 2 }));
vi.mock('../src/ui.js', () => ({ showNoGroundNotice: mocks.showNoGroundNotice }));
vi.mock('../src/scene.js', () => ({
  getScene: () => new THREE.Scene(), getRendererType: () => 'webgl', refreshSunShadow: () => {},
}));
vi.mock('../src/ground-texture/terrain-quad.js', () => ({
  TerrainQuad: class {
    setTexture(): void {}
    getMesh = (): THREE.Mesh => new THREE.Mesh();
    dispose(): void {}
  },
}));
vi.mock('../src/ground-texture/tile-elevation.js', () => ({ applyTileElevation: async () => {} }));
vi.mock('../src/ground-texture/ground-tile-texture.js', () => ({ createGroundTexture: () => new THREE.Texture() }));
vi.mock('../src/overture-sources.js', () => ({ getOvertureSources: () => ({ base: 'base', transportation: 'transportation' }) }));
vi.mock('../src/ground-texture/road-layer.js', () => ({ addRoadsToTile: async () => {}, removeRoadsFromTile: () => {} }));
vi.mock('../src/feature-picker.js', () => ({
  registerTileForLazyPicking: (_x: number, _y: number, _z: number, key: string) => mocks.clickable.add(key),
  unregisterTileForLazyPicking: (key: string) => mocks.clickable.delete(key),
}));
vi.mock('../src/cache/indexed-db-texture-cache.js', () => ({
  isTextureCacheEnabled: () => true, getCachedTexture: async () => mocks.stored, blobToImageBitmap: async () => ({}), cacheTexture: () => {},
}));
vi.mock('../src/compress-bytes.js', () => ({ decompressBytes: async () => new Uint8Array(1) }));

import { clearAllExpandedTiles, createExpandedGroundForTile, queueExpandedTiles } from '../src/ground-texture/expanded-ground-layer.js';
import { clearAllGroundTiles, createGroundForTile } from '../src/ground-texture/ground-layer.js';
import { WorkerBrokenError } from '../src/retry-pauses.js';
import { tileQueue } from '../src/tile-queue.js';
import { cancelWorkerTasksForWorldChange, getFullPipelineWorkerPool, resetFullPipelineWorkerPool } from '../src/workers/index.js';

/** When each next worker is ready: after some seconds, never, or its script fails. The last one repeats. */
let starts: (number | 'never' | 'fails')[];
let created: number;
let rendered: number;
/** Columns of the tiles that workers were asked to paint. */
let asked: number[];
/** Whether the workers can draw. */
let canDraw: boolean;
let workers: FakeWorker[];

class FakeWorker {
  onmessage = (_event: object): void => {};
  onerror = (_event: object): void => {};
  answers = true;
  private readonly started: Promise<void>;
  private stopped = false;

  constructor() {
    created++;
    workers.push(this);
    const start = starts.length > 1 ? starts.shift()! : starts[0];
    this.started = new Promise(resolve => {
      if (start === 'fails') setTimeout(() => { if (!this.stopped) this.onerror({ message: 'no network' }); }, 10);
      else if (start !== 'never') setTimeout(resolve, start * 1000);
    });
    void this.started.then(() => { if (!this.stopped) this.onmessage({ data: { type: 'READY', supported: canDraw } }); });
  }

  postMessage({ type, id, payload }: { type: string; id: string; payload: { tileX: number } }): void {
    if (type === 'SHARED_DOWNLOADS') return;
    asked.push(payload.tileX);
    void this.started.then(() => {
      if (this.stopped || !this.answers) return;
      rendered++;
      this.onmessage({ data: { type: 'RENDER_TILE_TEXTURE_RESULT', id, result: { bitmap: { close: () => {} } } } });
    });
  }

  terminate(): void {
    this.stopped = true;
  }
}

const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);

describe('starting the ground workers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    for (const method of ['warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
    mocks.showNoGroundNotice.mockClear();
    mocks.stored = undefined;
    [created, rendered, asked, canDraw, workers] = [0, 0, [], true, []];
    resetFullPipelineWorkerPool();
    clearAllGroundTiles();
    clearAllExpandedTiles();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('holds up no buildings while they start, and then loads near and far tiles', async () => {
    starts = [20];
    const tiles = [createGroundForTile(1, 1, 14), createGroundForTile(2, 1, 14), createExpandedGroundForTile(3, 1, 14)];
    await seconds(19);
    expect(await tileQueue.run('buildings', async () => 'built')).toBe('built');
    await seconds(2);
    expect((await Promise.all(tiles)).every(Boolean)).toBe(true);
  });

  it('shows ground stored on the device without them', async () => {
    starts = ['never'];
    mocks.stored = { blob: {}, roads: {} };
    const tile = createGroundForTile(4, 1, 14);
    await seconds(1);
    expect(await tile).not.toBeNull();
    expect(rendered).toBe(0);
  });

  it('starts with the first one that is ready, and leaves no timer behind', async () => {
    starts = [25, 1, 25];
    const tile = createGroundForTile(5, 1, 14);
    await seconds(2);
    expect(await tile).not.toBeNull();
    await seconds(25); // Less than the wait would last
    expect(vi.getTimerCount()).toBe(0);
  });

  it('goes on when a script fails once', async () => {
    starts = ['fails', ...Array<'never'>(POOL_SIZE - 1).fill('never'), 1];
    const tile = createGroundForTile(6, 1, 14);
    await seconds(5);
    expect(await tile).not.toBeNull();
  });

  it('does not ask for a failing script over and over', async () => {
    starts = ['fails'];
    const tile = createGroundForTile(7, 1, 14);
    await seconds(20);
    expect(created).toBeLessThanOrEqual(POOL_SIZE * 11);
    await seconds(60);
    await tile;
  });

  it('ends the wait when a teleport stops them', async () => {
    starts = ['never'];
    const old = createGroundForTile(8, 1, 14);
    await seconds(1);
    resetFullPipelineWorkerPool();
    await seconds(0);
    expect(await old).toBeNull();
    expect(mocks.clickable.size).toBe(0);
    const before = created;
    starts = [0.2];
    const next = createGroundForTile(9, 1, 14);
    await seconds(0.5);
    expect(await next).not.toBeNull();
    await seconds(100);
    expect(created).toBe(before + POOL_SIZE);
    expect(mocks.showNoGroundNotice).not.toHaveBeenCalled();
  });

  it('tries a second time, as a slow script may be stored by then', async () => {
    starts = [...Array<number>(POOL_SIZE).fill(40), 1];
    const tile = createGroundForTile(10, 1, 14);
    await seconds(40);
    expect(await tile).not.toBeNull();
    expect(mocks.showNoGroundNotice).not.toHaveBeenCalled();
  });

  it.each(['never', 'cannot draw'])('then says so and leaves the tile without ground (%s)', async reason => {
    starts = [reason === 'never' ? 'never' : 0];
    canDraw = false;
    const tile = createGroundForTile(11, 1, 14);
    await seconds(70);
    expect(await tile).toBeNull();
    expect(mocks.showNoGroundNotice).toHaveBeenCalled();
    const before = created;
    expect(await createGroundForTile(12, 1, 14)).toBeNull();
    expect(created).toBe(before);
  });

  it('paints a few at a time, nearest first, and none for a world that is gone', async () => {
    starts = [0];
    void getFullPipelineWorkerPool().initialize();
    await seconds(1);
    for (const worker of workers) worker.answers = false;
    const tiles = [21, 22, 23, 24, 25].map(x => createGroundForTile(x, 1, 14).catch(() => null));
    await seconds(1);
    expect(asked).toEqual([21, 22, 23]);
    resetFullPipelineWorkerPool();
    await seconds(1);
    await Promise.all(tiles);
    expect(asked).toEqual([21, 22, 23]); // The others are not for the new pool
  });

  it('gives up the tile of a worker that breaks down, so that it can load again', async () => {
    starts = [0];
    void getFullPipelineWorkerPool().initialize();
    await seconds(1);
    for (const worker of workers) worker.answers = false;
    const tile = createGroundForTile(13, 1, 14).catch((error: Error) => error.message);
    await seconds(1);
    for (const worker of [...workers]) worker.onerror({ message: 'out of memory' });
    expect(await tile).toContain('worker failed');
    expect(mocks.clickable.size).toBe(0);
    const again = createGroundForTile(13, 1, 14);
    await seconds(1);
    expect(await again).not.toBeNull();
    expect(mocks.clickable.size).toBe(1);
  });

  it('tells a worker that broke down from one whose script never came', async () => {
    starts = [0, 'never'];
    void getFullPipelineWorkerPool().initialize();
    await seconds(1);
    for (const worker of workers) worker.answers = false;
    const fail = async (x: number): Promise<unknown> => {
      const tile = createGroundForTile(x, 1, 14).catch((error: unknown) => error);
      await seconds(0.1);
      for (const worker of [...workers]) worker.onerror({ message: 'gone' });
      return tile;
    };
    expect(await fail(14)).toBeInstanceOf(WorkerBrokenError);
    const later = await fail(15);
    expect(later).toBeInstanceOf(Error);
    expect(later).not.toBeInstanceOf(WorkerBrokenError);
  });

  it('is not held up after a teleport by a download that never ends', async () => {
    starts = [0];
    void tileQueue.run('buildings', () => new Promise(() => {}));
    const old = createExpandedGroundForTile(41, 1, 14);
    await seconds(1);
    cancelWorkerTasksForWorldChange();
    clearAllExpandedTiles();
    const far = createExpandedGroundForTile(42, 1, 14);
    await seconds(1);
    expect(await old).toBeNull();
    expect(await far).not.toBeNull();
    expect(asked).not.toContain(41);
  });

  it('tries a far tile that always breaks its worker only a few times', async () => {
    starts = [0];
    void getFullPipelineWorkerPool().initialize();
    await seconds(1);
    let tries = 0;
    for (let tenths = 0; tenths < 3000; tenths++) {
      queueExpandedTiles([{ x: 31, y: 1, z: 14, key: 'expanded-14/31/1' }]);
      for (const worker of workers) worker.answers = false;
      await seconds(0.1);
      const asks = asked.filter(x => x === 31).length;
      if (asks > tries) {
        tries = asks;
        for (const worker of [...workers]) worker.onerror({ message: 'out of memory' });
      }
    }
    expect(tries).toBe(4);
  });
});
