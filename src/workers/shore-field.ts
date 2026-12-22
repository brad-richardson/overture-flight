/**
 * Water stored as distance to its edge, like the roads in road-field.ts.
 */

import {
  eachRing,
  getWaterColor,
  getWaterLineWidth,
  isBuriedWater,
  isBuiltOnWater,
  isLine,
  isOpenWater,
  isPolygon,
  LAKE_COLOR,
} from './ground-surfaces.js';
import {
  addLineDistance,
  EDGE_BYTE,
  getMetersPerPixel,
  LAKE_TONE,
  PATH_CHANNEL,
  ROAD_FIELD_CHANNELS,
  ROAD_FIELD_OUTSIDE,
  ROAD_FIELD_SPAN,
  SHORE_CHANNEL,
  TONE_BYTE,
} from './road-field.js';
import type { ParsedFeature, TileBounds } from './types.js';

/** What an outline surrounds */
const WATER = 0;
const LAKE = 1;
const BUILT = 2;

/** Distances matter up to this many pixels into the water. */
const REACH = ROAD_FIELD_SPAN - ROAD_FIELD_OUTSIDE;
/** Edges are looked at in pieces this long, since only part of one may be a shore. */
const PIECE = 6;
/** How far to look on either side of an edge. Slivers narrower than this are not shores. */
const LOOK = 0.4;
/** Rows kept above and below the tile, for shores outside that still reach into it. */
const MARGIN = Math.ceil(REACH + PIECE / 2) + 1;
const SCALE = 255 / ROAD_FIELD_SPAN;

interface Edge {
  ax: number; ay: number; bx: number; by: number;
  kind: number;
  /** 1 going down, -1 going up */
  turn: number;
}

/** Edges by the row of pixels that they cross, to find out quickly what a point is in. */
class Outlines {
  readonly edges: Edge[] = [];
  private readonly rows: Edge[][];

  constructor(private readonly size: number) {
    this.rows = Array.from({ length: size + 2 * MARGIN }, () => []);
  }

  add(ring: readonly number[][], isReversed: boolean, kind: number, bounds: TileBounds): void {
    const { size } = this;
    const scaleX = size / (bounds.east - bounds.west);
    const scaleY = size / (bounds.north - bounds.south);
    // Pixel centers sit half a pixel in from the tile edge.
    const points = ring.map(([lng, lat]) =>
      [(lng - bounds.west) * scaleX - 0.5, (bounds.north - lat) * scaleY - 0.5]);
    const isAway = (axis: number): boolean =>
      points.every(point => point[axis] < -MARGIN) || points.every(point => point[axis] > size + MARGIN);
    if (isAway(0) || isAway(1)) return;

    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, ay] = points[j];
      const [bx, by] = points[i];
      if (ax === bx && ay === by) continue;
      const edge: Edge = { ax, ay, bx, by, kind, turn: (by > ay) === isReversed ? -1 : 1 };
      this.edges.push(edge);
      if (ay === by) continue;
      const last = Math.min(this.rows.length - 1, Math.floor(Math.max(ay, by)) + MARGIN);
      for (let row = Math.max(0, Math.floor(Math.min(ay, by)) + MARGIN); row <= last; row++) {
        this.rows[row].push(edge);
      }
    }
  }

  /** Where the outlines cross this height, from west to east. */
  crossings(y: number): Array<{ x: number; edge: Edge }> {
    const found: Array<{ x: number; edge: Edge }> = [];
    for (const edge of this.rows[Math.floor(y) + MARGIN] ?? []) {
      if (isCrossing(edge, y)) found.push({ x: getCrossing(edge, y), edge });
    }
    return found.sort((a, b) => a.x - b.x);
  }

  isWater(x: number, y: number): boolean {
    const turns = [0, 0, 0];
    for (const edge of this.rows[Math.floor(y) + MARGIN] ?? []) {
      if (isCrossing(edge, y) && getCrossing(edge, y) <= x) turns[edge.kind] += edge.turn;
    }
    return isWet(turns);
  }
}

const isCrossing = ({ ay, by }: Edge, y: number): boolean => (ay <= y) !== (by <= y);
const getCrossing = ({ ax, ay, bx, by }: Edge, y: number): number => ax + ((y - ay) / (by - ay)) * (bx - ax);

const isWet = (turns: number[]): boolean => (turns[WATER] !== 0 || turns[LAKE] !== 0) && turns[BUILT] === 0;

/**
 * Add the open water of a tile to a road field. Comes after the roads, because
 * it keeps the kind of water where they leave their second channel empty.
 * @param thinnest - Leave out water lines narrower than this, in meters
 */
export function addShores(
  field: Uint8Array,
  features: readonly ParsedFeature[],
  bounds: TileBounds,
  size: number,
  thinnest: number
): void {
  const outlines = new Outlines(size);
  const streams: ParsedFeature[] = [];
  for (const feature of features) {
    if (isPolygon(feature)) {
      const kind = isBuiltOnWater(feature) ? BUILT
        : !isOpenWater(feature) ? null
          : getWaterColor(feature.properties) === LAKE_COLOR ? LAKE : WATER;
      if (kind !== null) eachRing(feature, (ring, isReversed) => outlines.add(ring, isReversed, kind, bounds));
    } else if (feature.layer === 'water' && isLine(feature) && !isBuriedWater(feature.properties)) {
      if ((getWaterLineWidth(feature.properties) ?? 0) >= thinnest) streams.push(feature);
    }
  }

  const metersPerPixel = getMetersPerPixel(bounds, size);
  for (const { type, coordinates, properties } of streams) {
    const lines = type === 'LineString' ? [coordinates as number[][]] : coordinates as number[][][];
    const width = getWaterLineWidth(properties)!;
    for (const line of lines) addLineDistance(field, SHORE_CHANNEL, line, width / metersPerPixel, bounds, size);
  }

  if (outlines.edges.length > 0) {
    const distances = new Uint8Array(size * size);
    for (const edge of outlines.edges) addShoreDistance(distances, size, edge, outlines);
    fillWater(field, distances, size, outlines);
  }
}

/** Note how close the pixels around an edge are to it, as far as it is a shore. */
function addShoreDistance(distances: Uint8Array, size: number, { ax, ay, bx, by }: Edge, outlines: Outlines): void {
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy);
  const pieces = Math.ceil(length / PIECE);
  const acrossX = (-dy / length) * LOOK;
  const acrossY = (dx / length) * LOOK;
  const isNear = (x: number, y: number): boolean =>
    Math.min(x, y) > 1 - MARGIN && Math.max(x, y) < size + MARGIN - 1;

  for (let i = 0; i < pieces; i++) {
    const middle = (i + 0.5) / pieces;
    const x = ax + dx * middle;
    const y = ay + dy * middle;
    if (!isNear(x, y)) continue;
    if (outlines.isWater(x + acrossX, y + acrossY) === outlines.isWater(x - acrossX, y - acrossY)) continue;
    addPieceDistance(
      distances, size,
      ax + (dx * i) / pieces, ay + (dy * i) / pieces,
      ax + (dx * (i + 1)) / pieces, ay + (dy * (i + 1)) / pieces
    );
  }
}

/** Closeness counts down from 255 at the shore to 0 at REACH. */
function addPieceDistance(
  distances: Uint8Array, size: number,
  ax: number, ay: number, bx: number, by: number
): void {
  const minX = Math.max(0, Math.ceil(Math.min(ax, bx) - REACH));
  const maxX = Math.min(size - 1, Math.floor(Math.max(ax, bx) + REACH));
  const minY = Math.max(0, Math.ceil(Math.min(ay, by) - REACH));
  const maxY = Math.min(size - 1, Math.floor(Math.max(ay, by) + REACH));
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared));
      const ox = x - ax - t * dx;
      const oy = y - ay - t * dy;
      const closeness = 255 - Math.sqrt(ox * ox + oy * oy) * SCALE;
      const index = y * size + x;
      if (closeness > distances[index]) distances[index] = closeness;
    }
  }
}

function fillWater(field: Uint8Array, distances: Uint8Array, size: number, outlines: Outlines): void {
  for (let y = 0; y < size; y++) {
    const crossings = outlines.crossings(y);
    const turns = [0, 0, 0];
    let next = 0;
    for (let x = 0; x < size; x++) {
      for (; next < crossings.length && crossings[next].x <= x; next++) {
        turns[crossings[next].edge.kind] += crossings[next].edge.turn;
      }
      const isWater = isWet(turns);
      const distance = 255 - distances[y * size + x];
      const index = (y * size + x) * ROAD_FIELD_CHANNELS;
      const value = Math.max(0, Math.min(255, EDGE_BYTE + (isWater ? distance : -distance)));
      // Streams are there already, and stop at what is built on them.
      if (turns[BUILT] !== 0 || value > field[index + SHORE_CHANNEL]) field[index + SHORE_CHANNEL] = value;
      const isBare = field[index] < TONE_BYTE && field[index + PATH_CHANNEL] < TONE_BYTE;
      if (isBare && isWater) field[index + 1] = turns[LAKE] !== 0 ? LAKE_TONE * 255 : 0;
    }
  }
}
