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
  type PolygonFeature,
} from './ground-surfaces.js';
import {
  addLineDistance,
  EDGE_BYTE,
  getMetersPerPixel,
  getRounding,
  LAKE_TONE,
  MIN_HALF_WIDTH,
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
/** The same where water or land is narrow, since its width can change quickly. */
const NARROW_PIECE = 2;
/** Rows kept above and below the tile, for shores outside that still reach into it. */
const MARGIN = Math.ceil(REACH + PIECE / 2) + 1;
const SCALE = 255 / ROAD_FIELD_SPAN;

/**
 * Narrower water and land would break up into dots between texture pixels, so
 * it is drawn this wide, like narrow roads.
 */
const MIN_WIDTH = 2 * MIN_HALF_WIDTH;
/** Piers and breakwaters narrower than this, in pixels, are left out. */
const MIN_BUILT = 0.1;
/**
 * The same for other land, which is mostly just a gap between pieces of the same
 * water, and for water beside a pier. A ditch is never too narrow.
 */
const MIN_GAP = 0.4;
/** Edges closer than this are the same one. */
const SAME = 0.02;
/** Narrow pieces whose middles are this close belong together. */
const JOINT = 0.6;

const CELL = 8;
/** With more edges than this in a cell, all of them count as shores. Looking at each would take seconds. */
const MAX_EDGES = 100;

interface Edge {
  ax: number; ay: number; bx: number; by: number;
  kind: number;
  /** -1 if the outline is read backwards */
  way: number;
}

/** What is on either side of a shore */
interface Shore {
  /** 1 if the water is on the side that the normal points to, or -1 */
  side: number;
  /** Widths in pixels, as far as they are below MIN_WIDTH */
  water: number;
  land: number;
  isLake: boolean;
}

/** Something too narrow to draw next to an edge */
interface Skipped {
  /** How wide it is on the side that the normal points to, and on the other */
  ahead: number;
  behind: number;
  /** Whether there is water around it */
  isInWater: boolean;
}

/** Edges by the row of pixels and by the cell that they cross, to find out quickly what a point is in. */
class Outlines {
  readonly edges: Edge[] = [];
  /** Pixels in water or land that is too narrow to draw, and whether there is water around it */
  readonly leftOut = new Map<number, boolean>();
  private readonly rows: Edge[][];
  private readonly across: number;
  private readonly cells: Edge[][];
  /** Cells without any water in them or around them */
  private readonly isDry: Uint8Array;
  /** How often each kind of outline goes around the middle of each cell */
  private readonly cellTurns: Int16Array;

  constructor(private readonly size: number) {
    this.rows = Array.from({ length: size + 2 * MARGIN }, () => []);
    this.across = Math.ceil((size + 2 * MARGIN) / CELL);
    this.cells = Array.from({ length: this.across ** 2 }, () => []);
    this.isDry = new Uint8Array(this.across ** 2);
    this.cellTurns = new Int16Array(this.across ** 2 * 3);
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
      const edge: Edge = { ax, ay, bx, by, kind, way: isReversed ? -1 : 1 };
      this.edges.push(edge);
      this.addToCells(edge);
      if (ay === by) continue;
      const last = Math.min(this.rows.length - 1, Math.floor(Math.max(ay, by)) + MARGIN);
      for (let row = Math.max(0, Math.floor(Math.min(ay, by)) + MARGIN); row <= last; row++) {
        this.rows[row].push(edge);
      }
    }
  }

  /** Cells also know the edges a little way outside. */
  private addToCells(edge: Edge): void {
    const { ax, ay, bx, by } = edge;
    const { across } = this;
    const pad = MIN_WIDTH + 0.1;
    const toCell = (value: number): number => Math.max(0, Math.min(across - 1, Math.floor((value + MARGIN) / CELL)));
    const [top, bottom] = [Math.min(ay, by) - pad, Math.max(ay, by) + pad];
    const [west, east] = [Math.min(ax, bx) - pad, Math.max(ax, bx) + pad];
    const end = this.size + MARGIN;
    if (bottom < -MARGIN || top > end || east < -MARGIN || west > end) return;
    for (let row = toCell(top); row <= toCell(bottom); row++) {
      let from = west;
      let to = east;
      if (Math.abs(by - ay) > 1e-6) {
        const y = row * CELL - MARGIN;
        const x0 = ax + ((y - pad - ay) / (by - ay)) * (bx - ax);
        const x1 = ax + ((y + CELL + pad - ay) / (by - ay)) * (bx - ax);
        from = Math.max(from, Math.min(x0, x1) - pad);
        to = Math.min(to, Math.max(x0, x1) + pad);
      }
      if (to < -MARGIN || from > end) continue;
      for (let column = toCell(from); column <= toCell(to); column++) this.cells[row * across + column].push(edge);
    }
  }

  /** Call this once, after the last outline. */
  finish(): void {
    const { across, cellTurns } = this;
    for (let row = 0; row < across; row++) {
      const crossings = this.crossings(row * CELL - MARGIN + CELL / 2);
      const turns = [0, 0, 0];
      let next = 0;
      for (let column = 0; column < across; column++) {
        const x = column * CELL - MARGIN + CELL / 2;
        for (; next < crossings.length && crossings[next].x <= x; next++) addTurn(turns, crossings[next].edge);
        const cell = row * across + column;
        cellTurns.set(turns, cell * 3);
        if (turns[WATER] === 0 && turns[LAKE] === 0 && this.cells[cell].every(edge => edge.kind === BUILT)) {
          this.isDry[cell] = 1;
        }
      }
    }
  }

  /** Where the outlines cross this height, from west to east. */
  crossings(y: number): Array<{ x: number; edge: Edge }> {
    const found: Array<{ x: number; edge: Edge }> = [];
    for (const edge of this.rows[Math.floor(y) + MARGIN] ?? []) {
      const { ax, ay, bx, by } = edge;
      if ((ay <= y) !== (by <= y)) found.push({ x: ax + ((y - ay) / (by - ay)) * (bx - ax), edge });
    }
    return found.sort((a, b) => a.x - b.x);
  }

  /**
   * Look at both sides of a point on an edge, along the normal. Returns null if it
   * is not on a shore, or on that of something too narrow to draw. The widths of
   * the latter come in `skipped`: on the side of the normal, and on the other.
   */
  getShore(x: number, y: number, nx: number, ny: number, skipped: Skipped): Shore | null {
    skipped.ahead = skipped.behind = 0;
    const row = Math.floor((y + MARGIN) / CELL);
    const column = Math.floor((x + MARGIN) / CELL);
    const cell = row * this.across + column;
    if (this.isDry[cell]) return null;
    const edges = this.cells[cell];
    if (edges.length > MAX_EDGES) return { side: 1, water: REACH, land: REACH, isLake: false };
    const turns = [0, 1, 2].map(kind => this.cellTurns[cell * 3 + kind]);
    const startX = x - nx * MIN_WIDTH;
    const startY = y - ny * MIN_WIDTH;
    const middleX = column * CELL - MARGIN + CELL / 2;
    const middleY = row * CELL - MARGIN + CELL / 2;
    const found: Array<{ at: number; kind: number; turn: number }> = [];
    for (const edge of edges) {
      const before = getCrossing(edge, middleX, middleY, startX - middleX, startY - middleY);
      if (before !== 0) turns[edge.kind] += Math.sign(before);
      const at = getCrossing(edge, startX, startY, 2 * nx * MIN_WIDTH, 2 * ny * MIN_WIDTH);
      if (at !== 0) found.push({ at: (2 * Math.abs(at) - 1) * MIN_WIDTH, kind: edge.kind, turn: Math.sign(at) });
    }
    if (found.length > 1) found.sort((a, b) => a.at - b.at);

    let isWater = isWet(turns);
    let isLake = false;
    const isWetFirst = isWater;
    // Each change is from water to land or back.
    const changes: number[] = [];
    /** Whether there is a pier before the first change and after each */
    const built = [turns[BUILT] !== 0];
    for (const { at, kind, turn } of found) {
      const wasLake = turns[LAKE] !== 0;
      turns[kind] += turn;
      if (isWet(turns) === isWater) continue;
      isWater = !isWater;
      changes.push(at);
      built.push(turns[BUILT] !== 0);
      if (Math.abs(at) < SAME) isLake = wasLake || turns[LAKE] !== 0;
    }
    const isWetAfter = (i: number): boolean => isWetFirst !== (i % 2 === 0);
    const getLimit = (i: number): number => {
      if (isWetAfter(i)) return built[i] || built[i + 2] ? MIN_GAP : 0;
      return built[i + 1] ? MIN_BUILT : MIN_GAP;
    };

    // Take out what is too narrow, the narrowest first.
    for (;;) {
      let narrowest = -1;
      let least = 1;
      for (let i = 0; i + 1 < changes.length; i++) {
        const limit = getLimit(i);
        const share = (changes[i + 1] - changes[i]) / limit;
        if (limit > 0 && share < least) [narrowest, least] = [i, share];
      }
      if (narrowest < 0) break;
      const [from, to] = changes.splice(narrowest, 2);
      built.splice(narrowest + 1, 2);
      if (Math.abs(from) < SAME) skipped.ahead = to;
      if (Math.abs(to) < SAME) skipped.behind = -from;
    }
    const own = changes.findIndex(at => Math.abs(at) < SAME);
    if (own < 0) {
      skipped.isInWater = isWetFirst !== (changes.filter(at => at < 0).length % 2 === 1);
      return null;
    }
    const ahead = (changes[own + 1] ?? Infinity) - changes[own];
    const behind = changes[own] - (changes[own - 1] ?? -Infinity);
    return isWetAfter(own)
      ? { side: 1, water: ahead, land: behind, isLake }
      : { side: -1, water: behind, land: ahead, isLake };
  }
}

/**
 * How far along a straight way it crosses an edge, from just above 0 up to 1, or 0
 * if it doesn't. Negative if that is one turn less around what the edge surrounds.
 */
function getCrossing({ ax, ay, bx, by, way }: Edge, x: number, y: number, dx: number, dy: number): number {
  const isLeft = dx * (ay - y) - dy * (ax - x) >= 0;
  if (isLeft === (dx * (by - y) - dy * (bx - x) >= 0)) return 0;
  const at = ((ax - x) * (by - ay) - (ay - y) * (bx - ax)) / (dx * (by - ay) - dy * (bx - ax));
  if (!(at > 0 && at <= 1)) return 0;
  return isLeft === way > 0 ? -at : at;
}

/** Count an edge that is crossed going east. */
const addTurn = (turns: number[], { ay, by, kind, way }: Edge): void => { turns[kind] += by > ay ? way : -way; };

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
  const built: PolygonFeature[] = [];
  const streams: ParsedFeature[] = [];
  for (const feature of features) {
    if (isPolygon(feature)) {
      if (isBuiltOnWater(feature)) built.push(feature);
      if (!isOpenWater(feature)) continue;
      const kind = getWaterColor(feature.properties) === LAKE_COLOR ? LAKE : WATER;
      eachRing(feature, (ring, isReversed) => outlines.add(ring, isReversed, kind, bounds));
    } else if (feature.layer === 'water' && isLine(feature) && !isBuriedWater(feature.properties)) {
      if ((getWaterLineWidth(feature.properties) ?? 0) >= thinnest) streams.push(feature);
    }
  }
  if (streams.length === 0 && outlines.edges.length === 0) return;
  for (const feature of built) eachRing(feature, (ring, isReversed) => outlines.add(ring, isReversed, BUILT, bounds));

  const metersPerPixel = getMetersPerPixel(bounds, size);
  for (const { type, coordinates, properties } of streams) {
    const lines = type === 'LineString' ? [coordinates as number[][]] : coordinates as number[][][];
    const width = getWaterLineWidth(properties)!;
    for (const line of lines) addLineDistance(field, SHORE_CHANNEL, line, width / metersPerPixel, bounds, size);
  }

  outlines.finish();
  const distances = new Uint8Array(size * size);
  const ridges: Ridge[] = [];
  for (const edge of outlines.edges) addShoreDistance(distances, size, edge, outlines, ridges);
  fillWater(field, distances, size, outlines);
  // Land comes last, since there is mostly less of it between two pieces of water.
  for (const isWater of [true, false]) {
    const same = ridges.filter(ridge => ridge.isWater === isWater);
    const nearby = groupByPixel(same);
    for (const ridge of same) drawRidge(field, size, ridge, nearby);
  }
}

/** The middle of a piece of narrow water or land */
interface Ridge {
  ax: number; ay: number; bx: number; by: number;
  isWater: boolean;
  isLake: boolean;
}

/** Note how close the pixels around an edge are to it, as far as it is a shore. */
function addShoreDistance(
  distances: Uint8Array, size: number, edge: Edge, outlines: Outlines, ridges: Ridge[]
): void {
  const { ax, ay, bx, by } = edge;
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy);
  const nx = -dy / length;
  const ny = dx / length;
  const skipped: Skipped = { ahead: 0, behind: 0, isInWater: false };

  const addPiece = (from: number, to: number): void => {
    const x = ax + dx * ((from + to) / 2);
    const y = ay + dy * ((from + to) / 2);
    if (Math.min(x, y) <= 1 - MARGIN || Math.max(x, y) >= size + MARGIN - 1) return;
    const shore = outlines.getShore(x, y, nx, ny, skipped);
    const isNarrow = shore ? Math.min(shore.water, shore.land) < MIN_WIDTH : Math.max(skipped.ahead, skipped.behind) > SAME;
    if (isNarrow && (to - from) * length > NARROW_PIECE * 1.01) {
      const parts = Math.ceil(((to - from) * length) / NARROW_PIECE);
      for (let i = 0; i < parts; i++) addPiece(from + ((to - from) * i) / parts, from + ((to - from) * (i + 1)) / parts);
      return;
    }
    const [px, py, qx, qy] = [ax + dx * from, ay + dy * from, ax + dx * to, ay + dy * to];
    if (!shore) {
      if (isNarrow) leaveOut(outlines, size, px, py, qx, qy, nx, ny, skipped);
      return;
    }
    addPieceDistance(
      distances, size, px, py, qx, qy, shore.side,
      // What is beyond the other side of something narrow is closer to that side.
      Math.min(REACH, shore.water + 0.5), Math.min(ROAD_FIELD_OUTSIDE, shore.land + 0.5)
    );
    if (!isNarrow) return;
    for (const isWater of [true, false]) {
      const width = isWater ? shore.water : shore.land;
      if (width >= MIN_WIDTH) continue;
      const shift = (width / 2) * (isWater ? shore.side : -shore.side);
      ridges.push({
        ax: px + nx * shift, ay: py + ny * shift, bx: qx + nx * shift, by: qy + ny * shift,
        isWater, isLake: shore.isLake,
      });
    }
  };
  const pieces = Math.ceil(length / PIECE);
  for (let i = 0; i < pieces; i++) addPiece(i / pieces, (i + 1) / pieces);
}

/** Mark the pixels between an edge and the other side of something too narrow to draw. */
function leaveOut(
  { leftOut }: Outlines, size: number,
  ax: number, ay: number, bx: number, by: number,
  nx: number, ny: number, { ahead, behind, isInWater }: Skipped
): void {
  const width = Math.max(ahead, behind);
  const length = Math.hypot(bx - ax, by - ay);
  const range = (a: number, b: number): [number, number] =>
    [Math.max(0, Math.ceil(Math.min(a, b) - width)), Math.min(size - 1, Math.floor(Math.max(a, b) + width))];
  const [minX, maxX] = range(ax, bx);
  const [minY, maxY] = range(ay, by);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const across = (x - ax) * nx + (y - ay) * ny;
      const along = (x - ax) * ny - (y - ay) * nx;
      if (along >= 0 && along <= length && across >= -behind && across <= ahead) leftOut.set(y * size + x, isInWater);
    }
  }
}

const getPixelKey = (x: number, y: number): number => Math.floor(y) * 4096 + Math.floor(x);

/** Ridges by the pixels that they come within JOINT of */
function groupByPixel(ridges: readonly Ridge[]): Map<number, Ridge[]> {
  const nearby = new Map<number, Ridge[]>();
  for (const ridge of ridges) {
    const { ax, ay, bx, by } = ridge;
    for (let y = Math.floor(Math.min(ay, by) - JOINT); y <= Math.max(ay, by) + JOINT; y++) {
      for (let x = Math.floor(Math.min(ax, bx) - JOINT); x <= Math.max(ax, bx) + JOINT; x++) {
        const key = getPixelKey(x, y);
        const list = nearby.get(key);
        if (list) list.push(ridge);
        else nearby.set(key, [ridge]);
      }
    }
  }
  return nearby;
}

/**
 * How far the ridges that meet the end of this one at b go on past it, or to a side.
 * What closes off the end of a ditch also goes a little to the side.
 */
function getRest({ ax, ay, bx, by }: Ridge, nearby: ReadonlyMap<number, Ridge[]>): number {
  const length = Math.hypot(bx - ax, by - ay);
  let most = 0;
  for (const other of nearby.get(getPixelKey(bx, by)) ?? []) {
    const dx = other.bx - other.ax;
    const dy = other.by - other.ay;
    const t = Math.max(0, Math.min(1, ((bx - other.ax) * dx + (by - other.ay) * dy) / (dx * dx + dy * dy)));
    if (Math.hypot(other.ax + t * dx - bx, other.ay + t * dy - by) > JOINT) continue;
    for (const [x, y] of [[other.ax, other.ay], [other.bx, other.by]]) {
      const past = ((x - bx) * (bx - ax) + (y - by) * (by - ay)) / length;
      const aside = Math.abs((x - bx) * (by - ay) - (y - by) * (bx - ax)) / length;
      most = Math.max(most, past, aside - 0.8);
    }
  }
  return most;
}

/**
 * Raise or lower the field along narrow water or land, so that it is MIN_WIDTH wide.
 * Its ends are round where it goes on, so that bends have no gaps, and flat elsewhere.
 */
function drawRidge(field: Uint8Array, size: number, ridge: Ridge, nearby: ReadonlyMap<number, Ridge[]>): void {
  const { ax, ay, bx, by, isWater, isLake } = ridge;
  // Where the rest is short, the ridge may be a bit longer than it. A round end is MIN_HALF_WIDTH long.
  const afterEnd = 0.05 + 3 * getRest(ridge, nearby);
  const beforeStart = 0.05 + 3 * getRest({ ...ridge, ax: bx, ay: by, bx: ax, by: ay }, nearby);
  // Rounded off like narrow roads
  const rounding = getRounding(MIN_HALF_WIDTH) ** 2;
  const height = Math.sqrt(MIN_HALF_WIDTH ** 2 + rounding);
  const reach = ROAD_FIELD_OUTSIDE;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const length = Math.sqrt(lengthSquared);
  const maxX = Math.min(size - 1, Math.floor(Math.max(ax, bx) + reach));
  const maxY = Math.min(size - 1, Math.floor(Math.max(ay, by) + reach));
  for (let y = Math.max(0, Math.ceil(Math.min(ay, by) - reach)); y <= maxY; y++) {
    for (let x = Math.max(0, Math.ceil(Math.min(ax, bx) - reach)); x <= maxX; x++) {
      const along = ((x - ax) * dx + (y - ay) * dy) / lengthSquared;
      if (-along * length > beforeStart || (along - 1) * length > afterEnd) continue;
      const t = Math.max(0, Math.min(1, along));
      const ox = x - ax - t * dx;
      const oy = y - ay - t * dy;
      const inside = (height - Math.sqrt(ox * ox + oy * oy + rounding)) * SCALE;
      const index = (y * size + x) * ROAD_FIELD_CHANNELS;
      const value = field[index + SHORE_CHANNEL];
      if (!isWater) {
        field[index + SHORE_CHANNEL] = Math.min(value, EDGE_BYTE - inside);
      } else if (EDGE_BYTE + inside > value) {
        field[index + SHORE_CHANNEL] = EDGE_BYTE + inside;
      }
      const isBare = field[index] < TONE_BYTE && field[index + PATH_CHANNEL] < TONE_BYTE;
      if (isWater && isLake && isBare && inside > -SCALE) field[index + 1] = LAKE_TONE * 255;
    }
  }
}

/**
 * Closeness counts down from 255 at the shore to 0 at REACH. It is noted up to
 * `inWater` and `onLand` pixels away. Water is on the side of the normal, or on the
 * other one if `side` is -1.
 */
function addPieceDistance(
  distances: Uint8Array, size: number,
  ax: number, ay: number, bx: number, by: number,
  side: number, inWater: number, onLand: number
): void {
  const reach = Math.max(inWater, onLand);
  const minX = Math.max(0, Math.ceil(Math.min(ax, bx) - reach));
  const maxX = Math.min(size - 1, Math.floor(Math.max(ax, bx) + reach));
  const minY = Math.max(0, Math.ceil(Math.min(ay, by) - reach));
  const maxY = Math.min(size - 1, Math.floor(Math.max(ay, by) + reach));
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const length = Math.sqrt(lengthSquared);
  // Along a row, the way to where the line through the edge is as far as it matters.
  const toWater = Math.abs(dy) > 1e-6 ? (-side * inWater * length) / dy : 0;
  const toLand = Math.abs(dy) > 1e-6 ? (side * onLand * length) / dy : 0;
  for (let y = minY; y <= maxY; y++) {
    let from = minX;
    let to = maxX;
    if (toWater !== 0) {
      const middle = ax + ((y - ay) / dy) * dx;
      from = Math.max(from, Math.ceil(middle + Math.min(toWater, toLand)));
      to = Math.min(to, Math.floor(middle + Math.max(toWater, toLand)));
    }
    for (let x = from; x <= to; x++) {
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
    let isLake = false;
    for (let x = 0; x < size;) {
      for (; next < crossings.length && crossings[next].x <= x; next++) addTurn(turns, crossings[next].edge);
      const end = next < crossings.length ? Math.min(size, Math.ceil(crossings[next].x)) : size;
      const isWater = isWet(turns);
      // A gap that is left out gets the color of the water before it.
      if (isWater) isLake = turns[LAKE] !== 0;
      fillRow(
        field, distances, outlines.leftOut, y * size + x, y * size + end,
        isWater, isLake, turns[BUILT] !== 0
      );
      x = end;
    }
  }
}

/** Fill pixels in a row that are all in the same outlines. */
function fillRow(
  field: Uint8Array, distances: Uint8Array, leftOut: ReadonlyMap<number, boolean>,
  start: number, end: number,
  isInWater: boolean, isLake: boolean, isBuilt: boolean
): void {
  const isAnyLeftOut = leftOut.size > 0;
  const canSkip = !isInWater && !isBuilt && !isAnyLeftOut;
  const color = isLake ? LAKE_TONE * 255 : 0;
  for (let pixel = start; pixel < end; pixel++) {
    const closeness = distances[pixel];
    // Most of a tile is land far from any water.
    if (canSkip && closeness === 0) continue;
    const isWater = isAnyLeftOut ? leftOut.get(pixel) ?? isInWater : isInWater;
    const index = pixel * ROAD_FIELD_CHANNELS;
    const value = isWater ? Math.min(255, EDGE_BYTE + 255 - closeness) : Math.max(0, EDGE_BYTE - 255 + closeness);
    // Streams are there already, and stop at what is built on them.
    if ((isBuilt && !isWater) || value > field[index + SHORE_CHANNEL]) field[index + SHORE_CHANNEL] = value;
    const isBare = field[index] < TONE_BYTE && field[index + PATH_CHANNEL] < TONE_BYTE;
    if (isBare && isWater) field[index + 1] = color;
  }
}
