/**
 * How the painted ground is lit and detailed, shared by the WebGL and WebGPU
 * terrain shaders so both draw the same picture.
 *
 * The texture on a tile is coarse, so up close it needs help. The shaders draw
 * crisp roads from the road field, and add a little procedural texture that
 * follows the painted color: treetops on dark green, ripples on blue.
 */

import * as THREE from 'three';
import { HORIZON_COLOR, ZENITH_COLOR } from '../sky.js';
import { ROAD_FIELD_OUTSIDE, ROAD_FIELD_SPAN } from '../workers/road-field.js';
import { ROAD_RAMP } from '../workers/road-style.js';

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
  /** Tones that count as asphalt and get a verge. Paths don't. */
  VERGE_TONE_FULL: 0.45,
  VERGE_TONE_NONE: 0.65,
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

export { HORIZON_COLOR, ZENITH_COLOR, ROAD_FIELD_OUTSIDE, ROAD_FIELD_SPAN, ROAD_RAMP };

const DETAIL_SIZE = 256;

/** Repeating smooth noise with `cells` bumps across, from 0 to 1. */
function smoothNoise(cells: number, random: () => number): (x: number, y: number) => number {
  const values = Float32Array.from({ length: cells * cells }, random);
  const at = (x: number, y: number): number => values[(y % cells) * cells + (x % cells)];
  const ease = (t: number): number => t * t * (3 - 2 * t);
  return (u, v) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = ease(x - x0);
    const ty = ease(y - y0);
    const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
    const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
    return top + (bottom - top) * ty;
  };
}

/** Repeating round bumps like treetops, lit from one side: 0 is shade, 1 is sunlit. */
function treetops(cells: number, random: () => number): (x: number, y: number) => number {
  const points = Float32Array.from({ length: cells * cells * 3 }, random);
  return (u, v) => {
    const x = u * cells;
    const y = v * cells;
    let best = 0;
    let light = 0;
    for (let cy = Math.floor(y) - 1; cy <= Math.floor(y) + 1; cy++) {
      for (let cx = Math.floor(x) - 1; cx <= Math.floor(x) + 1; cx++) {
        const index = (((cy + cells) % cells) * cells + ((cx + cells) % cells)) * 3;
        const dx = x - (cx + points[index]);
        const dy = y - (cy + points[index + 1]);
        const radius = 0.65 + 0.45 * points[index + 2];
        const bump = 1 - (dx * dx + dy * dy) / (radius * radius);
        if (bump <= best) continue;
        best = bump;
        light = Math.min(1, Math.sqrt(bump) * 0.65 + 0.2 + (0.45 * (dx * 0.77 + dy * 0.64)) / radius);
      }
    }
    return Math.max(0, light * Math.min(1, best * 6));
  };
}

/** Channels: soft patches, treetops, ripple slope east, ripple slope south. */
export function createDetailPixels(size: number = DETAIL_SIZE): Uint8Array<ArrayBuffer> {
  let seed = 20261;
  const random = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const patches = [4, 9, 21, 47].map(cells => smoothNoise(cells, random));
  const weights = [0.4, 0.3, 0.18, 0.12];
  const tops = treetops(15, random);
  const smallTops = treetops(31, random);
  const ripples = [smoothNoise(13, random), smoothNoise(29, random)];
  const height = (u: number, v: number): number => ripples[0](u, v) * 0.65 + ripples[1](u, v) * 0.35;

  const pixels = new Uint8Array(size * size * 4);
  const step = 1 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const patch = patches.reduce((sum, noise, i) => sum + noise(u, v) * weights[i], 0);
      const here = height(u, v);
      const slope = (other: number): number => 128 + (other - here) * 900;
      const index = (y * size + x) * 4;
      // Stretch the patches, since averaged noise bunches up around the middle.
      pixels[index] = Math.max(0, Math.min(255, 128 + (patch - 0.5) * 480));
      pixels[index + 1] = (tops(u, v) * 0.6 + smallTops(u, v) * 0.4) * 255;
      pixels[index + 2] = Math.max(0, Math.min(255, slope(height((u + step) % 1, v))));
      pixels[index + 3] = Math.max(0, Math.min(255, slope(height(u, (v + step) % 1))));
    }
  }
  return pixels;
}

let detailTexture: THREE.DataTexture | null = null;

/** The one detail texture every ground tile shares. It lives as long as the page. */
export function getDetailTexture(): THREE.DataTexture {
  if (!detailTexture) {
    detailTexture = new THREE.DataTexture(createDetailPixels(), DETAIL_SIZE, DETAIL_SIZE);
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
