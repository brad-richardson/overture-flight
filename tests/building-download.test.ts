import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getZxy: vi.fn(), parseMVT: vi.fn(), maxZoom: 14 }));

vi.mock('pmtiles', () => ({
  PMTiles: class {
    getHeader = async () => ({ maxZoom: mocks.maxZoom });
    getZxy = mocks.getZxy;
  },
}));
vi.mock('../src/scene.js', () => ({ getOrigin: () => ({ lng: 0, lat: 0 }) }));
vi.mock('../src/overture-sources.js', () => ({
  initializeOvertureSources: async () => ({ base: 'base', buildings: 'buildings', transportation: 'transportation' }),
  isUnavailableOvertureSource: () => false,
}));
vi.mock('../src/workers/index.js', () => ({
  getMVTWorkerPool: () => mocks,
  compactFeatureToFeature: (feature: unknown) => feature,
}));

import { TilePriority } from '../src/semaphore.js';
import {
  initTileManager,
  loadBaseTile,
  loadBuildingTile,
  loadBuildingTileSource,
  loadTransportationTile,
  tileToBounds,
} from '../src/tile-manager.js';

const HOUSE = { type: 'Polygon', coordinates: [[[1, 1], [2, 1], [2, 2], [1, 1]]], properties: {}, layer: 'building' };

function houseIn(x: number, y: number) {
  const { west, east, north, south } = tileToBounds(x, y, 14);
  const [lng, lat] = [(west + east) / 2, (north + south) / 2];
  return { ...HOUSE, coordinates: [[[lng, lat], [lng + 1e-5, lat], [lng, lat + 1e-5], [lng, lat]]] };
}

describe('downloading buildings', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.maxZoom = 14;
    mocks.getZxy.mockImplementation(async () => ({ data: new ArrayBuffer(8) }));
    // Like the real worker, which takes the buffer with it
    mocks.parseMVT.mockImplementation(async (data: ArrayBuffer) => {
      structuredClone(data, { transfer: [data] });
      return { features: [HOUSE] };
    });
    await initTileManager();
  });

  it('happens once for drawing and clicking, and both can use it', async () => {
    const [source, features] = await Promise.all([loadBuildingTileSource(1, 2, 14), loadBuildingTile(1, 2, 14)]);
    expect(mocks.getZxy).toHaveBeenCalledTimes(1);
    expect(features).toEqual([HOUSE]);
    expect(source!.data.byteLength).toBe(8);

    expect(await loadBuildingTile(1, 2, 14, source!)).toEqual([HOUSE]);
    expect(mocks.getZxy).toHaveBeenCalledTimes(1);
    expect(source!.data.byteLength).toBe(8);
  });

  it('is not kept in memory afterwards', async () => {
    await loadBuildingTileSource(1, 2, 14);
    await loadBuildingTileSource(1, 2, 14);
    expect(mocks.getZxy).toHaveBeenCalledTimes(2);
  });

  it('does not make a near tile wait for a distant one', async () => {
    await Promise.all([
      loadBuildingTileSource(1, 2, 14, TilePriority.EXPANDED_TERRAIN),
      loadBuildingTileSource(1, 2, 14, TilePriority.BUILDINGS),
    ]);
    expect(mocks.getZxy).toHaveBeenCalledTimes(2);
  });

  it('takes only its own buildings from a larger tile', async () => {
    mocks.maxZoom = 13;
    await initTileManager();
    const own = houseIn(3, 5);
    mocks.parseMVT.mockImplementation(async () => ({ features: [own, houseIn(2, 5)] }));
    expect(await loadBuildingTile(3, 5, 14)).toEqual([own]);
    expect(mocks.getZxy).toHaveBeenCalledExactlyOnceWith(13, 1, 2);
  });

  it('tells an empty tile from a failed one when loading click details', async () => {
    vi.useFakeTimers();
    try {
      mocks.getZxy.mockResolvedValue(undefined);
      expect(await loadBuildingTile(1, 2, 14)).toEqual([]);

      mocks.getZxy.mockRejectedValue(new Error('429'));
      const loads = [loadBuildingTile(1, 2, 14), loadBaseTile(1, 2, 14), loadTransportationTile(1, 2, 14)]
        .map(load => load.then(() => 'loaded', () => 'failed'));
      const drawn = loadBuildingTileSource(1, 2, 14);
      await vi.runAllTimersAsync();
      expect(await Promise.all(loads)).toEqual(['failed', 'failed', 'failed']);
      expect(await drawn).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a tile that cannot be read', async () => {
    mocks.parseMVT.mockRejectedValue(new Error('unreadable'));
    mocks.getZxy.mockResolvedValue({ data: new Uint8Array([0xff, 0xff]).buffer });
    await expect(loadBuildingTile(1, 2, 14)).rejects.toThrow();
  });
});
