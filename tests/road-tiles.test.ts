import { describe, expect, it, vi } from 'vitest';
import { tileToBounds } from '../src/tile-manager.js';
import { withoutBridges } from '../src/workers/build-roads.js';
import { getBorderTile, loadRoadTiles, type PlacedTile } from '../src/workers/road-tiles.js';
import type { ParsedFeature } from '../src/workers/types.js';

const TILE = { x: 8192, y: 8191, z: 14 }; // On the equator
const HOME = tileToBounds(TILE.x, TILE.y, TILE.z);
const SIZE = HOME.east - HOME.west;
/** Tiles repeat this share of their neighbors' edge. */
const BUFFER = 64 / 4096;

/** A road given in tiles from the home tile's north-west corner. */
interface Road { id: string; line: number[][]; properties: Record<string, unknown> }

const road = (id: string, line: number[][], properties: Record<string, unknown> = {}): Road =>
  ({ id, line, properties: { subtype: 'road', class: 'motorway', ...properties } });
const flags = (value: string, between?: [number, number]): Record<string, unknown> =>
  ({ road_flags: JSON.stringify([{ values: [value], ...(between && { between }) }]) });

/** The map tile at a distance, holding only its own piece of each road, as real tiles do. */
function tileAt(roads: Road[], dx: number, dy: number): PlacedTile {
  const features = roads.flatMap(({ id, line, properties }): ParsedFeature[] => {
    const inside = line.map(([x, y]) => x > dx - BUFFER && x < dx + 1 + BUFFER && y > dy - BUFFER && y < dy + 1 + BUFFER);
    const points: number[][] = [];
    line.forEach((point, i) => {
      if (i > 0 && inside[i] !== inside[i - 1]) points.push(cutAtEdge(line[i - 1], point, dx, dy));
      if (inside[i]) points.push(point);
    });
    if (points.length < 2) return [];
    return [{
      layer: 'segment',
      type: 'LineString',
      coordinates: points.map(([x, y]) => [HOME.west + x * SIZE, HOME.north - y * (HOME.north - HOME.south)]),
      properties: { id, ...properties },
    } as ParsedFeature];
  });
  return { dx, dy, bounds: tileToBounds(TILE.x + dx, TILE.y + dy, TILE.z), features };
}

function cutAtEdge([ax, ay]: number[], [bx, by]: number[], dx: number, dy: number): number[] {
  const at = [
    (dx - BUFFER - ax) / (bx - ax), (dx + 1 + BUFFER - ax) / (bx - ax),
    (dy - BUFFER - ay) / (by - ay), (dy + 1 + BUFFER - ay) / (by - ay),
  ].filter(t => t > 0 && t < 1).find(t => {
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    return x >= dx - BUFFER - 1e-9 && x <= dx + 1 + BUFFER + 1e-9 && y >= dy - BUFFER - 1e-9 && y <= dy + 1 + BUFFER + 1e-9;
  })!;
  return [ax + (bx - ax) * at, ay + (by - ay) * at];
}

async function load(roads: Road[], followBridges: boolean): Promise<{ tiles: PlacedTile[]; loaded: string[] }> {
  const request = vi.fn(async ({ dx, dy }: { dx: number; dy: number }) => tileAt(roads, dx, dy));
  const tiles = await loadRoadTiles(tileAt(roads, 0, 0), followBridges, request);
  expect(tiles[0]).toMatchObject({ dx: 0, dy: 0 });
  expect(request).toHaveBeenCalledTimes(tiles.length - 1);
  return { tiles, loaded: request.mock.calls.map(([{ dx, dy }]) => `${dx},${dy}`).sort() };
}

describe('neighbors loaded for roads', () => {
  it('are none for plain roads, and for what is never drawn', async () => {
    const line = [[-0.8, 0.5], [0.5, 0.5], [1.8, 0.5]];
    const roads = [
      road('plain', line),
      road('subway', line, { subtype: 'rail', class: 'subway', rail_flags: flags('is_tunnel', [0, 0.5]).road_flags }),
      road('inside', [[0.2, 0.2], [0.8, 0.2]], flags('is_bridge', [0.3, 0.6])),
    ];
    expect((await load(roads, true)).loaded).toEqual([]);
  });

  it('are those a partly bridge road goes through, to both of its ends', async () => {
    const roads = [road('long', [[-0.5, 0.5], [0.5, 0.5], [0.9, 0.9], [1.5, 1.5]], flags('is_bridge', [0.1, 0.2]))];
    expect((await load(roads, false)).loaded).toEqual(['-1,0', '1,1']);
  });

  it('go on past the next tile when the road does', async () => {
    const roads = [road('bend', [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5]], flags('is_bridge', [0.1, 0.2]))];
    expect((await load(roads, false)).loaded).toEqual(['1,0', '1,1']);
  });

  it('include whole bridges only when their height matters', async () => {
    const roads = [road('deck', [[0.5, 0.5], [1.5, 0.5]], flags('is_bridge'))];
    expect((await load(roads, false)).loaded).toEqual([]);
    expect((await load(roads, true)).loaded).toEqual(['1,0']);
  });

  it('follow a bridge made of several roads, and one that ends just past the border', async () => {
    const roads = [
      road('first', [[0.5, 0.5], [1 + BUFFER / 2, 0.5]], flags('is_bridge')),
      road('second', [[1 + BUFFER / 2, 0.5], [1.5, 1.5]], flags('is_bridge')),
    ];
    expect((await load(roads, true)).loaded).toContain('1,0');
    expect((await load(roads, true)).loaded).toContain('1,1');
  });

  it('include a tile whose corner a bridge clips', async () => {
    const roads = [road('clip', [[0.9, 0.51], [1.1, -0.49]], flags('is_bridge'))];
    expect((await load(roads, true)).loaded).toEqual(['1,-1', '1,0']);
  });
});

describe('neighbors that were not needed', () => {
  it('still have the roads near the border', () => {
    const roads = [
      road('main', [[1.005, 0.1], [1.005, 0.9]]),
      road('side', [[0.5, 0.5], [1.005, 0.5]]),
      road('inside', [[0.2, 0.2], [0.8, 0.2]]),
    ];
    const home = tileAt(roads, 0, 0);
    const { bounds } = tileAt(roads, 1, 0);
    const tile = getBorderTile(home, { dx: 1, dy: 0 }, bounds);
    expect(tile.features.map(feature => feature.properties.id)).toEqual(['main', 'side']);
    expect(tile).toMatchObject({ dx: 1, dy: 0, bounds, source: home });
  });
});

describe('painted ground of a long bridge', () => {
  // The bridge fills the home tile. It starts and ends in the tiles two borders away.
  const long = road('long', [[0.5, -0.5], [0.5, 0.5], [0.5, 1.5]], flags('is_bridge', [0.2, 0.8]));
  const far = road('far', [[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]], flags('is_bridge', [0, 0.9]));

  it.each([['straight', long], ['around a corner', far]])('has none of it, %s', async (_name, segment) => {
    const { tiles: [home, ...around] } = await load([segment], false);
    const painted = withoutBridges(home.features, [], home.bounds, around)
      .flatMap(feature => feature.coordinates as unknown as number[][][]);
    const paintedInside = painted.flat().filter(([lng, lat]) =>
      lng > HOME.west && lng < HOME.east && lat > HOME.south && lat < HOME.north);
    if (segment === long) expect(paintedInside).toEqual([]);
    // The last tenth is plain road again.
    else expect(Math.min(...paintedInside.map(([lng]) => (lng - HOME.west) / SIZE))).toBeCloseTo(0.3, 2);

    // Without its neighbors the tile can't tell, and paints the bridge.
    expect(withoutBridges(home.features, [], home.bounds)[0].coordinates).toHaveLength(1);
  });
});
