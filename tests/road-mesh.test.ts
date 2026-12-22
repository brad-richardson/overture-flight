import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildTerrainGrid } from '../src/ground-texture/terrain-grid.js';
import { tileToBounds } from '../src/tile-manager.js';
import { buildRoads, createProjection, withoutBridges, type RoadTile } from '../src/workers/build-roads.js';
import { ROAD_CLEARANCE, type RoadMeshData } from '../src/workers/road-mesh.js';
import {
  gridCrossings, gridHeight, splitOnGrid, TerrainSurface, type TerrainGrid,
} from '../src/workers/terrain-surface.js';
import type { ParsedFeature, SceneOrigin } from '../src/workers/types.js';

const SEGMENTS = 8;
const TILE = { x: 8192, y: 8191, z: 14 }; // On the equator
const HOME = tileToBounds(TILE.x, TILE.y, TILE.z);
const ORIGIN: SceneOrigin = { lng: 0, lat: 0, metersPerDegLat: 111320, metersPerDegLng: 111320 };
const HALF = ((HOME.east - HOME.west) / 2) * ORIGIN.metersPerDegLng;

type Ground = (x: number, z: number) => number;
const FLAT: Ground = () => 10;
/** Steep and uneven, and different at every corner of the grid. */
const HILLS: Ground = (x, z) => 200 + 60 * Math.sin(x / 210) + 45 * Math.cos(z / 170) + 20 * Math.sin((x + z) / 90);

const lngOf = (x: number): number => (HOME.west + HOME.east) / 2 + x / ORIGIN.metersPerDegLng;
const latOf = (z: number): number => (HOME.north + HOME.south) / 2 - z / ORIGIN.metersPerDegLat;

/** Coordinates are meters from the middle of the home tile. */
function road(id: string, line: number[][], properties: Record<string, unknown> = {}): ParsedFeature {
  return {
    layer: 'segment',
    type: 'LineString',
    coordinates: line.map(([x, z]) => [lngOf(x), latOf(z)]),
    properties: { id, subtype: 'road', class: 'primary', ...properties },
  } as ParsedFeature;
}
const bridge = (level = 1, between?: [number, number]): Record<string, unknown> => ({
  road_flags: JSON.stringify([{ values: ['is_bridge'], ...(between && { between }) }]),
  level_rules: JSON.stringify([{ value: level, ...(between && { between }) }]),
});
const water = (x0: number, z0: number, x1: number, z1: number): ParsedFeature => ({
  layer: 'water',
  type: 'Polygon',
  coordinates: [[[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]].map(([x, z]) => [lngOf(x), latOf(z)])],
  properties: { subtype: 'river' },
}) as unknown as ParsedFeature;

/** The tile `east` steps to the east, with its neighbors. All hold the same roads. */
function tilesAround(east: number, ground: Ground, features: ParsedFeature[]): RoadTile[] {
  const center = 2 * HALF * east;
  const cell = (2 * HALF + 4) / SEGMENTS;
  const tiles: RoadTile[] = [];
  for (const dy of [0, -1, 1]) {
    for (const dx of [0, -1, 1]) {
      const minX = (2 * dx - 1) * HALF - 2;
      const minZ = (2 * dy - 1) * HALF - 2;
      const heights = new Float32Array((SEGMENTS + 1) ** 2);
      for (let row = 0; row <= SEGMENTS; row++) {
        for (let column = 0; column <= SEGMENTS; column++) {
          heights[row * (SEGMENTS + 1) + column] = ground(center + minX + column * cell, minZ + row * cell);
        }
      }
      tiles.push({
        dx,
        dy,
        bounds: tileToBounds(TILE.x + east + dx, TILE.y + dy, TILE.z),
        grid: { minX, minZ, cellX: cell, cellZ: cell, segments: SEGMENTS, heights },
        features,
      });
    }
  }
  return tiles;
}

const build = (
  features: ParsedFeature[],
  { ground = FLAT, base = [], raiseAll = false, east = 0 }:
  { ground?: Ground; base?: ParsedFeature[]; raiseAll?: boolean; east?: number } = {}
): { mesh: RoadMeshData | null; terrain: TerrainSurface } => {
  const tiles = tilesAround(east, ground, features);
  return {
    mesh: buildRoads({ origin: ORIGIN, tiles, baseFeatures: base, raiseAll }),
    terrain: new TerrainSurface(tiles[0].grid!, tiles.slice(1).map(tile => tile.grid!)),
  };
};

type Point = [number, number, number];
/** Triangles of road tops, told from concrete by what they are made of. */
function tops(mesh: RoadMeshData): Point[][] {
  const result: Point[][] = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const corners = [...mesh.indices.slice(i, i + 3)];
    if ((mesh.lanes[corners[0] * 4 + 3] / 32767) * 8 < 1) continue;
    result.push(corners.map((corner): Point => [...mesh.positions.slice(corner * 3, corner * 3 + 3)] as Point));
  }
  return result;
}
const highestNear = (mesh: RoadMeshData, x: number, z: number, reach = 14): number => Math.max(
  ...tops(mesh).flat().filter(([px, , pz]) => Math.hypot(px - x, pz - z) < reach).map(([, y]) => y));

const WEIGHTS = [[1 / 3, 1 / 3, 1 / 3], [0.8, 0.1, 0.1], [0.1, 0.8, 0.1], [0.1, 0.1, 0.8], [0.5, 0.5, 0], [0, 0.5, 0.5]];
/** Heights over the drawn ground, all over a triangle. */
const gaps = (triangle: Point[], terrain: TerrainSurface): number[] => WEIGHTS.map(weights => {
  const [x, y, z] = [0, 1, 2].map(axis => weights.reduce((sum, w, i) => sum + w * triangle[i][axis], 0));
  return y - terrain.heightAt(x, z);
});

describe('drawn ground', () => {
  const [{ grid }] = tilesAround(0, HILLS, []);
  const drawn = grid!;

  it('matches the triangles of the plane geometry the ground is made of', () => {
    const plane = new THREE.PlaneGeometry(SEGMENTS, SEGMENTS, SEGMENTS, SEGMENTS);
    const index = plane.getIndex()!;
    for (let i = 0; i < index.count; i += 3) {
      const corners = [0, 1, 2].map(k => index.getX(i + k));
      const spots = corners.map(corner => ({ column: corner % (SEGMENTS + 1), row: Math.floor(corner / (SEGMENTS + 1)) }));
      const x = drawn.minX + (spots.reduce((sum, { column }) => sum + column, 0) / 3) * drawn.cellX;
      const z = drawn.minZ + (spots.reduce((sum, { row }) => sum + row, 0) / 3) * drawn.cellZ;
      const mean = corners.reduce((sum, corner) => sum + drawn.heights[corner], 0) / 3;
      expect(gridHeight(drawn, x, z)).toBeCloseTo(mean, 2);
    }
  });

  it('cuts shapes along those triangles without losing any of them', () => {
    const area = (polygon: readonly (readonly number[])[]): number => Math.abs(polygon.reduce((sum, a, i) => {
      const b = polygon[(i + 1) % polygon.length];
      return sum + a[0] * b[1] - b[0] * a[1];
    }, 0)) / 2;
    const shape = [[-700, -300], [500, -420], [810, 640], [-90, 300]];
    const pieces = splitOnGrid(drawn, shape);
    expect(pieces.length).toBeGreaterThan(10);
    expect(pieces.reduce((sum, piece) => sum + area(piece), 0)).toBeCloseTo(area(shape), 3);
    for (const piece of pieces) {
      piece.forEach(([ax, az], i) => {
        const [bx, bz] = piece[(i + 1) % piece.length];
        expect(gridCrossings(drawn, ax, az, bx, bz).filter(t => t > 1e-3 && t < 1 - 1e-3)).toEqual([]);
      });
    }
  });

  it('is sampled from the elevation tile the way the terrain shader does it', () => {
    const size = 256;
    const elevation = new Float32Array(size * size);
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) elevation[row * size + column] = 3 * column + 2 * row;
    }
    const projection = createProjection(ORIGIN, HOME);
    const result: TerrainGrid = buildTerrainGrid({
      bounds: HOME, segments: SEGMENTS, elevation, elevationSize: size, elevationBounds: HOME, exaggeration: 1,
      usesHalfFloats: false, project: (lng, lat) => ({ x: projection.x(lng), z: projection.z(lat) }), center: { x: 0, z: 0 },
    });
    // The middle lies between pixels 127 and 128. Outside the tile, the edge pixels repeat.
    expect(gridHeight(result, 0, 0)).toBeCloseTo(5 * 127.5, 2);
    expect(result.heights[0]).toBe(0);
    expect(result.heights[result.heights.length - 1]).toBe(5 * 255);
  });
});

it('comes with the sphere three would measure around it', () => {
  const { mesh } = build([road('b', [[-300, -40], [350, 90]], bridge())], { ground: HILLS });
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(mesh!.positions, 3));
  geometry.computeBoundingSphere();
  const { center, radius } = geometry.boundingSphere!;
  expect(radius).toBeGreaterThan(300);
  expect(mesh!.sphere.radius).toBeCloseTo(radius, 3);
  center.toArray().forEach((value, axis) => expect(mesh!.sphere.center[axis]).toBeCloseTo(value, 3));
});

describe('raised roads', () => {
  const streets = [
    road('a', [[-600, -500], [-100, -80], [0, 0], [420, 130], [700, 600]]),
    road('b', [[-300, 500], [0, 0], [200, -700]], { class: 'secondary' }),
    road('c', [[0, 0], [600, -300]], { class: 'motorway' }),
  ];

  it('stay clear of rough ground everywhere, except where they end', () => {
    const { mesh, terrain } = build(streets, { ground: HILLS, raiseAll: true });
    const triangles = tops(mesh!);
    expect(triangles.length).toBeGreaterThan(100);
    const ends = [[-600, -500], [700, 600], [-300, 500], [200, -700], [600, -300]];
    let checked = 0;
    for (const triangle of triangles) {
      if (triangle.some(([x, , z]) => ends.some(end => Math.hypot(end[0] - x, end[1] - z) < 45))) continue;
      checked++;
      for (const gap of gaps(triangle, terrain)) expect(gap).toBeGreaterThan(ROAD_CLEARANCE - 0.01);
    }
    expect(checked).toBeGreaterThan(80);
  });

  it('dip under the painted road where they end', () => {
    const { mesh, terrain } = build(streets, { ground: HILLS, raiseAll: true });
    const last = tops(mesh!).flat().filter(([x, , z]) => Math.hypot(x - 600, z + 300) < 9);
    expect(last.length).toBeGreaterThan(0);
    expect(Math.min(...last.map(([x, y, z]) => y - terrain.heightAt(x, z)))).toBeLessThan(0);
  });

  it('are left to the painted ground unless asked for, or too narrow', () => {
    expect(build(streets).mesh).toBeNull();
    expect(build([road('alley', [[-300, 0], [300, 0]], { class: 'service' })], { raiseAll: true }).mesh).toBeNull();
  });

  it('always show the side their direction says', () => {
    const { mesh } = build([...streets, road('d', [[-500, 300], [500, 300]], bridge())], { ground: HILLS, raiseAll: true });
    const { positions, normals, indices } = mesh!;
    const at = (i: number): THREE.Vector3 => new THREE.Vector3().fromArray(positions, i * 3);
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])];
      const face = b.sub(a).cross(c.sub(a));
      if (face.length() < 0.5) continue;
      expect(face.dot(new THREE.Vector3().fromArray(normals, indices[i] * 4))).toBeGreaterThan(0);
    }
  });
});

describe('bridges', () => {
  it('leave room for the road below and come down to the ground at both ends', () => {
    const { mesh } = build([
      road('over', [[-400, 0], [-60, 0]]),
      road('deck', [[-60, 0], [60, 0]], bridge()),
      road('on', [[60, 0], [400, 0]]),
      road('under', [[0, -300], [0, 300]]),
    ]);
    expect(highestNear(mesh!, 0, 0)).toBeGreaterThan(10 + 5.4);
    expect(highestNear(mesh!, -395, 0, 30)).toBe(-Infinity); // Ordinary road again
    const { positions } = mesh!;
    for (let i = 0; i < positions.length; i += 3) expect(positions[i + 1]).toBeLessThan(10 + 12);
  });

  it('stack higher levels above lower ones', () => {
    const { mesh } = build([
      road('low', [[-300, 0], [300, 0]], bridge(1)),
      road('high', [[0, -300], [0, 300]], bridge(2)),
    ]);
    const heights = tops(mesh!).flat().filter(([x, , z]) => Math.hypot(x, z) < 16).map(([, y]) => y);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(5);
  });

  it('rise over open water', () => {
    const line = [[-500, 0], [500, 0]];
    const river = [water(-400, -900, 400, 900)];
    const dry = highestNear(build([road('deck', line, bridge())]).mesh!, 0, 0);
    const wet = highestNear(build([road('deck', line, bridge())], { base: river }).mesh!, 0, 0);
    expect(wet).toBeGreaterThan(dry + 4);
  });

  it('meet at the same height on both sides of a tile border', () => {
    const features = [
      road('deck', [[HALF - 300, -40], [HALF + 260, 90]], bridge(2)),
      road('ramp', [[HALF - 700, -150], [HALF - 300, -40]]),
      road('under', [[HALF - 30, -400], [HALF + 20, 400]]),
    ];
    const edge = (east: number): string[] => {
      const { mesh } = build(features, { ground: HILLS, east });
      const border = east === 0 ? HALF : -HALF;
      // Edges of the deck can lean over the border, so compare its middle height.
      return [...new Set(tops(mesh!).flat()
        .filter(([x]) => Math.abs(x - border) < 3)
        .map(([, y, z]) => `${Math.round(z / 2)}:${y.toFixed(1)}`))].sort();
    };
    expect(edge(0).length).toBeGreaterThan(0);
    expect(edge(1)).toEqual(edge(0));
  });

  it('are missing from the painted ground only where they are bridges', () => {
    const features = [
      road('part', [[-400, 0], [-100, 0], [100, 0], [400, 0]], bridge(1, [0.375, 0.625])),
      road('plain', [[0, -300], [0, 300]]),
    ];
    const [part, plain] = withoutBridges(features, [], HOME);
    const projection = createProjection(ORIGIN, HOME);
    const lines = (part.coordinates as unknown as number[][][])
      .map(line => line.map(([lng]) => Math.round(projection.x(lng))));
    expect(lines).toEqual([[-400, -100], [100, 400]]);
    expect(plain).toBe(features[1]);
  });
});
