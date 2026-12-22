/**
 * What each ground feature looks like, and which feature covers which.
 */

import type { ParsedFeature } from './types.js';

export interface Surface {
  color: number;
  /** Paint order. Higher ranks are drawn later, on top of lower ones. */
  rank: number;
  /** Shift the shade a little per feature, so neighboring fields differ. */
  varied?: boolean;
  /** Below 1, some of the land cover underneath shows through. */
  opacity?: number;
}

export const BASE_LAND_COLOR = 0x9ba67c;
export const OCEAN_COLOR = 0x2f6786;
export const LAKE_COLOR = 0x3a7490;
const WASTEWATER_COLOR = 0x5d7a7c;
/** Colors of water that can run into other water, unlike a pool. */
export const OPEN_WATER_COLORS: readonly number[] = [OCEAN_COLOR, LAKE_COLOR, WASTEWATER_COLOR];

/**
 * Satellite land cover. It is coarse (10 m pixels merged into blobs), so it is
 * only a background for the mapped features painted over it.
 */
const LAND_COVER: Record<string, number> = {
  forest: 0x587544,
  grass: 0x8fa764,
  shrub: 0x7d925a,
  crop: 0xb2ab6e,
  barren: 0xb9ab8e,
  wetland: 0x74906a,
  mangrove: 0x4c6f4e,
  moss: 0x8d9a6a,
  snow: 0xf2f5f7,
  urban: 0xaba79c,
};

/** Paint order, from the broadest areas to the smallest. */
const RANK = { cover: 0, district: 1, field: 2, park: 3, nature: 4, detail: 5, sport: 6, paved: 7 } as const;

const GREEN = 0x88a565;
const FOREST = 0x527340;
const SAND = 0xe0d0a4;

/** Mapped features by class, for the `land` and `land_use` layers. */
const SURFACES: Record<string, Surface> = {
  // Districts
  residential: { color: 0xaca99b, rank: RANK.district, opacity: 0.75 },
  commercial: { color: 0xb3aea4, rank: RANK.district, opacity: 0.75 },
  retail: { color: 0xb3aea4, rank: RANK.district, opacity: 0.75 },
  industrial: { color: 0xa5a3a0, rank: RANK.district, opacity: 0.75 },
  railway: { color: 0x9c958a, rank: RANK.district },
  brownfield: { color: 0xaf9f83, rank: RANK.district },
  construction: { color: 0xb8a180, rank: RANK.district },
  quarry: { color: 0xb5a68c, rank: RANK.district },
  landfill: { color: 0xa69a80, rank: RANK.district },

  // Farming
  farmland: { color: 0xb5ad6d, rank: RANK.field, varied: true },
  farmyard: { color: 0xada184, rank: RANK.detail },
  orchard: { color: 0x8a9c60, rank: RANK.detail, varied: true },
  vineyard: { color: 0x959b60, rank: RANK.detail, varied: true },
  meadow: { color: 0x9bac6c, rank: RANK.field, varied: true },
  allotments: { color: 0x93a565, rank: RANK.detail },
  plant_nursery: { color: 0x8a9c60, rank: RANK.detail },
  greenhouse_horticulture: { color: 0xc3cabd, rank: RANK.detail },

  // Parks and open green
  park: { color: 0x82a160, rank: RANK.park },
  dog_park: { color: 0x9ba767, rank: RANK.detail },
  cemetery: { color: 0x8ba56a, rank: RANK.park },
  grave_yard: { color: 0x8ba56a, rank: RANK.park },
  golf_course: { color: 0x84a45e, rank: RANK.park },
  recreation_ground: { color: GREEN, rank: RANK.park },
  village_green: { color: GREEN, rank: RANK.detail },
  grass: { color: GREEN, rank: RANK.detail },
  greenfield: { color: 0x9aa96c, rank: RANK.district },
  garden: { color: 0x7f9e5c, rank: RANK.detail },
  flowerbed: { color: 0x93a35c, rank: RANK.detail },
  grassland: { color: 0x9aaf68, rank: RANK.nature },

  // Woods and wild land
  forest: { color: FOREST, rank: RANK.nature },
  wood: { color: FOREST, rank: RANK.nature },
  tree_row: { color: FOREST, rank: RANK.detail },
  scrub: { color: 0x7f9358, rank: RANK.nature },
  shrubbery: { color: 0x7f9358, rank: RANK.detail },
  heath: { color: 0x9b9a68, rank: RANK.nature },
  wetland: { color: 0x7b946a, rank: RANK.nature },
  sand: { color: SAND, rank: RANK.nature },
  beach: { color: SAND, rank: RANK.nature },
  dune: { color: SAND, rank: RANK.nature },
  bare_rock: { color: 0xaaa497, rank: RANK.nature },
  scree: { color: 0xb0a999, rank: RANK.nature },
  shingle: { color: 0xc2b9a5, rank: RANK.nature },
  glacier: { color: 0xf2f5f7, rank: RANK.nature },

  // Sports
  pitch: { color: 0x76a566, rank: RANK.sport },
  track: { color: 0xbc7f62, rank: RANK.detail },
  playground: { color: 0xc6ad83, rank: RANK.sport },
  fairway: { color: 0x90b164, rank: RANK.detail },
  tee: { color: 0x9aba6c, rank: RANK.sport },
  green: { color: 0xa0c072, rank: RANK.sport },
  bunker: { color: SAND, rank: RANK.sport },
  rough: { color: 0x7d9f55, rank: RANK.detail },
  driving_range: { color: GREEN, rank: RANK.detail },

  // Paved
  plaza: { color: 0xc8c0b1, rank: RANK.paved },
  pedestrian: { color: 0xc4bdb0, rank: RANK.paved },
};

/** Paved and built features from the `infrastructure` layer, in paint order. */
const INFRASTRUCTURE: Record<string, Surface> = {
  breakwater: { color: 0xa39f96, rank: 0 },
  quay: { color: 0xb3aea2, rank: 0 },
  weir: { color: 0xcdd0d2, rank: 0 }, // White water
  pier: { color: 0xbcae95, rank: 1 },
  bridge: { color: 0xb3aea4, rank: 1 },
  parking: { color: 0x84868a, rank: 2 },
  platform: { color: 0xc2bcb1, rank: 3 },
  apron: { color: 0xa3a4a5, rank: 2 },
  helipad: { color: 0x84868a, rank: 3 },
};

const text = (value: unknown): string => (typeof value === 'string' ? value.toLowerCase() : '');

/**
 * Look up how to paint a `land_cover`, `land_use`, `land` or `infrastructure`
 * polygon. Returns null for areas that say nothing about the ground, such as
 * nature reserves, islands and school grounds, so what lies below shows through.
 */
export function getSurface(layer: string, properties: Record<string, unknown>): Surface | null {
  const type = text(properties.class);
  const subtype = text(properties.subtype);
  if (layer === 'land_cover') {
    const color = LAND_COVER[subtype];
    return color === undefined ? null : { color, rank: RANK.cover };
  }
  const table = layer === 'infrastructure' ? INFRASTRUCTURE : SURFACES;
  if (Object.hasOwn(table, type)) return table[type];
  return Object.hasOwn(table, subtype) ? table[subtype] : null;
}

/**
 * The features to paint on a tile. Everything mapped about bridges is decoded for
 * the 3D ones, but only their outlines are for painting, and only without 3D.
 */
export function selectPainted<T extends { layer?: string; properties: Record<string, unknown> }>(
  features: readonly T[],
  omitBridges: boolean
): T[] {
  return features.filter(({ layer, properties }) => layer !== 'infrastructure'
    || text(properties.subtype) !== 'bridge'
    || (!omitBridges && isPaintedInfrastructure(properties)));
}

/** Infrastructure polygons worth decoding for the ground. */
export function isPaintedInfrastructure(properties: Record<string, unknown>): boolean {
  return Object.hasOwn(INFRASTRUCTURE, text(properties.class));
}

export function getWaterColor(properties: Record<string, unknown>): number {
  switch (text(properties.class) || text(properties.subtype)) {
    case 'swimming_pool': return 0x7dbccb;
    case 'fountain': return 0x7fb6c4;
    case 'wastewater': return WASTEWATER_COLOR;
    case 'lake': case 'pond': case 'reservoir': case 'basin': case 'water':
      return LAKE_COLOR;
    // Rivers run into the sea and into docks, so they share its color.
    default: return OCEAN_COLOR;
  }
}

/** Water with a shore, unlike a pool or a treatment plant. */
export function isOpenWater(feature: ParsedFeature): boolean {
  if (feature.layer !== 'water') return false;
  const color = getWaterColor(feature.properties);
  return color === OCEAN_COLOR || color === LAKE_COLOR;
}

/** Piers and the like, which cover the water below them. */
export function isBuiltOnWater(feature: ParsedFeature): boolean {
  return feature.layer === 'infrastructure' && getSurface('infrastructure', feature.properties) !== null;
}

/** Streams in pipes are mapped, but nobody can see them. */
export function isBuriedWater(properties: Record<string, unknown>): boolean {
  return typeof properties.level === 'number' && properties.level < 0;
}

/** Channel width in meters, for water mapped only as a line. */
export function getWaterLineWidth(properties: Record<string, unknown>): number | null {
  switch (text(properties.class) || text(properties.subtype)) {
    case 'river': return 12;
    case 'canal': return 9;
    case 'tidal_channel': return 6;
    case 'stream': return 2.5;
    case 'drain': return 2;
    case 'ditch': return 1.5;
    default: return null; // Dams, coastlines and the like
  }
}

/**
 * Land cover carries its own recommended order, lowest number on top. Everything
 * else goes by rank. Array sorting is stable, so ties keep the tile's order.
 */
export function landCoverSortKey(properties: Record<string, unknown>): number {
  const match = /"sort_key"\s*:\s*(\d+)/.exec(text(properties.cartography));
  return match ? Number(match[1]) : 0;
}

/** Nudge a color by up to 7%, always the same way for the same feature. */
export function varyColor(color: number, id: unknown): number {
  const key = String(id ?? '');
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  const shade = 1 + (((hash >>> 8) & 255) / 255 - 0.5) * 0.14;
  const warmth = 1 + (((hash >>> 16) & 255) / 255 - 0.5) * 0.08;
  const channel = (shift: number, scale: number): number =>
    Math.max(0, Math.min(255, Math.round(((color >> shift) & 255) * scale)));
  return (channel(16, shade * warmth) << 16) | (channel(8, shade) << 8) | channel(0, shade / warmth);
}

export type PolygonFeature = ParsedFeature & { type: 'Polygon' | 'MultiPolygon' };

export function isPolygon(feature: ParsedFeature): feature is PolygonFeature {
  return feature.type === 'Polygon' || feature.type === 'MultiPolygon';
}

export function isLine(feature: ParsedFeature): boolean {
  return feature.type === 'LineString' || feature.type === 'MultiLineString';
}

function isClockwise(ring: readonly number[][]): boolean {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[i][0] - ring[j][0]) * (ring[i][1] + ring[j][1]);
  }
  return area > 0;
}

/**
 * Go through the outlines of a polygon. Read backwards if reversed, holes run the
 * other way round than what they are in, so they stay open where polygons overlap.
 */
export function eachRing(
  { type, coordinates }: PolygonFeature,
  visit: (ring: number[][], isReversed: boolean) => void
): void {
  const parts = type === 'Polygon' ? [coordinates as number[][][]] : coordinates as number[][][][];
  for (const rings of parts) {
    rings?.forEach((ring, i) => {
      if (ring?.length) visit(ring, isClockwise(ring) !== (i === 0));
    });
  }
}
