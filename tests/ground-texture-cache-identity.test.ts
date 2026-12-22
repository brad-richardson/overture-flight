import { describe, expect, it } from 'vitest';
import { createPersistentTextureCacheKey } from '../src/cache/indexed-db-texture-cache.js';
import {
  createGroundTextureCacheNamespace,
  GROUND_TEXTURE_RENDER_VERSION,
  type GroundTextureCacheIdentity,
} from '../src/ground-texture/persistent-cache-identity.js';
import type { OvertureSources } from '../src/overture-sources.js';
import { buildRoadField, getMetersPerPixel } from '../src/workers/road-field.js';
import { addShores } from '../src/workers/shore-field.js';
import type { ParsedFeature, TileBounds } from '../src/workers/types.js';

const sources: OvertureSources = {
  release: '2026-07-01.0',
  buildings: 'https://tiles.example/2026-07-01.0/buildings.pmtiles',
  base: 'https://tiles.example/2026-07-01.0/base.pmtiles',
  transportation: 'https://tiles.example/2026-07-01.0/transportation.pmtiles',
  divisions: 'https://tiles.example/2026-07-01.0/divisions.pmtiles',
};

function identityFor(
  resolvedSources: OvertureSources,
  overrides: Partial<GroundTextureCacheIdentity> = {}
): GroundTextureCacheIdentity {
  return {
    baseSource: resolvedSources.base,
    transportationSource: resolvedSources.transportation,
    textureSize: 1024,
    roadFieldSize: 1024,
    includeNeighbors: true,
    includeTransportation: true,
    omitBridges: true,
    renderVersion: GROUND_TEXTURE_RENDER_VERSION,
    ...overrides,
  };
}

describe('ground texture persistent cache identity', () => {
  it('is stable across deployments and ignores non-rendered Overture themes', () => {
    const original = createGroundTextureCacheNamespace(identityFor(sources));
    const unrelatedChanges: OvertureSources = {
      ...sources,
      release: 'another-release-label',
      buildings: `${sources.buildings}?revision=2`,
      divisions: `${sources.divisions}?revision=2`,
    };

    expect(createGroundTextureCacheNamespace(identityFor({ ...sources }))).toBe(original);
    expect(createGroundTextureCacheNamespace(identityFor(unrelatedChanges))).toBe(original);
    expect(original).not.toContain('BUILD_HASH');
  });

  it('invalidates for every input that can affect rendered pixels', () => {
    const identity = identityFor(sources);
    const original = createGroundTextureCacheNamespace(identity);
    const changes: GroundTextureCacheIdentity[] = [
      { ...identity, baseSource: `${identity.baseSource}?revision=2` },
      { ...identity, transportationSource: `${identity.transportationSource}?revision=2` },
      { ...identity, textureSize: 512 },
      { ...identity, roadFieldSize: 512 },
      { ...identity, includeNeighbors: false },
      { ...identity, includeTransportation: false },
      { ...identity, omitBridges: false },
      { ...identity, renderVersion: identity.renderVersion + 1 },
    ];

    for (const changedIdentity of changes) {
      expect(createGroundTextureCacheNamespace(changedIdentity)).not.toBe(original);
    }
  });

  it('does not alias source URLs that collide under the previous 32-bit hash', () => {
    const identity = identityFor(sources);
    const first = createGroundTextureCacheNamespace({
      ...identity,
      baseSource: 'https://b/sdernx6r1t6t',
    });
    const second = createGroundTextureCacheNamespace({
      ...identity,
      baseSource: 'https://b/6gcuqi19ochhu',
    });

    expect(first).not.toBe(second);
    expect(first).toContain('https://b/sdernx6r1t6t');
    expect(second).toContain('https://b/6gcuqi19ochhu');
  });

  it('builds stable tile keys and isolates tiles and render namespaces', () => {
    const namespace = createGroundTextureCacheNamespace(identityFor(sources));
    const tileKey = 'ground-14/8731/5942';
    const key = createPersistentTextureCacheKey(tileKey, namespace);

    expect(key).toBe(`${namespace}:${tileKey}`);
    expect(createPersistentTextureCacheKey(tileKey, namespace)).toBe(key);
    expect(createPersistentTextureCacheKey('ground-14/8732/5942', namespace)).not.toBe(key);
    expect(createPersistentTextureCacheKey(tileKey, `${namespace}-changed`)).not.toBe(key);
  });

  it('has a new version whenever roads and shores are drawn in another way', () => {
    const size = 24;
    const bounds: TileBounds = { west: 0, east: 0.001, south: 0, north: 0.001 };
    const toLngLat = ([x, y]: number[]): number[] => [((x + 0.5) / size) * 0.001, (1 - (y + 0.5) / size) * 0.001];
    const area = (layer: string, className: string, ring: number[][]): ParsedFeature => ({
      layer, type: 'Polygon', properties: { class: className }, coordinates: [[...ring, ring[0]].map(toLngLat)],
    }) as unknown as ParsedFeature;
    const meters = getMetersPerPixel(bounds, size);
    const field = buildRoadField([
      { width: 3 * meters, tone: 0.5, priority: 1, lines: [[[-5, 3.3], [30, 5.1]].map(toLngLat)] },
    ], bounds, size);
    addShores(field, [
      area('water', 'river', [[-9, 15.2], [40, 13.1], [40, 40], [-9, 40]]),
      area('water', 'pond', [[2.1, 8.2], [10.3, 9.6], [10.2, 10.1], [2, 8.7]]),
      area('water', 'canal', [[12.1, 9.8], [20.4, 8.1], [20.5, 8.7], [12.2, 10.4]]),
      area('infrastructure', 'pier', [[8.2, 12], [8.8, 12], [11.4, 20.1], [10.8, 20.1]]),
    ], bounds, size, 0);
    const picture: number[] = [];
    for (let i = 0; i < field.length; i += 4) if ((i / 4) % 7 === 0) picture.push(field[i], field[i + 1], field[i + 3]);

    // If this fails and the change is meant to be seen, raise the version and copy the new values.
    // Without a new version, people keep seeing the pictures that their browsers have stored.
    const expected = `
      15 128 0 3 128 0 0 0 0 0 0 0 40 128 0 28 128 0 17 128 0 76 128 0 65 128 0 54 128 0 42 128 0 101 128
      0 90 128 0 79 128 0 115 128 0 120 128 0 114 128 0 103 128 0 91 128 0 102 128 0 113 128 0 55 128 24
      66 128 0 78 128 0 18 128 1 30 128 33 41 128 20 53 128 39 0 255 75 4 128 23 16 128 73 0 0 45 0 255 82
      0 0 81 0 0 30 0 255 69 0 0 74 0 0 62 0 0 25 0 255 60 0 0 51 0 0 0 0 0 10 0 0 40 0 0 16 0 0 25 0 0 34
      0 0 44 0 0 53 0 0 62 0 0 72 0 0 82 0 0 91 0 0 100 0 0 110 0 0 119 0 0 127 0 0 138 0 0 147 0 0 156 0
      0 111 0 0 175 0 0 184 0 0 98 0 0 203 0 0 212 0 0 214 0 0 122 0 0 240 0 0 249 0 0 89 0 0 255 0 0 255
      0 0 204 0 0 167 0 0 255 0 0 255 0 0 128 0 0 255 0 0 255 0 0 208 0 0 227 0 0 255
    `.trim().split(/\s+/).map(Number);
    expect(GROUND_TEXTURE_RENDER_VERSION).toBe(6);
    expect(picture).toHaveLength(expected.length);
    // Another computer may round differently.
    expect(picture.filter((value, i) => Math.abs(value - expected[i]) > 1), picture.join(' ')).toEqual([]);
  });
});
