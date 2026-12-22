import { generateSeed, getBuildingCategory, seededRandom, type BuildingColorInput } from './building-colors.js';
import { FACADES, type FacadeName } from './facade-layout.js';
import { parseRoofShape, type RoofShape } from './roof-shapes.js';

/**
 * Decides how a building looks: facade, colors, roof and, where the data has
 * none, height. Overture's own values always win. The rest is a plausible guess
 * from the building's use, size and part of the world, and is always the same
 * for the same building.
 *
 * NOTE: used by workers, so this must not import Three.js.
 */

/** Overture properties read here. The tile parser drops anything it isn't told to keep. */
export const BUILDING_LOOK_PROPERTIES = [
  'facade_color',
  'facade_material',
  'roof_color',
  'roof_material',
  'roof_shape',
  'roof_height',
  'roof_direction',
  'roof_orientation',
] as const;

// ============================================================================
// Regions
// ============================================================================

export type Region =
  | 'northAmerica'
  | 'southernEurope'
  | 'northernEurope'
  | 'middleEast'
  | 'eastAsia'
  | 'other';

/** Rough building traditions by location. Only used to fill gaps in the data. */
export function regionAt(lng: number, lat: number): Region {
  if (lng > -170 && lng < -50 && lat > 24) return 'northAmerica';
  if (lng > -11 && lng < 30 && lat > 35 && lat < 71) {
    // The Alps and the Garonne roughly split tiled roofs from slate and zinc
    const north = lng < 5 ? 44.9 : lng < 14 ? 45.9 : 46.2;
    return lat < north ? 'southernEurope' : 'northernEurope';
  }
  if (lng > -18 && lng < 63 && lat > 12 && lat <= 37) return 'middleEast';
  if (lng > 100 && lng < 146 && lat > 20 && lat < 46) return 'eastAsia';
  return 'other';
}

// ============================================================================
// Colors
// ============================================================================

const WALLS = {
  brick: [0xb59080, 0xa88373, 0xbf9f8e, 0x9f8276, 0xc7ab9a],
  stone: [0xd9d0c0, 0xcfc4b1, 0xc4bbab, 0xe0d9cb, 0xb8b0a2],
  render: [0xe6e0d5, 0xddd5c7, 0xeae6de, 0xd2c9ba, 0xe3d8c4],
  ochre: [0xe5cb9b, 0xe0bf8c, 0xecd9b4, 0xd8b283, 0xf0e4cc, 0xdcc3a5, 0xe6cbb0],
  concrete: [0xbdbab4, 0xaca9a4, 0xc9c6c0, 0x9f9d99, 0xd3d0ca],
  sand: [0xe3d3b4, 0xd8c6a4, 0xeadfc8, 0xcdb994, 0xeee7d8],
  pale: [0xe9e7e2, 0xdedcd7, 0xd3d1cc, 0xefece6, 0xd9d3c8, 0xc9c5bd],
  glass: [0xb4c3cb, 0x9fb1bc, 0xc4d0d4, 0x97a8b3, 0xb9c6c2, 0xa9b3bb],
  metal: [0xb3b8bb, 0x9ba2a6, 0xc6c9ca, 0xa8a9a4, 0xbcb7aa],
  timber: [0x8e6f55, 0xa3866a, 0x7c5f49, 0xb59b7e],
  barn: [0x8a4a3c, 0x9a5b48, 0xa3866a, 0xb8b0a2],
} as const;

const ROOFS = {
  terracotta: [0xbf8b70, 0xb58268, 0xc7997e, 0xc29077, 0xac7e69, 0xcda58b],
  slate: [0x6b7079, 0x5e636b, 0x7a7e85, 0x73706e],
  shingle: [0x7d736a, 0x6c645e, 0x8b8178, 0x5f5a57, 0x857468],
  membrane: [0xc3c0ba, 0xaeaba5, 0x9a9894, 0xd4d1cb, 0x86847f, 0xb9b3a8],
  tile: [0x7f8790, 0x6d737b, 0x8f8a84, 0x8c7466, 0x747d80],
  metal: [0xaab0b3, 0x989fa3, 0xbfc3c4],
  sand: [0xdccdb0, 0xcfbf9f, 0xe4d9c2],
} as const;

const ROOF_MATERIALS: Readonly<Record<string, readonly number[]>> = {
  roof_tiles: ROOFS.terracotta,
  slate: ROOFS.slate,
  metal: ROOFS.metal,
  concrete: ROOFS.membrane,
  eternit: ROOFS.metal,
  gravel: ROOFS.membrane,
  tar_paper: [0x5d5c5a, 0x6a6866],
  copper: [0x7fa595, 0x8bb0a0],
  glass: WALLS.glass,
  thatch: [0xa08f6a, 0x8f7f5e],
  wood: WALLS.timber,
  grass: [0x7d9160, 0x879a69],
  solar_panels: [0x3f4d63],
  stone: WALLS.stone,
};

const FACADE_MATERIALS: Readonly<Record<string, { walls: readonly number[]; facade: FacadeName }>> = {
  brick: { walls: WALLS.brick, facade: 'masonry' },
  glass: { walls: WALLS.glass, facade: 'glass' },
  metal: { walls: WALLS.metal, facade: 'ribbon' },
  concrete: { walls: WALLS.concrete, facade: 'masonry' },
  cement_block: { walls: WALLS.concrete, facade: 'masonry' },
  stone: { walls: WALLS.stone, facade: 'masonry' },
  plaster: { walls: WALLS.render, facade: 'masonry' },
  clay: { walls: WALLS.sand, facade: 'masonry' },
  wood: { walls: WALLS.timber, facade: 'masonry' },
  timber_framing: { walls: WALLS.render, facade: 'masonry' },
};

/** Parse #rgb or #rrggbb. */
export function parseHexColor(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const hex = match[1].length === 3 ? match[1].replace(/./g, c => c + c) : match[1];
  return parseInt(hex, 16);
}

/**
 * Bring a mapped color into the range real buildings have in daylight. Mappers
 * often enter pure black for dark glass or bright red for brick.
 */
export function softenColor(hex: number): number {
  const channels = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
  const grey = channels[0] * 0.3 + channels[1] * 0.59 + channels[2] * 0.11;
  const [r, g, b] = channels.map(c => Math.round(54 + (c * 0.7 + grey * 0.3) * 0.76));
  return (r << 16) | (g << 8) | b;
}

function mappedColor(value: unknown): number | null {
  const hex = parseHexColor(value);
  return hex === null ? null : softenColor(hex);
}

// ============================================================================
// Style
// ============================================================================

export interface BuildingStyle {
  wallColor: number;
  roofColor: number;
  facade: FacadeName;
  /** Shop windows on the ground floor. */
  storefront: boolean;
  roofShape: RoofShape;
  /** Covered in roof tiles, even where the footprint is too complex to give it a slope. */
  tiledRoof: boolean;
  /** Roof height from the data in meters, or null to work it out. */
  roofHeight: number | null;
  /** Rise over run for a roof with no height in the data. */
  roofPitch: number;
  /** Ridge runs across the long side instead of along it. */
  ridgeAcross: boolean;
  /** Compass direction the roof faces, in degrees, for one-sided roofs. */
  roofDirection: number | null;
  /** Which way asymmetric roofs lean when the data doesn't say. */
  reversed: boolean;
}

export interface Footprint {
  lng: number;
  lat: number;
  /** Square meters. */
  area: number;
  /** Footprint area over its bounding box: 1 for a perfect rectangle. */
  fill: number;
  /** Length over width. */
  aspect: number;
  hasHoles: boolean;
}

const HOUSE_CLASSES = new Set([
  'house', 'detached', 'semi', 'semidetached_house', 'bungalow', 'dwelling_house', 'cabin',
  'garage', 'garages', 'shed', 'barn', 'farm', 'farm_auxiliary', 'stable', 'hut', 'boathouse',
  'allotment_house', 'chapel', 'church', 'terrace',
]);
const SHOP_CLASSES = new Set(['retail', 'commercial', 'supermarket', 'hotel']);
const OPEN_CLASSES = new Set(['roof', 'carport', 'storage_tank', 'silo', 'digester', 'bridge_structure', 'grandstand']);

/** Without full detail, smaller houses (m²) keep the flat roof they'd have in the data. */
const MIN_PITCHED_AREA_SIMPLE = 75;

const PITCHED_CATEGORIES = new Set(['default', 'residential', 'agricultural', 'outbuilding', 'religious', 'education', 'civic']);

function pick<T>(options: readonly T[], roll: number): T {
  return options[Math.min(options.length - 1, Math.floor(roll * options.length))];
}

/** Whether an untagged building would plausibly have a pitched roof. */
export function isLikelyPitched(
  region: Region,
  category: string,
  buildingClass: string,
  height: number,
  footprint: Pick<Footprint, 'area' | 'fill' | 'aspect' | 'hasHoles'>,
  roll = 0
): boolean {
  const { area, fill, aspect, hasHoles } = footprint;
  if (hasHoles || area < 16 || !PITCHED_CATEGORIES.has(category) || OPEN_CLASSES.has(buildingClass)) return false;
  const isHouse = HOUSE_CLASSES.has(buildingClass);
  switch (region) {
    case 'southernEurope':
      return fill > 0.72 && area < 900 && height < 24;
    case 'northernEurope':
      return fill > 0.8 && area < 500 && height < 16;
    case 'northAmerica':
      // City row houses are deep, narrow and mostly flat; detached houses are neither
      if (area > 450) return false;
      if (isHouse || height < 7.5) return fill > 0.68 && height < 13;
      return fill > 0.68 && height < 11 && aspect < 1.75;
    case 'eastAsia':
      // About half of the newer houses here have flat roofs
      return fill > 0.85 && area < 170 && height < 9.5 && roll < 0.5;
    case 'middleEast':
      return false;
    default:
      return fill > 0.85 && area < 260 && height < 8.5;
  }
}

/**
 * A height for a building that has none, in meters. Many places have footprints
 * only: about 9 in 10 buildings in Florence and nearly all in Tokyo.
 */
export function estimateHeight(
  region: Region,
  category: string,
  buildingClass: string,
  area: number,
  roll: number
): number {
  const between = (low: number, high: number): number => low + (high - low) * roll;
  if (category === 'outbuilding' || /^(garage|garages|carport|shed|roof|kiosk|toilets|hut)$/.test(buildingClass)) {
    return between(2.8, 4);
  }
  if (area < 25) return between(3, 5);
  if (/^(house|detached|semi|semidetached_house|bungalow|dwelling_house)$/.test(buildingClass)) return between(6, 8.5);
  if (buildingClass === 'apartments') return between(13, 22);
  switch (category) {
    case 'industrial':
    case 'agricultural':
      return between(6, 10);
    case 'religious':
      return area > 300 ? between(13, 21) : between(8, 13);
    case 'service':
      return between(4, 7);
  }
  switch (region) {
    case 'southernEurope':
      return area < 60 ? between(6, 11) : between(11, 18);
    case 'northernEurope':
      return area < 110 ? between(7, 10) : between(10, 17);
    case 'eastAsia':
      return area < 120 ? between(6, 9) : area < 350 ? between(8, 16) : between(11, 24);
    case 'middleEast':
      return area < 300 ? between(7, 12) : between(10, 20);
    default:
      return area < 260 ? between(5, 8.5) : between(6, 13);
  }
}

function pickFacade(
  region: Region,
  category: string,
  buildingClass: string,
  height: number,
  roll: number
): { facade: FacadeName; walls: readonly number[] } {
  if (OPEN_CLASSES.has(buildingClass) || height < 3.6) return { facade: 'plain', walls: WALLS.concrete };
  switch (category) {
    case 'commercial':
      if (height < 28) {
        return roll < 0.5
          ? { facade: 'masonry', walls: region === 'northAmerica' ? WALLS.brick : WALLS.stone }
          : { facade: 'ribbon', walls: WALLS.concrete };
      }
      break;
    case 'industrial':
      return { facade: 'industrial', walls: WALLS.metal };
    case 'agricultural':
      return { facade: 'industrial', walls: WALLS.barn };
    case 'outbuilding':
      return { facade: 'plain', walls: WALLS.timber };
    case 'military':
    case 'service':
      return { facade: 'industrial', walls: WALLS.concrete };
    case 'religious':
      return { facade: 'arched', walls: region === 'southernEurope' ? WALLS.ochre : WALLS.stone };
    case 'civic':
      return { facade: roll < 0.6 ? 'arched' : 'masonry', walls: WALLS.stone };
    case 'education':
      return region === 'southernEurope'
        ? { facade: 'masonry', walls: WALLS.ochre }
        : { facade: roll < 0.6 ? 'masonry' : 'ribbon', walls: roll < 0.5 ? WALLS.brick : WALLS.stone };
    case 'medical':
      return { facade: 'ribbon', walls: WALLS.pale };
    case 'transportation':
      return { facade: roll < 0.5 ? 'glass' : 'ribbon', walls: roll < 0.5 ? WALLS.glass : WALLS.concrete };
    case 'entertainment':
      return { facade: roll < 0.5 ? 'ribbon' : 'masonry', walls: WALLS.concrete };
  }

  if (height >= 45) {
    // Towers: a mix of stone piers, glass and ribbon windows
    const offices = category === 'commercial' ? 0.2 : 0;
    if (roll < 0.42 - offices) return { facade: 'piers', walls: WALLS.stone };
    if (roll < 0.62) return { facade: 'glass', walls: WALLS.glass };
    if (roll < 0.8) return { facade: 'ribbon', walls: WALLS.concrete };
    return { facade: 'masonry', walls: region === 'northAmerica' ? WALLS.brick : WALLS.pale };
  }

  switch (region) {
    case 'southernEurope':
      return { facade: 'shuttered', walls: WALLS.ochre };
    case 'northernEurope':
      return { facade: 'masonry', walls: roll < 0.4 ? WALLS.brick : roll < 0.75 ? WALLS.render : WALLS.stone };
    case 'northAmerica':
      return { facade: 'masonry', walls: roll < 0.45 ? WALLS.brick : roll < 0.7 ? WALLS.stone : WALLS.pale };
    case 'middleEast':
      return { facade: 'masonry', walls: WALLS.sand };
    case 'eastAsia':
      return { facade: roll < 0.75 ? 'masonry' : 'ribbon', walls: roll < 0.7 ? WALLS.pale : WALLS.concrete };
    default:
      return { facade: 'masonry', walls: roll < 0.6 ? WALLS.render : WALLS.pale };
  }
}

function defaultRoofColors(region: Region, category: string, pitched: boolean): readonly number[] {
  if (region === 'southernEurope' && category !== 'industrial') return ROOFS.terracotta;
  if (region === 'middleEast') return ROOFS.sand;
  if (!pitched) return ROOFS.membrane;
  if (region === 'northernEurope') return ROOFS.slate;
  if (region === 'eastAsia') return ROOFS.tile;
  return ROOFS.shingle;
}

const ROOF_PITCH: Record<Region, number> = {
  southernEurope: 0.32,
  northernEurope: 0.75,
  northAmerica: 0.5,
  middleEast: 0.4,
  eastAsia: 0.45,
  other: 0.5,
};

export function getBuildingStyle(
  feature: BuildingColorInput & { layer?: string },
  footprint: Footprint,
  height: number,
  fullDetail = true
): BuildingStyle {
  const props = feature.properties ?? {};
  const category = getBuildingCategory(feature);
  const buildingClass = String(props.class ?? '').toLowerCase();
  const region = regionAt(footprint.lng, footprint.lat);
  const random = seededRandom(generateSeed(feature));
  // Always drawn in the same order, so one choice never shifts another
  const rolls = { facade: random(), wall: random(), roof: random(), lean: random(), shop: random(), pitched: random() };

  let { facade, walls } = pickFacade(region, category, buildingClass, height, rolls.facade);
  const material = FACADE_MATERIALS[String(props.facade_material ?? '').toLowerCase()];
  if (material) {
    walls = material.walls;
    if (facade !== 'plain' && facade !== 'arched') {
      facade = material.facade === 'masonry' && height >= 45 ? 'piers' : material.facade;
    }
  }

  const tagged = parseRoofShape(props.roof_shape);
  const inferred: RoofShape =
    feature.layer !== 'building_part' &&
    (fullDetail || footprint.area >= MIN_PITCHED_AREA_SIMPLE) &&
    isLikelyPitched(region, category, buildingClass, height, footprint, rolls.pitched)
      ? rolls.lean < (region === 'northernEurope' ? 0.8 : 0.6) ? 'gabled' : 'hipped'
      : 'flat';
  const roofShape = tagged ?? inferred;

  const roofPalette =
    ROOF_MATERIALS[String(props.roof_material ?? '').toLowerCase()] ??
    defaultRoofColors(region, category, roofShape !== 'flat');

  const roofHeight = props.roof_height;
  const roofDirection = props.roof_direction;
  return {
    wallColor: mappedColor(props.facade_color) ?? pick(walls, rolls.wall),
    roofColor: mappedColor(props.roof_color) ?? pick(roofPalette, rolls.roof),
    facade,
    storefront:
      fullDetail &&
      feature.layer !== 'building_part' &&
      height >= FACADES.storefront.floor + 5 &&
      (SHOP_CLASSES.has(buildingClass) || (category === 'default' && footprint.area > 90 && rolls.shop < 0.3)),
    roofShape,
    tiledRoof: roofPalette === ROOFS.terracotta && parseHexColor(props.roof_color) === null,
    roofHeight: typeof roofHeight === 'number' && roofHeight > 0 ? roofHeight : null,
    roofPitch: ROOF_PITCH[region],
    ridgeAcross: props.roof_orientation === 'across',
    roofDirection: typeof roofDirection === 'number' ? roofDirection : null,
    reversed: rolls.lean < 0.5,
  };
}

/** Towers of big bridges are taller than this, their ramps and approaches are not. */
const BRIDGE_TOWER_HEIGHT = 40;

/**
 * Masonry that carries a bridge or its approach. The 3D bridges bring their own,
 * and this would stick out through the road.
 */
export function isBridgeMasonry(properties: Record<string, unknown>): boolean {
  return properties.class === 'bridge_structure'
    && properties.has_parts !== true
    && !(typeof properties.height === 'number' && properties.height >= BRIDGE_TOWER_HEIGHT);
}
