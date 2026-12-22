import { describe, expect, it } from 'vitest';
import { getTilesToLoad, getTilesToUnload } from '../src/tile-manager.js';
import { getExpandedTilesToLoad } from '../src/ground-texture/expanded-ground-layer.js';
import { orderTilesAhead } from '../src/tile-order.js';
import { footprintArea, isSkylineBuilding } from '../src/skyline-filter.js';
import { shadowFocusAhead, shadowNeedsRefresh } from '../src/shadow-focus.js';
import type { BuildingFeatureInput } from '../src/workers/types.js';

const BOSTON = { lng: -71.07, lat: 42.354 };

describe('core tiles ahead of the plane', () => {
  it('are never unloaded while they are still wanted', () => {
    for (let heading = 0; heading < 360; heading += 15) {
      const keys = getTilesToLoad(BOSTON.lng, BOSTON.lat, heading, 60).map(tile => tile.key);
      expect(getTilesToUnload(BOSTON.lng, BOSTON.lat, keys, 2, new Set(keys))).toEqual([]);
    }
  });

  it('are unloaded once the plane turns away', () => {
    const north = getTilesToLoad(BOSTON.lng, BOSTON.lat, 0, 60).map(tile => tile.key);
    const south = new Set(getTilesToLoad(BOSTON.lng, BOSTON.lat, 180, 60).map(tile => tile.key));
    expect(getTilesToUnload(BOSTON.lng, BOSTON.lat, north, 2, south).length).toBeGreaterThan(0);
  });
});

describe('tile order', () => {
  it('loads the nearest tile ahead first and the farthest behind last', () => {
    const ring = [-2, -1, 0, 1, 2].flatMap(dy => [-2, -1, 0, 1, 2].map(dx => ({ dx, dy })))
      .filter(({ dx, dy }) => dx !== 0 || dy !== 0);
    const north = orderTilesAhead(ring, 0);
    expect(north[0]).toEqual({ dx: 0, dy: -1 });
    expect(north.at(-1)!.dy).toBe(2);
    expect(orderTilesAhead(ring, 90)[0]).toEqual({ dx: 1, dy: 0 });
  });

  it('applies to the outer terrain ring', () => {
    const tiles = getExpandedTilesToLoad(BOSTON.lng, BOSTON.lat, new Set(), 180);
    const centerY = (Math.min(...tiles.map(t => t.y)) + Math.max(...tiles.map(t => t.y))) / 2;
    expect(tiles[0].y).toBe(centerY + 2);
    expect(tiles.at(-1)!.y).toBe(centerY - 4);
  });
});

describe('distant buildings', () => {
  const box = (meters: number, properties: BuildingFeatureInput['properties']): BuildingFeatureInput => {
    const dLat = meters / 111_320;
    const dLng = dLat / Math.cos((BOSTON.lat * Math.PI) / 180);
    const { lng, lat } = BOSTON;
    return {
      type: 'Polygon',
      coordinates: [[[lng, lat], [lng + dLng, lat], [lng + dLng, lat + dLat], [lng, lat + dLat], [lng, lat]]],
      properties,
    };
  };

  it('measures footprints in square meters', () => {
    expect(footprintArea(box(20, {}))).toBeCloseTo(400, 0);
  });

  it('keeps tall or large buildings and drops the rest', () => {
    expect(isSkylineBuilding(box(8, { height: 60 }))).toBe(true);
    expect(isSkylineBuilding(box(8, { num_floors: 12 }))).toBe(true);
    expect(isSkylineBuilding(box(40, {}))).toBe(true);
    expect(isSkylineBuilding(box(10, { height: 9 }))).toBe(false);
  });
});

describe('sun shadow area', () => {
  it('sits ahead of the plane', () => {
    const east = shadowFocusAhead(100, 50, 90, 1000);
    expect(east.x).toBeCloseTo(1100);
    expect(east.z).toBeCloseTo(50);
    expect(shadowFocusAhead(0, 0, 0, 1000).z).toBeCloseTo(-1000);
  });

  it('is only redrawn after real movement', () => {
    const at = { x: 0, z: 0 };
    expect(shadowNeedsRefresh(null, at, 120)).toBe(true);
    expect(shadowNeedsRefresh(at, { x: 100, z: 0 }, 120)).toBe(false);
    expect(shadowNeedsRefresh(at, { x: 100, z: 100 }, 120)).toBe(true);
  });
});
