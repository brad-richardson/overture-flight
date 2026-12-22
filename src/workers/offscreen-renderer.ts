/**
 * Paints the ground of a tile onto a canvas.
 * Works with both HTMLCanvasElement (main thread) and OffscreenCanvas (worker).
 */

import type { TileBounds, ParsedFeature } from './types.js';
import {
  BASE_LAND_COLOR,
  getSurface,
  getWaterColor,
  getWaterLineWidth,
  isBuriedWater,
  isLine,
  isPolygon,
  landCoverSortKey,
  OPEN_WATER_COLORS,
  varyColor,
  type PolygonFeature,
  type Surface,
} from './ground-surfaces.js';
import { getMetersPerPixel } from './road-field.js';
import { getRoadColor, type RoadLine } from './road-style.js';

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type AnyContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Pale bank or beach line around water, and its width on land in meters. */
const SHORE_COLOR = 0xd8cfb8;
const SHORE_WIDTH = 3;

/** Lines fainter than this are left out rather than drawn as a smudge. */
const MIN_LINE_OPACITY = 0.55;

const toCSS = (color: number): string => '#' + color.toString(16).padStart(6, '0');

/** Maps longitude and latitude to canvas pixels. */
interface Projection {
  west: number;
  north: number;
  scaleX: number;
  scaleY: number;
  size: number;
}

function traceRing(ctx: AnyContext, ring: number[][], view: Projection): void {
  for (let i = 0; i < ring.length; i++) {
    const x = (ring[i][0] - view.west) * view.scaleX;
    const y = (view.north - ring[i][1]) * view.scaleY;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

/** Source tiles can be larger than the one being painted, so skip what is outside. */
function isOutside(ring: number[][], view: Projection, margin: number): boolean {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [lng, lat] of ring) {
    if (lng < minX) minX = lng;
    if (lng > maxX) maxX = lng;
    if (lat < minY) minY = lat;
    if (lat > maxY) maxY = lat;
  }
  return (maxX - view.west) * view.scaleX < -margin
    || (minX - view.west) * view.scaleX > view.size + margin
    || (view.north - minY) * view.scaleY < -margin
    || (view.north - maxY) * view.scaleY > view.size + margin;
}

/**
 * Trace every part of a polygon, holes included, as one path. Filling part by
 * part would need a fill per part, and sharing a path keeps it to one.
 * Returns false if nothing of it is on the canvas.
 */
function tracePolygon(ctx: AnyContext, feature: PolygonFeature, view: Projection): boolean {
  const parts = feature.type === 'Polygon'
    ? [feature.coordinates as number[][][]]
    : feature.coordinates as number[][][][];
  let visible = false;
  for (const rings of parts) {
    if (!rings?.[0]?.length || isOutside(rings[0], view, 0)) continue;
    if (!visible) ctx.beginPath();
    visible = true;
    for (const ring of rings) {
      if (!ring?.length) continue;
      traceRing(ctx, ring, view);
      ctx.closePath();
    }
  }
  return visible;
}

function fillPolygon(ctx: AnyContext, feature: PolygonFeature, view: Projection, color: number): void {
  if (!tracePolygon(ctx, feature, view)) return;
  ctx.fillStyle = toCSS(color);
  ctx.fill('evenodd');
}

function isClockwise(ring: number[][]): boolean {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[i][0] - ring[j][0]) * (ring[i][1] + ring[j][1]);
  }
  return area > 0;
}

/**
 * Fill polygons as one shape. Filled one by one, both sides of an edge they
 * share cover its pixels only partly, and what is below shows as a thin line.
 */
function fillTogether(ctx: AnyContext, features: readonly PolygonFeature[], view: Projection, color: number): void {
  let started = false;
  for (const feature of features) {
    const parts = feature.type === 'Polygon'
      ? [feature.coordinates as number[][][]]
      : feature.coordinates as number[][][][];
    for (const rings of parts) {
      if (!rings?.[0]?.length || isOutside(rings[0], view, 0)) continue;
      if (!started) ctx.beginPath();
      started = true;
      // Holes run the other way round, so that they stay open where polygons overlap.
      rings.forEach((ring, i) => {
        if (!ring?.length) return;
        traceRing(ctx, isClockwise(ring) === (i === 0) ? ring : [...ring].reverse(), view);
        ctx.closePath();
      });
    }
  }
  if (!started) return;
  ctx.fillStyle = toCSS(color);
  ctx.fill('nonzero');
}

/** Fill all water without seams, also where two kinds of it meet. */
function paintWater(ctx: AnyContext, water: readonly PolygonFeature[], view: Projection): void {
  const kinds = new Map<number, PolygonFeature[]>(OPEN_WATER_COLORS.map(color => [color, []]));
  for (const feature of water) {
    const color = getWaterColor(feature.properties);
    const kind = kinds.get(color);
    if (kind) kind.push(feature);
    else kinds.set(color, [feature]);
  }
  // Each kind also goes below the next ones, so their shared edges only mix water.
  const open = OPEN_WATER_COLORS.filter(color => kinds.get(color)!.length > 0);
  open.forEach((color, i) => fillTogether(ctx, open.slice(i).flatMap(next => kinds.get(next)!), view, color));
  for (const [color, features] of kinds) {
    if (!OPEN_WATER_COLORS.includes(color)) fillTogether(ctx, features, view, color);
  }
}

/** Stroke lines of one width together, fading those thinner than a pixel. */
function strokeLines(
  ctx: AnyContext,
  lines: readonly number[][][],
  view: Projection,
  color: number,
  widthPixels: number
): void {
  if (widthPixels < MIN_LINE_OPACITY) return;
  let started = false;
  for (const line of lines) {
    if (!line || line.length < 2 || isOutside(line, view, widthPixels)) continue;
    if (!started) ctx.beginPath();
    started = true;
    traceRing(ctx, line, view);
  }
  if (!started) return;
  ctx.globalAlpha = Math.min(1, widthPixels);
  ctx.strokeStyle = toCSS(color);
  ctx.lineWidth = Math.max(1, widthPixels);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function getLines(feature: ParsedFeature): number[][][] {
  return feature.type === 'LineString'
    ? [feature.coordinates as number[][]]
    : feature.coordinates as number[][][];
}

function paintSurfaces(
  ctx: AnyContext,
  surfaces: Array<{ feature: PolygonFeature; surface: Surface }>,
  view: Projection
): void {
  surfaces.sort((a, b) => a.surface.rank - b.surface.rank);
  for (const { feature, surface } of surfaces) {
    ctx.globalAlpha = surface.opacity ?? 1;
    const color = surface.varied ? varyColor(surface.color, feature.properties.id) : surface.color;
    fillPolygon(ctx, feature, view, color);
  }
  ctx.globalAlpha = 1;
}

/**
 * Paint a tile. Pass `roads` to paint them too, or leave them out if the
 * terrain draws them from a road field.
 */
export function renderTileTextureToCanvas(
  canvas: AnyCanvas,
  baseFeatures: readonly ParsedFeature[],
  bounds: TileBounds,
  roads: readonly RoadLine[] = []
): void {
  const size = canvas.width;
  const ctx = canvas.getContext('2d') as AnyContext | null;
  if (!ctx) return;

  const metersPerPixel = getMetersPerPixel(bounds, size);
  const view: Projection = {
    west: bounds.west,
    north: bounds.north,
    scaleX: size / (bounds.east - bounds.west),
    scaleY: size / (bounds.north - bounds.south),
    size,
  };

  const cover: Array<{ feature: PolygonFeature; surface: Surface }> = [];
  const mapped: Array<{ feature: PolygonFeature; surface: Surface }> = [];
  const built: Array<{ feature: PolygonFeature; surface: Surface }> = [];
  const water: PolygonFeature[] = [];
  const streams = new Map<number, number[][][]>();

  for (const feature of baseFeatures) {
    if (isPolygon(feature)) {
      if (feature.layer === 'water') {
        water.push(feature);
        continue;
      }
      const surface = getSurface(feature.layer, feature.properties);
      if (!surface) continue;
      if (feature.layer === 'land_cover') cover.push({ feature, surface });
      else if (feature.layer === 'infrastructure') built.push({ feature, surface });
      else mapped.push({ feature, surface });
    } else if (feature.layer === 'water' && isLine(feature)) {
      const width = getWaterLineWidth(feature.properties);
      if (width === null || isBuriedWater(feature.properties)) continue;
      const lines = streams.get(width) ?? [];
      lines.push(...getLines(feature));
      streams.set(width, lines);
    }
  }

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fillStyle = toCSS(BASE_LAND_COLOR);
  ctx.fillRect(0, 0, size, size);

  cover.sort((a, b) =>
    landCoverSortKey(b.feature.properties) - landCoverSortKey(a.feature.properties));
  paintSurfaces(ctx, cover, view);
  paintSurfaces(ctx, mapped, view);

  for (const [width, lines] of streams) {
    strokeLines(ctx, lines, view, getWaterColor({ class: 'river' }), width / metersPerPixel);
  }

  // All the shores first, then all the water. Large bodies of water come cut
  // into pieces, and this way the cuts don't get a shore.
  const shorePixels = (SHORE_WIDTH * 2) / metersPerPixel;
  if (shorePixels >= 1) {
    ctx.strokeStyle = toCSS(SHORE_COLOR);
    ctx.lineWidth = shorePixels;
    ctx.globalAlpha = 0.7;
    for (const feature of water) if (tracePolygon(ctx, feature, view)) ctx.stroke();
    ctx.globalAlpha = 1;
  }
  paintWater(ctx, water, view);

  paintSurfaces(ctx, built, view);
  paintRoads(ctx, roads, view, metersPerPixel);
}

function paintRoads(
  ctx: AnyContext,
  roads: readonly RoadLine[],
  view: Projection,
  metersPerPixel: number
): void {
  const groups = new Map<string, RoadLine & { lines: number[][][] }>();
  for (const road of roads) {
    const key = `${road.priority}/${road.width}/${road.tone}`;
    const group = groups.get(key);
    if (group) group.lines.push(...road.lines);
    else groups.set(key, { ...road, lines: [...road.lines] });
  }
  for (const group of [...groups.values()].sort((a, b) => a.priority - b.priority)) {
    strokeLines(ctx, group.lines, view, getRoadColor(group.tone), group.width / metersPerPixel);
  }
}
