/**
 * The ground exactly as it is drawn: a coarse grid of triangles, not the smooth
 * elevation data behind it. Cells are 100 to 300 meters wide, so on a hillside
 * the two differ by many meters. Roads that follow the elevation data dip into
 * the drawn ground; roads that follow this surface can't.
 *
 * All coordinates are meters from the middle of the tile being built.
 */

/** Corner heights of one drawn ground tile, row by row from the north-west. */
export interface TerrainGrid {
  minX: number;
  minZ: number;
  cellX: number;
  cellZ: number;
  segments: number;
  heights: Float32Array;
}

/** Ground tiles reach this far over their neighbors, to hide the seam. */
export const TILE_OVERLAP = 2;

/**
 * Height of the grid at a point. Every cell is split from its north-east to its
 * south-west corner, like THREE.PlaneGeometry does.
 */
export function gridHeight(grid: TerrainGrid, x: number, z: number): number {
  const { segments, heights } = grid;
  const u = Math.max(0, Math.min(segments, (x - grid.minX) / grid.cellX));
  const v = Math.max(0, Math.min(segments, (z - grid.minZ) / grid.cellZ));
  const column = Math.min(segments - 1, Math.floor(u));
  const row = Math.min(segments - 1, Math.floor(v));
  const fu = u - column;
  const fv = v - row;
  const index = row * (segments + 1) + column;
  const northEast = heights[index + 1];
  const southWest = heights[index + segments + 1];
  if (fu + fv <= 1) {
    const northWest = heights[index];
    return northWest + fu * (northEast - northWest) + fv * (southWest - northWest);
  }
  const southEast = heights[index + segments + 2];
  return southEast + (1 - fu) * (southWest - southEast) + (1 - fv) * (northEast - southEast);
}

/** The middle tile and its neighbors as one surface. */
export class TerrainSurface {
  private readonly rects: Array<{ grid: TerrainGrid; x0: number; x1: number; z0: number; z1: number }>;

  constructor(readonly center: TerrainGrid, neighbors: readonly TerrainGrid[] = []) {
    this.rects = [center, ...neighbors].map(grid => ({
      grid,
      x0: grid.minX,
      x1: grid.minX + grid.cellX * grid.segments,
      z0: grid.minZ,
      z1: grid.minZ + grid.cellZ * grid.segments,
    }));
  }

  /**
   * Top of the drawn ground. Where tiles overlap this is the higher of the two,
   * so both tiles place a road crossing the seam at the same height.
   */
  heightAt(x: number, z: number): number {
    const inner = 2 * TILE_OVERLAP + 0.01;
    const middle = this.rects[0];
    if (x > middle.x0 + inner && x < middle.x1 - inner && z > middle.z0 + inner && z < middle.z1 - inner) {
      return gridHeight(middle.grid, x, z);
    }
    let highest = -Infinity;
    for (const rect of this.rects) {
      if (x < rect.x0 - 0.01 || x > rect.x1 + 0.01 || z < rect.z0 - 0.01 || z > rect.z1 + 0.01) continue;
      highest = Math.max(highest, gridHeight(rect.grid, x, z));
    }
    return highest === -Infinity ? gridHeight(middle.grid, x, z) : highest;
  }
}

/** Where a line crosses the triangle edges of a grid, as fractions from 0 to 1. */
export function gridCrossings(
  grid: TerrainGrid,
  ax: number, az: number, bx: number, bz: number
): number[] {
  const u0 = (ax - grid.minX) / grid.cellX;
  const v0 = (az - grid.minZ) / grid.cellZ;
  const u1 = (bx - grid.minX) / grid.cellX;
  const v1 = (bz - grid.minZ) / grid.cellZ;
  const cuts: number[] = [];
  for (const [from, to] of [[u0, u1], [v0, v1], [u0 + v0, u1 + v1]]) {
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    for (let line = Math.ceil(low); line <= high; line++) {
      const t = (line - from) / (to - from);
      if (t > 1e-6 && t < 1 - 1e-6) cuts.push(t);
    }
  }
  return cuts.sort((a, b) => a - b);
}

/** Polygon corners. The first two numbers are x and z; the rest are carried along. */
type Corner = readonly number[];

function clip(polygon: Corner[], side: (corner: Corner) => number): Corner[] {
  const result: Corner[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const from = polygon[i];
    const to = polygon[(i + 1) % polygon.length];
    const a = side(from);
    const b = side(to);
    if (a >= 0) result.push(from);
    if ((a > 0 && b < 0) || (a < 0 && b > 0)) {
      const t = a / (a - b);
      result.push(from.map((value, i) => value + (to[i] - value) * t));
    }
  }
  return result;
}

/** Cut a convex polygon along the triangle edges of a grid. */
export function splitOnGrid(grid: TerrainGrid, polygon: Corner[]): Corner[][] {
  const u = (corner: Corner): number => (corner[0] - grid.minX) / grid.cellX;
  const v = (corner: Corner): number => (corner[1] - grid.minZ) / grid.cellZ;
  const us = polygon.map(u);
  const vs = polygon.map(v);
  const range = (values: number[]): [number, number] =>
    [Math.floor(Math.min(...values) + 1e-9), Math.ceil(Math.max(...values) - 1e-9)];
  const [fromColumn, toColumn] = range(us);
  const [fromRow, toRow] = range(vs);

  const pieces: Corner[][] = [];
  const keep = (piece: Corner[]): void => { if (piece.length >= 3) pieces.push(piece); };
  for (let column = fromColumn; column < Math.max(toColumn, fromColumn + 1); column++) {
    let strip = polygon;
    if (toColumn - fromColumn > 1) {
      strip = clip(clip(polygon, c => u(c) - column), c => column + 1 - u(c));
      if (strip.length < 3) continue;
    }
    for (let row = fromRow; row < Math.max(toRow, fromRow + 1); row++) {
      let cell = strip;
      if (toRow - fromRow > 1) {
        cell = clip(clip(strip, c => v(c) - row), c => row + 1 - v(c));
        if (cell.length < 3) continue;
      }
      const diagonal = column + row + 1;
      const sums = cell.map(c => u(c) + v(c));
      if (Math.max(...sums) <= diagonal + 1e-9 || Math.min(...sums) >= diagonal - 1e-9) {
        keep(cell);
      } else {
        keep(clip(cell, c => diagonal - u(c) - v(c)));
        keep(clip(cell, c => u(c) + v(c) - diagonal));
      }
    }
  }
  return pieces;
}
