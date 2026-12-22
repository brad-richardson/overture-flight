/**
 * Roads stored as distance to their edge instead of as painted pixels.
 *
 * A painted road blurs as soon as one texture pixel covers several screen
 * pixels. A distance blends smoothly between texture pixels, so the shader can
 * find the exact edge at any zoom, even from a small texture.
 */

import type { TileBounds } from './types.js';
import type { RoadLine } from './road-style.js';

/**
 * Four bytes per pixel. The first is the distance to the road edge in texture
 * pixels, from ROAD_FIELD_OUTSIDE outside to ROAD_FIELD_SPAN minus that inside.
 * The second is the position on ROAD_RAMP. The third is like the first, but for
 * pale paths: in one channel, those would blend with asphalt from pixel to pixel
 * and make the road edge look jagged. The last is the same for water. Where there
 * is no road or path, the second byte tells lakes from other water.
 */
export const ROAD_FIELD_CHANNELS = 4;
const ROAD_CHANNEL = 0;
const TONE_CHANNEL = 1;
export const PATH_CHANNEL = 2;
export const SHORE_CHANNEL = 3;
/** Tones above this are paths. */
const PATH_TONE = 0.6;
/** What lakes have for a tone. At the end of the scale, so nothing blends into it on the way to another. */
export const LAKE_TONE = 1;
export const ROAD_FIELD_OUTSIDE = 2.5;
export const ROAD_FIELD_SPAN = 8;

/** Narrower lines would break up into dashes between texture pixels. */
export const MIN_HALF_WIDTH = 0.6;

/**
 * The middle of a line is a sharp ridge that falls between texture pixels, so the
 * edges of a narrow line look wavy. Rounded off this much, in pixels, they don't.
 */
export const getRounding = (halfWidth: number): number => Math.max(0, 1 - halfWidth / 2);

export const EDGE_BYTE = (ROAD_FIELD_OUTSIDE / ROAD_FIELD_SPAN) * 255;

/** Gaps between lines side by side are kept from this many pixels on, and closed below. */
const MIN_GAP = 0.6;
/** Below this, the middle of a gap can fall between texture pixels, so it is made this deep in all. */
const WIDE_GAP = 2;
/** Lines beside a gap get no lower than just outside their edge, or narrow ones would break up. */
const GAP_FLOOR_BYTE = ((ROAD_FIELD_OUTSIDE - 0.15) / ROAD_FIELD_SPAN) * 255;

/**
 * Lines side by side that differ more than this in tone always keep a gap. Otherwise
 * the two colors blend from pixel to pixel along the edge, and it looks jagged.
 */
const getDifferentTone = (channel: number): number => (channel === PATH_CHANNEL ? 40 : 60);

/** Up to a pixel outside a road, its tone still blends into the edge. */
export const TONE_BYTE = ((ROAD_FIELD_OUTSIDE - 1) / ROAD_FIELD_SPAN) * 255;

/** Ground size of one texture pixel in meters. */
export function getMetersPerPixel(bounds: TileBounds, size: number): number {
  const middle = ((bounds.north + bounds.south) / 2) * (Math.PI / 180);
  return ((bounds.east - bounds.west) * 111320 * Math.cos(middle)) / size;
}

/** For lines side by side: what else is near a pixel, besides the line it is closest to. */
class Neighbors {
  /** Which way the closest line is, as a vector of length 127. */
  readonly toward: Int8Array;
  /** The same distance as in the field, to the closest line on the other side. */
  readonly across: Uint8Array;

  private static last: Neighbors | null = null;

  private constructor(size: number) {
    this.toward = new Int8Array(size * size * 2);
    this.across = new Uint8Array(size * size);
  }

  /** An empty one. All tiles take turns with the same memory. */
  static getEmpty(size: number): Neighbors {
    const { last } = Neighbors;
    if (last?.across.length === size * size) {
      last.toward.fill(0);
      last.across.fill(0);
      return last;
    }
    return (Neighbors.last = new Neighbors(size));
  }
}

/** Raise the field around one straight piece of road. */
function drawPiece(
  field: Uint8Array,
  size: number,
  ax: number, ay: number, bx: number, by: number,
  halfWidth: number,
  channel: number,
  tone: number | null,
  neighbors: Neighbors | null
): void {
  const rounding = getRounding(halfWidth) ** 2;
  const height = Math.sqrt(halfWidth * halfWidth + rounding) + ROAD_FIELD_OUTSIDE;
  const reach = Math.sqrt(height * height - rounding);
  const minY = Math.max(0, Math.ceil(Math.min(ay, by) - reach));
  const maxY = Math.min(size - 1, Math.floor(Math.max(ay, by) + reach));
  const left = Math.min(ax, bx) - reach;
  const right = Math.max(ax, bx) + reach;
  if (minY > maxY || right < 0 || left > size - 1) return;

  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  // Along a row, only this far either side of the line can be within reach.
  const slant = Math.abs(dy) > 1e-6
    ? reach * Math.sqrt(lengthSquared) / Math.abs(dy)
    : Infinity;
  const scale = 255 / ROAD_FIELD_SPAN;

  for (let y = minY; y <= maxY; y++) {
    let from = left;
    let to = right;
    if (slant !== Infinity) {
      const middle = ax + ((y - ay) / dy) * dx;
      from = Math.max(from, middle - slant);
      to = Math.min(to, middle + slant);
    }
    const minX = Math.max(0, Math.ceil(from));
    const maxX = Math.min(size - 1, Math.floor(to));
    for (let x = minX; x <= maxX; x++) {
      const px = x - ax;
      const py = y - ay;
      const t = lengthSquared > 0
        ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared))
        : 0;
      const ox = px - t * dx;
      const oy = py - t * dy;
      const value = (height - Math.sqrt(ox * ox + oy * oy + rounding)) * scale;
      const pixel = y * size + x;
      const index = pixel * ROAD_FIELD_CHANNELS;
      const previous = field[index + channel];
      if (neighbors) {
        const { toward, across } = neighbors;
        const length = Math.sqrt(ox * ox + oy * oy) + 1e-6;
        const isAcross = previous > 0
          && (toward[pixel * 2] * ox + toward[pixel * 2 + 1] * oy) / length < -127 * 0.6;
        if (value <= previous) {
          if (isAcross && value > across[pixel]) across[pixel] = value;
          continue;
        }
        if (isAcross) across[pixel] = previous;
        toward[pixel * 2] = (ox / length) * 127;
        toward[pixel * 2 + 1] = (oy / length) * 127;
      }
      if (value <= previous) continue;
      field[index + channel] = Math.min(255, Math.round(value));
      // Roads come most important first, so a crossing keeps the bigger one.
      if (tone === null || previous >= EDGE_BYTE) continue;
      if (channel === ROAD_CHANNEL && value < TONE_BYTE && field[index + PATH_CHANNEL] > 0) continue;
      field[index + TONE_CHANNEL] = tone;
    }
  }
}

/** Build the field for a tile. Row 0 is north, like the painted ground. */
export function buildRoadField(
  roads: readonly RoadLine[],
  bounds: TileBounds,
  size: number
): Uint8Array<ArrayBuffer> {
  const field = new Uint8Array(size * size * ROAD_FIELD_CHANNELS);
  const metersPerPixel = getMetersPerPixel(bounds, size);
  const isPath = ({ tone }: RoadLine): boolean => tone > PATH_TONE;
  const sorted = [...roads].sort((a, b) => b.priority - a.priority);

  // Roads lie on top of paths, so they come last and have the last word on the tone.
  for (const channel of [PATH_CHANNEL, ROAD_CHANNEL]) {
    const lines = sorted.filter(road => isPath(road) === (channel === PATH_CHANNEL));
    if (lines.length === 0) continue;
    const neighbors = Neighbors.getEmpty(size);
    for (const road of lines) {
      for (const line of road.lines) {
        addLineDistance(
          field, channel, line, road.width / metersPerPixel, bounds, size, Math.round(road.tone * 255), neighbors);
      }
    }
    sharpenGaps(field, channel, size, neighbors);
  }
  return field;
}

/**
 * Gaps between lines side by side are hard to store: where they fall between
 * pixels they vanish, and look like a row of holes. How wide a gap is doesn't
 * depend on the pixels, so either deepen all of it or close all of it.
 */
function sharpenGaps(field: Uint8Array, channel: number, size: number, { toward, across }: Neighbors): void {
  const pixelBytes = 255 / ROAD_FIELD_SPAN;
  const differentTone = getDifferentTone(channel);
  for (let pixel = 0; pixel < across.length; pixel++) {
    const other = across[pixel];
    if (other === 0) continue;
    const index = pixel * ROAD_FIELD_CHANNELS;
    const value = field[index + channel];
    const gap = (2 * EDGE_BYTE - value - other) / pixelBytes;
    // 1 in the middle of the gap, 0 from half a pixel on
    const middle = 1 - Math.abs(value - other) / pixelBytes;
    if (middle <= 0) continue;
    const step = Math.round(toward[pixel * 2] / 127) + Math.round(toward[pixel * 2 + 1] / 127) * size;
    const toneAt = (at: number): number => field[at * ROAD_FIELD_CHANNELS + TONE_CHANNEL] ?? 0;
    const isSameTone = Math.abs(toneAt(pixel + step) - toneAt(pixel - step)) <= differentTone;
    if (gap >= MIN_GAP || !isSameTone) {
      const depth = Math.max(0, WIDE_GAP - gap) * middle * pixelBytes;
      field[index + channel] = Math.max(0, value - depth, Math.min(value, GAP_FLOOR_BYTE));
    } else {
      field[index + channel] = Math.max(value, EDGE_BYTE + 0.3 * pixelBytes);
    }
  }
}

/** Raise one channel of the field along a line. */
export function addLineDistance(
  field: Uint8Array,
  channel: number,
  line: readonly number[][],
  widthPixels: number,
  bounds: TileBounds,
  size: number,
  tone: number | null = null,
  neighbors: Neighbors | null = null
): void {
  const scaleX = size / (bounds.east - bounds.west);
  const scaleY = size / (bounds.north - bounds.south);
  for (let i = 1; i < line.length; i++) {
    // Pixel centers sit half a pixel in from the tile edge.
    drawPiece(
      field, size,
      (line[i - 1][0] - bounds.west) * scaleX - 0.5,
      (bounds.north - line[i - 1][1]) * scaleY - 0.5,
      (line[i][0] - bounds.west) * scaleX - 0.5,
      (bounds.north - line[i][1]) * scaleY - 0.5,
      Math.max(MIN_HALF_WIDTH, widthPixels / 2), channel, tone, neighbors
    );
  }
}
