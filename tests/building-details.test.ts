import { beforeEach, describe, expect, it, vi } from 'vitest';

const square = (id: string, properties = {}) => ({
  type: 'Polygon',
  coordinates: [[[0.01, 0.01], [0.02, 0.01], [0.02, 0.02], [0.01, 0.02], [0.01, 0.01]]],
  properties: { id, ...properties },
  layer: 'building',
});

const loadBuildingTile = vi.fn(async (_x: number, _y: number, _z: number) => [
  square('house'),
  square('station', { is_underground: true }),
]);

vi.mock('../src/scene.js', () => ({}));
vi.mock('../src/tile-manager.js', () => ({
  loadBuildingTile: (x: number, y: number, z: number) => loadBuildingTile(x, y, z),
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
const idsAtClick = () => findFeaturesAtLocation(0.015, 0.015).map(f => f.properties.id);

describe('details of a clicked building', () => {
  beforeEach(() => {
    setFeaturePickerEnabled(false);
    unregisterTileForLazyPicking(KEY);
    loadBuildingTile.mockClear();
  });

  it('are not loaded while clicking is off', async () => {
    registerBuildingsForPicking(8192, 8191, 14, KEY);
    await Promise.resolve();
    expect(loadBuildingTile).not.toHaveBeenCalled();
    expect(idsAtClick()).toEqual([]);
  });

  it('load for tiles already there when clicking is turned on', async () => {
    registerBuildingsForPicking(8192, 8191, 14, KEY);
    setFeaturePickerEnabled(true);
    await vi.waitFor(() => expect(idsAtClick()).toEqual(['house']));
    expect(loadBuildingTile).toHaveBeenCalledExactlyOnceWith(8192, 8191, 14);
  });

  it('load for new tiles while clicking is on, and go away with the tile', async () => {
    setFeaturePickerEnabled(true);
    registerBuildingsForPicking(8192, 8191, 14, KEY);
    await vi.waitFor(() => expect(idsAtClick()).toEqual(['house']));
    unregisterTileForLazyPicking(KEY);
    expect(idsAtClick()).toEqual([]);
  });

  it('are dropped if the tile is gone before they arrive', async () => {
    setFeaturePickerEnabled(true);
    registerBuildingsForPicking(8192, 8191, 14, KEY);
    unregisterTileForLazyPicking(KEY);
    await new Promise(resolve => setTimeout(resolve));
    expect(idsAtClick()).toEqual([]);
  });
});
