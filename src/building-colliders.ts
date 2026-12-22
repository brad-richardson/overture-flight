import type { BuildingColliderBounds } from './workers/types.js';

const CELL_SIZE = 250;

/**
 * The collision outlines of one tile, with a grid to find the ones nearby.
 *
 * Everything sits in a few long arrays, because the worker can hand those over
 * without copying. A dense city tile has thousands of outlines, and receiving
 * them as objects held up the main thread.
 */
export interface PackedColliders {
  /** Six numbers per building: minX, minY, minZ, maxX, maxY, maxZ. */
  bounds: Float64Array;
  /** The x/z pairs of every ring, one ring after another. */
  points: Float64Array;
  /** Where each ring starts in `points`, and where the last one ends. */
  ringStarts: Uint32Array;
  /** Where the rings of each building start in `ringStarts`. The first is the outer one. */
  buildingRings: Uint32Array;
  grid: { minX: number; minZ: number; columns: number; rows: number };
  /** Where the buildings of each grid cell start in `cellBuildings`, row by row. */
  cellStarts: Uint32Array;
  cellBuildings: Uint32Array;
}

type Extent = Pick<BuildingColliderBounds, 'minX' | 'minZ' | 'maxX' | 'maxZ'>;

/** The grid cells an area touches, the same for every tile. */
export function cellRange({ minX, minZ, maxX, maxZ }: Extent): Extent {
  return {
    minX: Math.floor(minX / CELL_SIZE),
    minZ: Math.floor(minZ / CELL_SIZE),
    maxX: Math.floor(maxX / CELL_SIZE),
    maxZ: Math.floor(maxZ / CELL_SIZE),
  };
}

export function packColliders(colliders: readonly BuildingColliderBounds[]): PackedColliders | null {
  if (colliders.length === 0) return null;

  const rings = colliders.flatMap(({ outerRing, holes }) => [outerRing, ...holes]);
  const bounds = new Float64Array(colliders.length * 6);
  const points = new Float64Array(rings.reduce((total, ring) => total + ring.length, 0));
  const ringStarts = new Uint32Array(rings.length + 1);
  const buildingRings = new Uint32Array(colliders.length + 1);

  rings.forEach((ring, i) => {
    points.set(ring, ringStarts[i]);
    ringStarts[i + 1] = ringStarts[i] + ring.length;
  });
  const tile = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  colliders.forEach((c, i) => {
    bounds.set([c.minX, c.minY, c.minZ, c.maxX, c.maxY, c.maxZ], i * 6);
    buildingRings[i + 1] = buildingRings[i] + 1 + c.holes.length;
    tile.minX = Math.min(tile.minX, c.minX);
    tile.minZ = Math.min(tile.minZ, c.minZ);
    tile.maxX = Math.max(tile.maxX, c.maxX);
    tile.maxZ = Math.max(tile.maxZ, c.maxZ);
  });

  const { minX, minZ, maxX, maxZ } = cellRange(tile);
  const grid = { minX, minZ, columns: maxX - minX + 1, rows: maxZ - minZ + 1 };
  const cells: number[][] = Array.from({ length: grid.columns * grid.rows }, () => []);
  colliders.forEach((collider, i) => {
    const range = cellRange(collider);
    for (let z = range.minZ; z <= range.maxZ; z++) {
      for (let x = range.minX; x <= range.maxX; x++) {
        cells[(z - minZ) * grid.columns + x - minX].push(i);
      }
    }
  });
  const cellStarts = new Uint32Array(cells.length + 1);
  cells.forEach((cell, i) => { cellStarts[i + 1] = cellStarts[i] + cell.length; });

  return {
    bounds, points, ringStarts, buildingRings, grid, cellStarts, cellBuildings: Uint32Array.from(cells.flat()),
  };
}

export function getColliderTransferables(packed: PackedColliders): ArrayBuffer[] {
  const { bounds, points, ringStarts, buildingRings, cellStarts, cellBuildings } = packed;
  return [bounds, points, ringStarts, buildingRings, cellStarts, cellBuildings]
    .map(array => array.buffer as ArrayBuffer);
}
