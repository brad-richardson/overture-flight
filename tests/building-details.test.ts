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

const loadBaseTile = vi.fn(async (): Promise<object[]> => []);

vi.mock('../src/scene.js', () => ({}));
vi.mock('../src/tile-manager.js', () => ({
  loadBuildingTile: (...args: Parameters<typeof loadBuildingTile>) => loadBuildingTile(...args),
  loadBaseTile: () => loadBaseTile(),
  loadTransportationTile: async () => [],
  getTileZoom: () => 14,
  lngLatToTile: () => [8192, 8191],
}));

import {
  findFeaturesAtLocation,
  registerBuildingsForPicking,
  registerTileForLazyPicking,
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

    async function loadGroundOnce(): Promise<void> {
      registerTileForLazyPicking(98, 0, 14, 'ground-14/98/0');
      await vi.advanceTimersByTimeAsync(0);
      unregisterTileForLazyPicking('ground-14/98/0');
    }

    it('keep their longer pause after a tile that was already downloaded', async () => {
      setFeaturePickerEnabled(true);
      await loadGroundOnce();
      loadBaseTile.mockRejectedValue(new Error('429'));
      await loadGroundOnce();
      await vi.advanceTimersByTimeAsync(15_000);
      addTile(); // Handed over, so this says nothing about the servers
      await vi.advanceTimersByTimeAsync(0);
      loadBaseTile.mockClear();

      registerTileForLazyPicking(99, 0, 14, 'ground-14/99/0');
      await vi.advanceTimersByTimeAsync(29_000);
      expect(loadBaseTile).toHaveBeenCalledTimes(1);
      loadBaseTile.mockResolvedValue([]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(loadBaseTile).toHaveBeenCalledTimes(2);
      unregisterTileForLazyPicking('ground-14/99/0');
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

    it('are asked for less and less often while the servers refuse, whatever else loads', async () => {
      const keys: string[] = [];
      setFeaturePickerEnabled(true);
      await loadGroundOnce(); // So that the first pause is the short one
      loadBaseTile.mockClear();
      loadBaseTile.mockRejectedValue(new Error('429'));
      for (let x = 0; x < 13; x++) {
        keys.push(`ground-14/${x}/0`);
        registerTileForLazyPicking(x, 0, 14, `ground-14/${x}/0`);
      }
      for (let x = 0; x < 60; x++) {
        keys.push(`buildings-14/${x}/0`);
        const isHandedOver = x % 2 === 0; // Otherwise it is downloaded when clicking is turned on
        setFeaturePickerEnabled(isHandedOver);
        registerBuildingsForPicking(x, 0, 14, `buildings-14/${x}/0`, DOWNLOADED);
        setFeaturePickerEnabled(true);
        await vi.advanceTimersByTimeAsync(10_000);
      }
      // At first and after 15, 45, 105, 225 and 465 seconds
      expect(loadBaseTile).toHaveBeenCalledTimes(6 * 13);

      // Once all is well again, the next failure starts with a short pause.
      loadBaseTile.mockResolvedValue([]);
      await vi.advanceTimersByTimeAsync(240_000);
      loadBaseTile.mockClear();
      loadBaseTile.mockRejectedValueOnce(new Error('429'));
      keys.push('ground-14/99/0');
      registerTileForLazyPicking(99, 0, 14, 'ground-14/99/0');
      await vi.advanceTimersByTimeAsync(16_000);
      expect(loadBaseTile).toHaveBeenCalledTimes(2);
      keys.forEach(unregisterTileForLazyPicking);
    });
  });
});
