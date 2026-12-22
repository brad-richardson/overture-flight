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
 * Two bytes per pixel. The first is the distance to the road edge in texture
 * pixels, from ROAD_FIELD_OUTSIDE outside to ROAD_FIELD_SPAN minus that inside.
 * The second is the position on ROAD_RAMP.
 */
export const ROAD_FIELD_CHANNELS = 2;
export const ROAD_FIELD_OUTSIDE = 2.5;
export const ROAD_FIELD_SPAN = 8;

/** Narrower lines would break up into dashes between texture pixels. */
const MIN_HALF_WIDTH = 0.6;

const EDGE_BYTE = (ROAD_FIELD_OUTSIDE / ROAD_FIELD_SPAN) * 255;

/**
 * A pale path running into dark asphalt stops this short of it. Otherwise the
 * two colors blend from pixel to pixel along the road and its edge looks jagged.
 */
const PATH_GAP_BYTE = ((ROAD_FIELD_OUTSIDE - 1) / ROAD_FIELD_SPAN) * 255;
const DIFFERENT_TONE = 60;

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
  tone: number
): void {
  const reach = halfWidth + ROAD_FIELD_OUTSIDE;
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
      const value = (reach - Math.sqrt(ox * ox + oy * oy)) * scale;
      const index = (y * size + x) * ROAD_FIELD_CHANNELS;
      const previous = field[index];
      if (value <= previous) continue;
      if (previous > PATH_GAP_BYTE && Math.abs(field[index + 1] - tone) > DIFFERENT_TONE) continue;
      field[index] = Math.min(255, Math.round(value));
      // Roads come most important first, so a crossing keeps the bigger one.
      if (previous < EDGE_BYTE) field[index + 1] = tone;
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
  const scaleX = size / (bounds.east - bounds.west);
  const scaleY = size / (bounds.north - bounds.south);

  for (const road of [...roads].sort((a, b) => b.priority - a.priority)) {
    const halfWidth = Math.max(MIN_HALF_WIDTH, road.width / 2 / metersPerPixel);
    const tone = Math.round(road.tone * 255);
    for (const line of road.lines) {
      for (let i = 1; i < line.length; i++) {
        // Pixel centers sit half a pixel in from the tile edge.
        drawPiece(
          field, size,
          (line[i - 1][0] - bounds.west) * scaleX - 0.5,
          (bounds.north - line[i - 1][1]) * scaleY - 0.5,
          (line[i][0] - bounds.west) * scaleX - 0.5,
          (bounds.north - line[i][1]) * scaleY - 0.5,
          halfWidth, tone
        );
      }
    }
  }
  return field;
}
