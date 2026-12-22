import { afterEach, describe, expect, it, vi } from 'vitest';
import { TreeBaseTileLoader } from '../src/workers/tree-base-tile.js';
import type { ParsedFeature } from '../src/workers/types.js';

const feature = (layer: string): ParsedFeature => ({ type: 'Polygon', coordinates: [], properties: {}, layer });
const tile = { sourceIdentity: 'base.pmtiles', z: 13, x: 1, y: 2 };

describe('base tiles for trees', () => {
  afterEach(() => vi.restoreAllMocks());

  it('downloads and parses a tile once for all the game tiles that share it', async () => {
    const loader = new TreeBaseTileLoader();
    const fetchData = vi.fn(async () => new ArrayBuffer(1));
    const parse = vi.fn(() => [feature('land_cover'), feature('water')]);

    const results = await Promise.all([1, 2, 3, 4].map(() => loader.load(tile, fetchData, parse)));

    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledTimes(1);
    for (const { landCover, water } of results) {
      expect(landCover.map(f => f.layer)).toEqual(['land_cover']);
      expect(water.map(f => f.layer)).toEqual(['water']);
    }
  });

  it('tries again after a failed download', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loader = new TreeBaseTileLoader();
    const fetchData = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(new ArrayBuffer(1));

    expect((await loader.load(tile, fetchData, () => [feature('water')])).water).toEqual([]);
    expect((await loader.load(tile, fetchData, () => [feature('water')])).water).toHaveLength(1);
  });
});
