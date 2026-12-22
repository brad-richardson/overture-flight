/** Paints the textures that are drawn by code, once, so the page doesn't have to stop for it. */

import { FACADE_HEIGHT, FACADE_WIDTH } from '../facade-layout.js';
import { paintFacades, type FacadePainting } from '../facade-painting.js';
import { createDetailPixels } from '../ground-texture/ground-detail.js';

export interface PaintedTextures {
  facades: FacadePainting;
  groundDetail: Uint8Array<ArrayBuffer>;
}

const context = new OffscreenCanvas(FACADE_WIDTH, FACADE_HEIGHT).getContext('2d', { willReadFrequently: true })!;
const painted: PaintedTextures = { facades: paintFacades(context), groundDetail: createDetailPixels() };
// The full-size level shares its pixels with the texture, and may be handed over only once.
const buffers = new Set([painted.facades.pixels, painted.groundDetail, ...painted.facades.mips.map(mip => mip.data)]
  .map(pixels => pixels.buffer as ArrayBuffer));
self.postMessage(painted, { transfer: [...buffers] });
