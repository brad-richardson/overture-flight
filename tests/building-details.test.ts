import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const square = (id: string, properties = {}) => ({
  type: 'Polygon',
  coordinates: [[[0.01, 0.01], [0.02, 0.01], [0.02, 0.02], [0.01, 0.02], [0.01, 0.01]]],
  properties: { id, ...properties },
  layer: 'building',
});

const loadBuildingTile = vi.fn(async (_x: number, _y: number, _z: number, _downloaded?: unknown) => [
  square('house'),
  square('station', { is_underground: true }),
]);

vi.mock('../src/scene.js', () => ({}));
vi.mock('../src/tile-manager.js', () => ({
  loadBuildingTile: (...args: Parameters<typeof loadBuildingTile>) => loadBuildingTile(...args),
  loadBaseTile: async () => [],
  loadTransportationTile: async () => [],
  getTileZoom: () => 14,
  lngLatToTile: () => [8192, 8191],
}));

import {
  findFeaturesAtLocation,
  registerBuildingsForPicking,
  setFeaturePickerEnabled,
  unregisterTileForLazyPicking,
} from '../src/feature-picker.js';

const KEY = 'buildings-14/8192/8191';
const DOWNLOADED = { x: 8192, y: 8191, z: 14, data: new ArrayBuffer(0) };
const addTile = () => registerBuildingsForPicking(8192, 8191, 14, KEY, DOWNLOADED);
const idsAtClick = () => findFeaturesAtLocation(0.015, 0.015).map(f => f.properties.id);

describe('details of a clicked building', () => {
  beforeEach(() => {
    setFeaturePickerEnabled(false);
    unregisterTileForLazyPicking(KEY);
    loadBuildingTile.mockClear();
  });

  it('are not loaded while clicking is off', async () => {
    addTile();
    await Promise.resolve();
    expect(loadBuildingTile).not.toHaveBeenCalled();
    expect(idsAtClick()).toEqual([]);
  });

  it('load for tiles already there when clicking is turned on', async () => {
    addTile();
    setFeaturePickerEnabled(true);
    await vi.waitFor(() => expect(idsAtClick()).toEqual(['house']));
    expect(loadBuildingTile).toHaveBeenCalledExactlyOnceWith(8192, 8191, 14, undefined);
  });

  it('load for new tiles while clicking is on, and go away with the tile', async () => {
    setFeaturePickerEnabled(true);
    addTile();
    await vi.waitFor(() => expect(idsAtClick()).toEqual(['house']));
    expect(loadBuildingTile).toHaveBeenCalledExactlyOnceWith(8192, 8191, 14, DOWNLOADED);
    unregisterTileForLazyPicking(KEY);
    expect(idsAtClick()).toEqual([]);
  });

  it('are dropped if the tile is gone before they arrive', async () => {
    setFeaturePickerEnabled(true);
    addTile();
    unregisterTileForLazyPicking(KEY);
    await new Promise(resolve => setTimeout(resolve));
    expect(idsAtClick()).toEqual([]);
  });

  it('load for a tile that arrives while clicking is turned off and on during the first round', async () => {
    const other = 'buildings-14/8193/8191';
    let finishFirst = () => {};
    loadBuildingTile.mockImplementationOnce(() => new Promise(resolve => { finishFirst = () => resolve([]); }));
    registerBuildingsForPicking(8193, 8191, 14, other, DOWNLOADED);
    setFeaturePickerEnabled(true);
    setFeaturePickerEnabled(false);
    addTile();
    setFeaturePickerEnabled(true);
    finishFirst();
    await vi.waitFor(() => expect(idsAtClick()).toEqual(['house']));
    unregisterTileForLazyPicking(other);
  });

  describe('after a failed download', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('are asked for again, but only after a pause', async () => {
      loadBuildingTile.mockRejectedValueOnce(new Error('429'));
      setFeaturePickerEnabled(true);
      addTile();
      await vi.advanceTimersByTimeAsync(5_000);
      setFeaturePickerEnabled(false);
      setFeaturePickerEnabled(true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(loadBuildingTile).toHaveBeenCalledTimes(1);
      expect(idsAtClick()).toEqual([]);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(loadBuildingTile).toHaveBeenCalledTimes(2);
      expect(idsAtClick()).toEqual(['house']);
    });

    it('are not asked for again once the tile is gone', async () => {
      loadBuildingTile.mockRejectedValueOnce(new Error('429'));
      setFeaturePickerEnabled(true);
      addTile();
      await vi.advanceTimersByTimeAsync(0);
      unregisterTileForLazyPicking(KEY);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(loadBuildingTile).toHaveBeenCalledTimes(1);
    });
  });
});
