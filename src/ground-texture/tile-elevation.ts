import { ELEVATION } from '../constants.js';
import { getElevationDataForTile } from '../elevation.js';
import { getRendererType } from '../scene.js';
import type { TerrainQuad } from './terrain-quad.js';
import type { TileBounds } from './types.js';

let seaLevel: Float32Array | null = null;

/**
 * Give a ground tile its terrain shader and elevation. Without elevation data
 * the tile lies flat, but it still needs the shader to draw its roads.
 */
export async function applyTileElevation(
  quad: TerrainQuad,
  tileX: number,
  tileY: number,
  tileZ: number,
  tileBounds: TileBounds
): Promise<void> {
  // Integer tile math picks the elevation tile. Ground is Z14 and elevation Z12.
  const shift = tileZ - ELEVATION.ZOOM;
  const data = ELEVATION.TERRAIN_ENABLED
    ? await getElevationDataForTile(tileX >> shift, tileY >> shift)
    : null;
  const heights = data?.heights ?? (seaLevel ??= new Float32Array(ELEVATION.TILE_SIZE ** 2));
  const bounds = data?.bounds ?? tileBounds;

  if (getRendererType() === 'webgpu') {
    await quad.applyGPUDisplacementWebGPU(
      heights, ELEVATION.TILE_SIZE, bounds, ELEVATION.VERTICAL_EXAGGERATION);
  } else {
    quad.applyGPUDisplacement(
      heights, ELEVATION.TILE_SIZE, bounds, ELEVATION.VERTICAL_EXAGGERATION);
  }
}
