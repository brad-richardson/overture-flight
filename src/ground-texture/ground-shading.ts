/**
 * How the painted ground is lit and detailed, shared by the WebGL and WebGPU
 * terrain shaders so both draw the same picture.
 *
 * The texture on a tile is coarse, so up close it needs help. The shaders draw
 * crisp roads and shores from the road field, and add a little procedural texture that
 * follows the painted color: treetops on dark green, ripples on blue.
 */

import * as THREE from 'three';
import { HORIZON_COLOR, ZENITH_COLOR } from '../sky.js';
import { createDetailPixels, DETAIL_SIZE } from './ground-detail.js';
import { ROAD_FIELD_OUTSIDE, ROAD_FIELD_SPAN } from '../workers/road-field.js';
import { ROAD_RAMP } from '../workers/road-style.js';
import { LAKE_COLOR, OCEAN_COLOR } from '../workers/ground-surfaces.js';

export const GROUND_SHADING = {
  /** Size of one repeat of the detail texture on the ground, in meters. */
  COARSE_PERIOD: 830,
  FINE_PERIOD: 110,
  GRAIN_PERIOD: 23,
  /** Blue minus red, in linear light, from dry land to open water. */
  WATER_FROM: 0.07,
  WATER_TO: 0.17,
  /** Green minus red, from bare ground to plants. */
  PLANTS_FROM: 0.02,
  PLANTS_TO: 0.09,
  /** Green above which plants are grass rather than trees. */
  TREES_FULL: 0.19,
  TREES_NONE: 0.28,
  /** Strength of the light and dark patches on each kind of ground. */
  PAVED_DETAIL: 0.1,
  GRASS_DETAIL: 0.24,
  TREE_SHADE: 0.5,
  TREE_LIGHT: 1,
  WATER_DETAIL: 0.12,
  /** How far the texture lookup wanders, in texture pixels, to hide its grid. */
  EDGE_WANDER: 0.7,
  WATER_ROUGHNESS: 0.32,
  RIPPLE: 0.16,
  /** Share of the sky mirrored at a grazing angle. */
  REFLECTION: 0.6,
  /** Pale verge or pavement beside a road: width in meters, and strength. */
  VERGE_WIDTH: 2.2,
  VERGE_STRENGTH: 0.35,
  /** The road field has roads up to this tone, and paths from the other one on. */
  ROAD_TONE_MAX: 0.5,
  PATH_TONE_MIN: 0.75,
  /** Below water, the field has a tone near 1 for lakes and 0 for the rest. */
  LAKE_FROM: 0.85,
  LAKE_TO: 1,
  /**
   * Once a road is thinner than a screen pixel its edge can't be found, so its
   * coverage is estimated from the average of the field instead. This turns
   * that average into coverage, and suits roads from 1 to 7 field pixels wide.
   */
  FAR_COVERAGE: 0.17,
  /** Field pixels per screen pixel over which the estimate takes over. */
  FAR_FROM: 0.7,
  FAR_TO: 2,
} as const;

export { LAKE_COLOR, OCEAN_COLOR, HORIZON_COLOR, ZENITH_COLOR, ROAD_FIELD_OUTSIDE, ROAD_FIELD_SPAN, ROAD_RAMP };

let detailTexture: THREE.DataTexture | null = null;

let detailPixels: Uint8Array<ArrayBuffer> | null = null;

/** Hand over pixels that a worker made ahead of time. */
export function setDetailPixels(pixels: Uint8Array<ArrayBuffer>): void {
  detailPixels = pixels;
}

/** The one detail texture every ground tile shares. It lives as long as the page. */
export function getDetailTexture(): THREE.DataTexture {
  if (!detailTexture) {
    detailTexture = new THREE.DataTexture(detailPixels ?? createDetailPixels(), DETAIL_SIZE, DETAIL_SIZE);
    detailPixels = null;
    detailTexture.wrapS = THREE.RepeatWrapping;
    detailTexture.wrapT = THREE.RepeatWrapping;
    detailTexture.minFilter = THREE.LinearMipmapLinearFilter;
    detailTexture.magFilter = THREE.LinearFilter;
    detailTexture.generateMipmaps = true;
    detailTexture.anisotropy = 4;
    detailTexture.needsUpdate = true;
  }
  return detailTexture;
}

/** Roads of one tile, ready for the terrain shader. */
export interface RoadFieldTexture {
  texture: THREE.DataTexture;
  metersPerPixel: number;
}
