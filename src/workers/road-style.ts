/**
 * How wide each road, railway and runway is, and what it is made of.
 */

import type { ParsedFeature } from './types.js';
import { isLine } from './ground-surfaces.js';

/**
 * Surface materials as positions on one color ramp, so a single texture channel
 * can carry them and filtering between two neighbors gives a sensible in-between.
 * The terrain shaders use the same stops.
 */
export const ROAD_RAMP = [
  { at: 0, color: 0x6b6158 },    // Railway ballast
  { at: 0.25, color: 0x55585d }, // Asphalt
  { at: 0.5, color: 0xcdd0d2 },  // Runway concrete
  { at: 0.75, color: 0xcfc8ba }, // Paving
  { at: 1, color: 0xb8a180 },    // Dirt and gravel
] as const;

const BALLAST = 0;
const ASPHALT = 0.25;
const PAVING = 0.75;
const DIRT = 1;

export interface RoadStyle {
  /** Full width in meters. */
  width: number;
  /** Position on ROAD_RAMP. */
  tone: number;
  /** Which way wins at a crossing. Higher is on top. */
  priority: number;
}

export interface RoadLine extends RoadStyle {
  /** One or more lines of [lng, lat] points. */
  lines: number[][][];
}

const ROADS: Record<string, RoadStyle> = {
  motorway: { width: 12.5, tone: 0.31, priority: 15 },
  trunk: { width: 11, tone: 0.29, priority: 14 },
  primary: { width: 10.5, tone: 0.27, priority: 13 },
  secondary: { width: 9.5, tone: 0.26, priority: 12 },
  tertiary: { width: 8.5, tone: ASPHALT, priority: 11 },
  residential: { width: 7, tone: ASPHALT, priority: 10 },
  unclassified: { width: 6.5, tone: ASPHALT, priority: 9 },
  living_street: { width: 6, tone: 0.33, priority: 8 },
  unknown: { width: 4.5, tone: 0.28, priority: 7 },
  service: { width: 4.5, tone: 0.28, priority: 6 },
  track: { width: 3, tone: DIRT, priority: 4 },
  pedestrian: { width: 6, tone: PAVING, priority: 3 },
  cycleway: { width: 2.8, tone: 0.4, priority: 2 },
  footway: { width: 2.2, tone: PAVING, priority: 1 },
  steps: { width: 2.2, tone: PAVING, priority: 1 },
  bridleway: { width: 2, tone: 0.95, priority: 1 },
  path: { width: 1.8, tone: 0.92, priority: 1 },
};

const RAIL: RoadStyle = { width: 3.6, tone: BALLAST, priority: 5 };

const AIRPORT: Record<string, RoadStyle> = {
  runway: { width: 45, tone: 0.5, priority: 20 },
  stopway: { width: 38, tone: 0.45, priority: 19 },
  taxiway: { width: 22, tone: 0.33, priority: 18 },
  taxilane: { width: 14, tone: 0.31, priority: 17 },
};

/** White water, about as pale as concrete. */
const WEIR: RoadStyle = { width: 3, tone: 0.5, priority: 0 };

/** Airport classes drawn as lines. */
export const AIRPORT_LINE_CLASSES: readonly string[] = Object.keys(AIRPORT);

const UNPAVED = /"value"\s*:\s*"(unpaved|gravel|dirt|grass|sand|ground|earth)"/;
/** Overture lists `between` last, so this only matches a rule for the whole road. */
const WHOLE_WIDTH = /\{\s*"value"\s*:\s*(\d+(?:\.\d+)?)\s*\}/;

function parseJsonArray(value: unknown): Array<Record<string, unknown>> {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isUnderground(properties: Record<string, unknown>): boolean {
  if (properties.is_tunnel === true || properties.is_underground === true) return true;
  if (typeof properties.level === 'number' && properties.level < 0) return true;

  for (const flags of [properties.road_flags, properties.rail_flags]) {
    if (typeof flags !== 'string' || !flags.includes('is_tunnel')) continue;
    if (parseJsonArray(flags).some(flag =>
      Array.isArray(flag.values) && flag.values.includes('is_tunnel'))) return true;
  }

  const levels = parseJsonArray(properties.level_rules);
  return levels.length > 0 && levels.every(rule => typeof rule.value === 'number' && rule.value < 0);
}

/** Style for a transportation segment, or null if it is not drawn. */
export function getRoadStyle(properties: Record<string, unknown>): RoadStyle | null {
  const { subtype } = properties;
  if (subtype !== 'road' && subtype !== 'rail') return null;
  if (isUnderground(properties)) return null;
  if (subtype === 'rail') return RAIL;

  const roadClass = String(properties.class ?? '').toLowerCase();
  const base = Object.hasOwn(ROADS, roadClass) ? ROADS[roadClass] : ROADS.unknown;
  let { width, tone } = base;

  if (properties.subclass === 'link') width *= 0.6;
  else if (properties.subclass === 'driveway' || properties.subclass === 'alley') width = 3.2;

  if (typeof properties.width_rules === 'string') {
    const mapped = Number(WHOLE_WIDTH.exec(properties.width_rules)?.[1]);
    if (mapped >= 1.5 && mapped <= 40) width = mapped;
  }
  if (typeof properties.road_surface === 'string' && UNPAVED.test(properties.road_surface)) {
    tone = DIRT;
  }
  return { width, tone, priority: base.priority };
}

/** Style for an airport line such as a runway, or null if it is not one. */
export function getAirportLineStyle(featureClass: string): RoadStyle | null {
  return Object.hasOwn(AIRPORT, featureClass) ? AIRPORT[featureClass] : null;
}

/** Collect every visible road, railway, runway and weir in the tile. */
export function collectRoadLines(
  baseFeatures: readonly ParsedFeature[],
  transportFeatures: readonly ParsedFeature[]
): RoadLine[] {
  const roads: RoadLine[] = [];
  const add = (feature: ParsedFeature, style: RoadStyle | null): void => {
    if (!style) return;
    const lines = feature.type === 'LineString'
      ? [feature.coordinates as number[][]]
      : feature.coordinates as number[][][];
    roads.push({ ...style, lines });
  };

  for (const feature of transportFeatures) {
    if (feature.layer === 'segment' && isLine(feature)) add(feature, getRoadStyle(feature.properties));
  }
  for (const feature of baseFeatures) {
    if (feature.layer !== 'infrastructure' || !isLine(feature)) continue;
    if (feature.properties.subtype === 'airport') {
      add(feature, getAirportLineStyle(String(feature.properties.class ?? '')));
    } else if (feature.properties.class === 'weir') {
      add(feature, WEIR);
    }
  }
  return roads;
}

/** Color of a position on ROAD_RAMP. */
export function getRoadColor(tone: number): number {
  let upper = 1;
  while (upper < ROAD_RAMP.length - 1 && tone > ROAD_RAMP[upper].at) upper++;
  const from = ROAD_RAMP[upper - 1];
  const to = ROAD_RAMP[upper];
  const t = Math.max(0, Math.min(1, (tone - from.at) / (to.at - from.at)));
  const mix = (shift: number): number => {
    const a = (from.color >> shift) & 255;
    const b = (to.color >> shift) & 255;
    return Math.round(a + (b - a) * t) << shift;
  };
  return mix(16) | mix(8) | mix(0);
}
