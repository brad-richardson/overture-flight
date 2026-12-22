import { DataUtils } from 'three';
import { TILE_OVERLAP, type TerrainGrid } from '../workers/terrain-surface.js';
import { getHalfFloatElevationData } from './terrain-derived-data.js';
import type { TileBounds } from './types.js';

export interface TerrainGridInput {
  /** Bounds of the ground tile. */
  bounds: TileBounds;
  segments: number;
  /** Square elevation tile, and its own bounds. Usually larger than the ground tile. */
  elevation: Float32Array;
  elevationSize: number;
  elevationBounds: TileBounds;
  exaggeration: number;
  /** The WebGPU renderer rounds elevations to 16 bits. */
  usesHalfFloats: boolean;
  /** Scene position of a place. */
  project: (lng: number, lat: number) => { x: number; z: number };
  /** Scene position that the grid is measured from. */
  center: { x: number; z: number };
}

/**
 * Corner heights of a ground tile, computed the way the terrain shader does it.
 * Keep in step with TerrainQuad and sampleElevation in the terrain shaders.
 */
export function buildTerrainGrid(input: TerrainGridInput): TerrainGrid {
  const { bounds, segments, elevationSize: size, elevationBounds, exaggeration, project, center } = input;
  const northWest = project(bounds.west, bounds.north);
  const southEast = project(bounds.east, bounds.south);
  const elevationStart = project(elevationBounds.west, elevationBounds.north);
  const elevationEnd = project(elevationBounds.east, elevationBounds.south);

  const minX = northWest.x - TILE_OVERLAP;
  const minZ = northWest.z - TILE_OVERLAP;
  const cellX = (southEast.x + TILE_OVERLAP - minX) / segments;
  const cellZ = (southEast.z + TILE_OVERLAP - minZ) / segments;

  const halves = input.usesHalfFloats ? getHalfFloatElevationData(input.elevation) : null;
  const texel = (column: number, row: number): number => {
    const index = Math.min(size - 1, row) * size + Math.min(size - 1, column);
    const value = halves ? DataUtils.fromHalfFloat(halves[index]) : input.elevation[index];
    return Number.isNaN(value) ? 0 : value;
  };
  // Texture values sit at pixel centers, half a pixel in from the edge.
  const pixel = (position: number, start: number, end: number): number =>
    Math.max(0, Math.min(size - 1, ((position - start) / (end - start)) * size - 0.5));

  const heights = new Float32Array((segments + 1) ** 2);
  for (let row = 0; row <= segments; row++) {
    const v = pixel(minZ + row * cellZ, elevationStart.z, elevationEnd.z);
    const top = Math.floor(v);
    for (let column = 0; column <= segments; column++) {
      const u = pixel(minX + column * cellX, elevationStart.x, elevationEnd.x);
      const left = Math.floor(u);
      const north = texel(left, top) + (texel(left + 1, top) - texel(left, top)) * (u - left);
      const south = texel(left, top + 1) + (texel(left + 1, top + 1) - texel(left, top + 1)) * (u - left);
      heights[row * (segments + 1) + column] = (north + (south - north) * (v - top)) * exaggeration;
    }
  }
  return { minX: minX - center.x, minZ: minZ - center.z, cellX, cellZ, segments, heights };
}
