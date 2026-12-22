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
const MIN_HALF_WIDTH = 0.6;

/**
 * The middle of a line is a sharp ridge that falls between texture pixels, so the
 * edges of a narrow line look wavy. Rounded off this much, in pixels, they don't.
 */
const getRounding = (halfWidth: number): number => Math.max(0, 1 - halfWidth / 2);

export const EDGE_BYTE = (ROAD_FIELD_OUTSIDE / ROAD_FIELD_SPAN) * 255;

/** What counts as a narrow gap between lines: half a pixel outside to one inside. */
const GAP_BYTE_MIN = ((ROAD_FIELD_OUTSIDE - 0.5) / ROAD_FIELD_SPAN) * 255;
const GAP_BYTE_MAX = ((ROAD_FIELD_OUTSIDE + 1) / ROAD_FIELD_SPAN) * 255;

/**
 * A line stops short of one of another color. Otherwise the two colors blend
 * from pixel to pixel along the edge, and it looks jagged. Taxiways still join runways.
 */
const getDifferentTone = (channel: number): number => (channel === PATH_CHANNEL ? 40 : 60);

/** Up to a pixel outside a road, its tone still blends into the edge. */
export const TONE_BYTE = ((ROAD_FIELD_OUTSIDE - 1) / ROAD_FIELD_SPAN) * 255;

/** Ground size of one texture pixel in meters. */
export function getMetersPerPixel(bounds: TileBounds, size: number): number {
  const middle = ((bounds.north + bounds.south) / 2) * (Math.PI / 180);
  return ((bounds.east - bounds.west) * 111320 * Math.cos(middle)) / size;
}

/** Raise the field around one straight piece of road. */
function drawPiece(
  field: Uint8Array,
  size: number,
  ax: number, ay: number, bx: number, by: number,
  halfWidth: number,
  channel: number,
  tone: number | null
): void {
  const differentTone = getDifferentTone(channel);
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
      const index = (y * size + x) * ROAD_FIELD_CHANNELS;
      const previous = field[index + channel];
      if (value <= previous) continue;
      if (tone !== null && previous > TONE_BYTE
        && Math.abs(field[index + TONE_CHANNEL] - tone) > differentTone) continue;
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
  for (const road of [...sorted.filter(isPath), ...sorted.filter(road => !isPath(road))]) {
    for (const line of road.lines) {
      addLineDistance(
        field, isPath(road) ? PATH_CHANNEL : ROAD_CHANNEL, line, road.width / metersPerPixel, bounds, size,
        Math.round(road.tone * 255));
    }
  }
  if (sorted.length > 1) {
    fillGaps(field, ROAD_CHANNEL, size);
    fillGaps(field, PATH_CHANNEL, size);
  }
  return field;
}

/**
 * Close gaps about a pixel wide between lines side by side. Too narrow to store,
 * they would show as a row of holes. Only raises pixels lower than those on both
 * sides, so it leaves single lines alone.
 */
function fillGaps(field: Uint8Array, channel: number, size: number): void {
  const row = size * ROAD_FIELD_CHANNELS;
  const toTone = TONE_CHANNEL - channel;
  const differentTone = getDifferentTone(channel);
  const source = field.slice();
  for (let y = 1; y < size - 1; y++) {
    const end = (y + 1) * row - ROAD_FIELD_CHANNELS + channel;
    for (let i = y * row + ROAD_FIELD_CHANNELS + channel; i < end; i += ROAD_FIELD_CHANNELS) {
      const value = source[i];
      if (value < GAP_BYTE_MIN || value > GAP_BYTE_MAX) continue;
      let filled = value;
      for (const step of [ROAD_FIELD_CHANNELS, row - ROAD_FIELD_CHANNELS, row, row + ROAD_FIELD_CHANNELS]) {
        const lower = Math.min(source[i - step], source[i + step]);
        if (lower <= filled) continue;
        if (Math.abs(source[i - step + toTone] - source[i + step + toTone]) < differentTone) filled = lower;
      }
      field[i] = filled;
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
  tone: number | null = null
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
      Math.max(MIN_HALF_WIDTH, widthPixels / 2), channel, tone
    );
  }
}
