import { afterEach, describe, expect, it, vi } from 'vitest';

const [x, y] = [8192, 8191];
const area = (layer: string, id: string) => ({
  type: 'Polygon',
  coordinates: [[[0.01, 0.01], [0.02, 0.01], [0.02, 0.02], [0.01, 0.02], [0.01, 0.01]]],
  properties: { id },
  layer,
});
const road = { type: 'LineString', coordinates: [[0.01, 0.012], [0.02, 0.012]], properties: { id: 'bridge' }, layer: 'segment' };

vi.mock('../src/scene.js', () => ({}));
vi.mock('../src/tile-manager.js', () => ({
  loadBaseTile: async () => [area('land_use', 'park'), area('water', 'river')],
  loadTransportationTile: async () => [road],
  getTileZoom: () => 14,
  lngLatToTile: () => [x, y],
}));

import {
  findFeaturesAtLocation,
  getStoredFeatureCount,
  registerTileForLazyPicking,
  setFeaturePickerEnabled,
  unregisterTileForLazyPicking,
} from '../src/feature-picker.js';

// The key that ground-layer.ts uses
const KEY = `ground-14/${x}/${y}`;
const NEXT_KEY = `ground-14/${x + 1}/${y}`;
const idsAt = (lng: number, lat: number) => findFeaturesAtLocation(lng, lat).map(f => f.properties.id);

describe('clicking the ground', () => {
  afterEach(() => {
    unregisterTileForLazyPicking(KEY);
    unregisterTileForLazyPicking(NEXT_KEY);
    setFeaturePickerEnabled(false);
  });

  it('finds what the ground is made of, with a road before the water below it', async () => {
    setFeaturePickerEnabled(true);
    registerTileForLazyPicking(x, y, 14, KEY);
    await vi.waitFor(() => expect(idsAt(0.015, 0.015)).toEqual(['river']));
    expect(idsAt(0.015, 0.012)).toEqual(['bridge', 'river']);
    expect(idsAt(0.03, 0.03)).toEqual([]);
  });

  it('lists something that reaches into several tiles once', async () => {
    setFeaturePickerEnabled(true);
    registerTileForLazyPicking(x, y, 14, KEY);
    registerTileForLazyPicking(x + 1, y, 14, NEXT_KEY);
    await vi.waitFor(() => expect(getStoredFeatureCount().tiles).toBe(2));
    expect(idsAt(0.015, 0.012)).toEqual(['bridge', 'river']);
  });
});
