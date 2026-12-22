import { FAR_BUILDINGS } from './constants.js';
import type { BuildingFeatureInput } from './workers/types.js';

const METERS_PER_DEGREE = 111_320;

function ringArea(ring: number[][]): number {
  let doubled = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    doubled += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(doubled) / 2;
}

/** Footprint area in square meters, holes ignored. */
export function footprintArea(feature: Pick<BuildingFeatureInput, 'type' | 'coordinates'>): number {
  const polygons = feature.type === 'Polygon'
    ? [feature.coordinates as number[][][]]
    : feature.coordinates as number[][][][];
  let total = 0;
  for (const polygon of polygons) {
    const ring = polygon[0];
    if (!ring || ring.length < 3) continue;
    const metersPerDegLng = METERS_PER_DEGREE * Math.cos((ring[0][1] * Math.PI) / 180);
    total += ringArea(ring) * metersPerDegLng * METERS_PER_DEGREE;
  }
  return total;
}

/** Whether a building is tall or large enough to be seen from a few kilometers away. */
export function isSkylineBuilding(feature: BuildingFeatureInput): boolean {
  const { height, num_floors: floors } = feature.properties;
  const tall = typeof height === 'number' ? height : typeof floors === 'number' ? floors * 3 : 0;
  return tall >= FAR_BUILDINGS.MIN_HEIGHT || footprintArea(feature) >= FAR_BUILDINGS.MIN_AREA;
}
