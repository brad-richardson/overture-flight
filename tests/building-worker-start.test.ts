import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ showNoBuildingsNotice: vi.fn() }));

const HOUSE = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]], properties: {}, layer: 'building' };

vi.mock('../src/ui.js', () => ({ showNoBuildingsNotice: mocks.showNoBuildingsNotice }));
vi.mock('../src/scene.js', () => ({
  getScene: () => ({ add: () => {}, remove: () => {} }),
  getSceneOriginForWorker: () => ({ lng: 0, lat: 0 }),
  geoToWorld: () => ({ x: 0, y: 0, z: 0 }),
  refreshSunShadow: () => {},
}));
vi.mock('../src/tile-manager.js', () => ({
  loadBuildingTile: async () => [HOUSE],
  loadBuildingTileSource: async () => ({ x: 1, y: 1, z: 14, data: new ArrayBuffer(0) }),
  tileToWorldBounds: () => ({ minX: 0, maxX: 1, minZ: 0, maxZ: 1 }),
}));
vi.mock('../src/building-atlas.js', () => ({ getBuildingAtlas: () => null }));

import { createBuildingsForTile, invalidateBuildingLoads } from '../src/buildings.js';
import { getTileSemaphore } from '../src/semaphore.js';
import { resetBuildingGeometryWorkerPool } from '../src/workers/index.js';

/** When the script of each next worker is there: after some seconds, never, or it fails. */
let starts: (number | 'never' | 'fails')[];
let built: number;
let created: number;

class FakeWorker {
  onmessage = (_event: object): void => {};
  onerror = (_event: object): void => {};
  private readonly started: Promise<void>;
  private stopped = false;

  constructor() {
    created++;
    const start = starts.length > 1 ? starts.shift()! : starts[0];
    this.started = new Promise(resolve => {
      if (start === 'fails') setTimeout(() => { if (!this.stopped) this.onerror({ message: 'no network' }); }, 10);
      else if (start !== 'never') setTimeout(resolve, start * 1000);
    });
  }

  postMessage({ type, id }: { type: string; id: string }): void {
    void this.started.then(() => {
      if (this.stopped) return;
      if (type === 'CAPABILITY_CHECK') this.onmessage({ data: { type: 'CAPABILITY_CHECK_RESULT', id, supported: true } });
      else {
        built++;
        this.onmessage({ data: { type: 'CREATE_BUILDING_GEOMETRY_RESULT', id, result: { geometry: null, colliders: null } } });
      }
    });
  }

  terminate(): void {
    this.stopped = true;
  }
}

const load = (x = 1) => createBuildingsForTile(x, 1, 14, { lng: 0, lat: 0 });

describe('starting the building workers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    for (const method of ['warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
    mocks.showNoBuildingsNotice.mockClear();
    [built, created] = [0, 0];
    resetBuildingGeometryWorkerPool();
    invalidateBuildingLoads();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits for a slow network without holding up the ground', async () => {
    starts = [20];
    const permits = getTileSemaphore()!.getAvailable();
    const tiles = [load(1), load(2), load(3)];
    await vi.advanceTimersByTimeAsync(19_000);
    expect(getTileSemaphore()!.getAvailable()).toBe(permits);
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(tiles);
    expect(built).toBe(3);
    expect(mocks.showNoBuildingsNotice).not.toHaveBeenCalled();
  });

  it.each(['fails', 'never'] as const)('tries again when the first try %s', async first => {
    starts = [first, 1];
    // A worker that fails is replaced at once, before the second try
    if (first === 'fails') starts.splice(1, 0, 'never');
    const tile = load();
    await vi.advanceTimersByTimeAsync(40_000);
    await tile;
    expect(built).toBe(1);
    expect(mocks.showNoBuildingsNotice).not.toHaveBeenCalled();
  });

  it('gives up after the second try, and says so', async () => {
    starts = ['never'];
    const tile = load();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(mocks.showNoBuildingsNotice).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await tile).toBeNull();
    expect(mocks.showNoBuildingsNotice).toHaveBeenCalled();
  });

  it.each([1_000, 31_000])('keeps quiet when a teleport stops the workers after %i ms', async delay => {
    starts = ['never'];
    const tile = load();
    await vi.advanceTimersByTimeAsync(delay);
    resetBuildingGeometryWorkerPool();
    invalidateBuildingLoads();
    const before = created;
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await tile).toBeNull();
    expect(created).toBe(before);
    expect(mocks.showNoBuildingsNotice).not.toHaveBeenCalled();
  });
});
