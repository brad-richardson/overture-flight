import { FACADES, FACADE_CELL } from './facade-layout.js';

/**
 * Smaller copies of the facade texture for buildings further away.
 *
 * Copies made by the graphics card keep a window grid at full contrast until
 * windows are thinner than a pixel. The grid then beats against the screen's own
 * pixels, and walls ripple as the plane moves. These copies are blurred a
 * little, so a grid loses contrast as its windows shrink and is gone at two
 * pixels per window, which leaves the wall in its average color.
 */

export interface MipLevel {
  data: Uint8Array;
  width: number;
  height: number;
}

/** Rows of cells that belong together. Blurring across them would mix styles. */
interface RowBlock {
  row: number;
  rows: number;
}

const TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const SRGB_STEPS = 4096;
const TO_SRGB = new Uint8Array(SRGB_STEPS + 1);
for (let i = 0; i <= SRGB_STEPS; i++) {
  const c = i / SRGB_STEPS;
  TO_SRGB[i] = Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
}

/**
 * How much of each neighbouring texel to blend in, by window size in texels.
 * 0.25 removes a grid of two texels per window and halves one of four. More blur
 * at 4 calms distant walls further, but windows still worth seeing wash out.
 */
const SOFTNESS = new Map([[16, 0.1], [8, 0.25], [4, 0.17], [2, 0.25]]);

/** The facade styles, and the unused rows between them, from the bottom up. */
function facadeBlocks(rows: number): RowBlock[] {
  const blocks: RowBlock[] = [];
  let next = 0;
  for (const { row, floors } of Object.values(FACADES).sort((a, b) => a.row - b.row)) {
    if (row > next) blocks.push({ row: next, rows: row - next });
    blocks.push({ row, rows: floors });
    next = row + floors;
  }
  if (next < rows) blocks.push({ row: next, rows: rows - next });
  return blocks;
}

/** Average each 2x2 square of pixels, in linear light so colors don't shift. */
function halve(from: Float32Array, width: number, height: number): Float32Array {
  const w = width >> 1;
  const h = height >> 1;
  const to = new Float32Array(w * h * 3);
  const stride = width * 3;
  let o = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = y * 2 * stride + x * 6;
      for (let k = a; k < a + 3; k++) {
        to[o++] = (from[k] + from[k + 3] + from[k + stride] + from[k + stride + 3]) / 4;
      }
    }
  }
  return to;
}

/** The same for the full-size texture, straight from its sRGB bytes to save memory. */
function halveBytes(from: Uint8Array, width: number, height: number): Float32Array {
  const w = width >> 1;
  const h = height >> 1;
  const to = new Float32Array(w * h * 3);
  const stride = width * 4;
  let o = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = y * 2 * stride + x * 8;
      for (let k = a; k < a + 3; k++) {
        to[o++] = (
          TO_LINEAR[from[k]] + TO_LINEAR[from[k + 4]] +
          TO_LINEAR[from[k + stride]] + TO_LINEAR[from[k + stride + 4]]
        ) / 4;
      }
    }
  }
  return to;
}

/** Blur both ways, by one texel. Bays wrap around sideways, and styles never mix. */
function soften(
  from: Float32Array,
  width: number,
  cell: number,
  blocks: RowBlock[],
  side: number
): Float32Array {
  const middle = 1 - 2 * side;
  const across = new Float32Array(from.length);
  const stride = width * 3;
  for (let start = 0; start < from.length; start += stride) {
    for (let x = 0; x < stride; x++) {
      const before = from[start + ((x + stride - 3) % stride)];
      const after = from[start + ((x + 3) % stride)];
      across[start + x] = (before + after) * side + from[start + x] * middle;
    }
  }
  const to = new Float32Array(from.length);
  for (const { row, rows } of blocks) {
    const first = row * cell;
    const last = (row + rows) * cell - 1;
    for (let y = first; y <= last; y++) {
      const here = y * stride;
      const below = Math.max(first, y - 1) * stride;
      const above = Math.min(last, y + 1) * stride;
      for (let x = 0; x < stride; x++) {
        to[here + x] = (across[below + x] + across[above + x]) * side + across[here + x] * middle;
      }
    }
  }
  return to;
}

/** One color per style, for walls where a whole window is a pixel or less. */
function flatten(from: Float32Array, width: number, blocks: RowBlock[]): Float32Array {
  const to = new Float32Array(from.length);
  for (const { row, rows } of blocks) {
    const start = row * width * 3;
    const end = (row + rows) * width * 3;
    for (let k = 0; k < 3; k++) {
      let sum = 0;
      for (let i = start + k; i < end; i += 3) sum += from[i];
      const mean = sum / (rows * width);
      for (let i = start + k; i < end; i += 3) to[i] = mean;
    }
  }
  return to;
}

function toBytes(from: Float32Array): Uint8Array {
  const to = new Uint8Array((from.length / 3) * 4);
  for (let i = 0, o = 0; i < from.length; i += 3, o += 4) {
    to[o] = TO_SRGB[(from[i] * SRGB_STEPS + 0.5) | 0];
    to[o + 1] = TO_SRGB[(from[i + 1] * SRGB_STEPS + 0.5) | 0];
    to[o + 2] = TO_SRGB[(from[i + 2] * SRGB_STEPS + 0.5) | 0];
    to[o + 3] = 255;
  }
  return to;
}

/**
 * Every level of the facade texture, from full size down to one texel per window.
 * `data` is opaque sRGB with the bottom row first, and becomes the first level.
 */
export function buildFacadeMips(data: Uint8Array, width: number, height: number): MipLevel[] {
  const levels: MipLevel[] = [{ data, width, height }];
  const blocks = facadeBlocks(height / FACADE_CELL);

  let light = halveBytes(data, width, height);
  let w = width >> 1;
  let h = height >> 1;
  for (let cell = FACADE_CELL >> 1; cell >= 1; cell >>= 1) {
    const side = SOFTNESS.get(cell);
    const level = side === undefined ? flatten(light, w, blocks) : soften(light, w, cell, blocks, side);
    levels.push({ data: toBytes(level), width: w, height: h });
    light = halve(light, w, h);
    w >>= 1;
    h >>= 1;
  }
  return levels;
}
