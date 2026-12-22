/**
 * Building categories (shared between main thread and workers)
 *
 * Sorts Overture buildings into a handful of categories that decide how they
 * look, and gives each building a stable random seed so it always looks the same.
 *
 * NOTE: This module must NOT import Three.js to remain usable in workers.
 */

// ============================================================================
// Types
// ============================================================================

export interface BuildingColorInput {
  type: string;
  coordinates: number[][][] | number[][][][];
  properties?: {
    id?: string | number;
    building_id?: string; // For building parts - parent building ID
    subtype?: string;
    class?: string;
    [key: string]: unknown;
  };
}

// ============================================================================
// Building Class to Category Mapping
// ============================================================================

/**
 * Map Overture building classes to palette categories
 */
export const CLASS_TO_CATEGORY: Record<string, string> = {
  // Residential
  house: 'residential',
  residential: 'residential',
  detached: 'residential',
  semi: 'residential',
  semidetached_house: 'residential',
  terrace: 'residential',
  apartments: 'residential',
  bungalow: 'residential',
  dwelling_house: 'residential',
  stilt_house: 'residential',
  trullo: 'residential',
  cabin: 'residential',
  houseboat: 'residential',
  static_caravan: 'residential',
  ger: 'residential',
  hut: 'residential',
  beach_hut: 'residential',
  allotment_house: 'residential',
  dormitory: 'residential',
  garage: 'residential',
  garages: 'residential',
  carport: 'residential',
  boathouse: 'residential',

  // Commercial
  commercial: 'commercial',
  office: 'commercial',
  retail: 'commercial',
  supermarket: 'commercial',
  hotel: 'commercial',
  kiosk: 'commercial',
  parking: 'commercial',

  // Industrial
  industrial: 'industrial',
  warehouse: 'industrial',
  factory: 'industrial',
  manufacture: 'industrial',
  hangar: 'industrial',
  storage_tank: 'industrial',
  silo: 'industrial',
  slurry_tank: 'industrial',
  digester: 'industrial',
  transformer_tower: 'industrial',
  roof: 'industrial',
  bridge_structure: 'industrial',

  // Civic/Government
  civic: 'civic',
  public: 'civic',
  government: 'civic',
  fire_station: 'civic',
  post_office: 'civic',
  library: 'civic',
  toilets: 'civic',
  guardhouse: 'civic',
  stadium: 'civic',
  sports_centre: 'civic',
  sports_hall: 'civic',
  grandstand: 'civic',
  pavilion: 'civic',

  // Religious
  religious: 'religious',
  church: 'religious',
  chapel: 'religious',
  cathedral: 'religious',
  mosque: 'religious',
  temple: 'religious',
  synagogue: 'religious',
  shrine: 'religious',
  wayside_shrine: 'religious',
  monastery: 'religious',
  presbytery: 'religious',

  // Education
  school: 'education',
  university: 'education',
  college: 'education',
  kindergarten: 'education',

  // Medical
  hospital: 'medical',

  // Agricultural
  agricultural: 'agricultural',
  farm: 'agricultural',
  barn: 'agricultural',
  farm_auxiliary: 'agricultural',
  cowshed: 'agricultural',
  stable: 'agricultural',
  sty: 'agricultural',
  greenhouse: 'agricultural',
  glasshouse: 'agricultural',

  // Military
  military: 'military',
  bunker: 'military',

  // Outbuilding
  outbuilding: 'outbuilding',
  shed: 'outbuilding',

  // Service
  service: 'service',

  // Transportation
  transportation: 'transportation',
  train_station: 'transportation',
};

/**
 * Valid Overture subtypes that map directly to palette categories
 */
export const OVERTURE_SUBTYPES = new Set<string>([
  'agricultural',
  'civic',
  'commercial',
  'education',
  'entertainment',
  'industrial',
  'medical',
  'military',
  'outbuilding',
  'religious',
  'residential',
  'service',
  'transportation',
]);

// ============================================================================
// Seeded Random Number Generator
// ============================================================================

/**
 * Simple seeded random number generator for deterministic results
 * Uses mulberry32 algorithm
 */
export function seededRandom(seed: number): () => number {
  return function (): number {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generate a deterministic seed from feature properties
 * For building parts, uses building_id (parent) so all parts share the same color
 * For main buildings, uses their own id
 * Falls back to coordinates if no id available
 */
export function generateSeed(feature: BuildingColorInput): number {
  const props = feature.properties;

  // For building parts, use building_id so all parts of the same building share color
  // This prevents z-fighting artifacts from being visible (same color = invisible flicker)
  if (props?.building_id !== undefined) {
    let hash = 0;
    const str = String(props.building_id);
    for (let i = 0; i < str.length; i++) {
      hash = (hash << 5) - hash + str.charCodeAt(i);
      hash = hash & hash;
    }
    return Math.abs(hash);
  }

  // Use Overture id property if available (for main buildings)
  if (props?.id !== undefined) {
    let hash = 0;
    const str = String(props.id);
    for (let i = 0; i < str.length; i++) {
      hash = (hash << 5) - hash + str.charCodeAt(i);
      hash = hash & hash;
    }
    return Math.abs(hash);
  }

  // Fallback: use first coordinate as seed (deterministic)
  if (feature.coordinates) {
    const coords =
      feature.type === 'MultiPolygon'
        ? (feature.coordinates as number[][][][])[0][0][0]
        : (feature.coordinates as number[][][])[0][0];
    if (coords && coords.length >= 2) {
      return Math.abs(Math.floor(coords[0] * 1000000 + coords[1] * 1000));
    }
  }

  // Final fallback: use a fixed seed for consistency
  return 42;
}

// ============================================================================
// Category Selection
// ============================================================================

/**
 * Get the building category based on Overture properties
 *
 * Priority order:
 * 1. Overture subtype (direct category mapping)
 * 2. Overture class (lookup in CLASS_TO_CATEGORY)
 * 3. Default category
 */
export function getBuildingCategory(feature: BuildingColorInput): string {
  const props = feature.properties;
  if (!props) {
    return 'default';
  }

  // Priority 1: Overture subtype (normalized category)
  const subtype = props.subtype;
  if (subtype) {
    const subtypeLower = String(subtype).toLowerCase();
    if (OVERTURE_SUBTYPES.has(subtypeLower)) {
      return subtypeLower;
    }
  }

  // Priority 2: Overture class (specific building type)
  const buildingClass = props.class;
  if (buildingClass) {
    const classLower = String(buildingClass).toLowerCase();
    if (CLASS_TO_CATEGORY[classLower]) {
      return CLASS_TO_CATEGORY[classLower];
    }
  }

  // Priority 3: Default fallback
  return 'default';
}
