/**
 * The small repeating pattern that adds detail to the painted ground.
 *
 * NOTE: used by a worker, so this must not import Three.js.
 */

export const DETAIL_SIZE = 256;

/** Repeating smooth noise with `cells` bumps across, from 0 to 1. */
function smoothNoise(cells: number, random: () => number): (x: number, y: number) => number {
  const values = Float32Array.from({ length: cells * cells }, random);
  const at = (x: number, y: number): number => values[(y % cells) * cells + (x % cells)];
  const ease = (t: number): number => t * t * (3 - 2 * t);
  return (u, v) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = ease(x - x0);
    const ty = ease(y - y0);
    const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
    const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
    return top + (bottom - top) * ty;
  };
}

/** Repeating round bumps like treetops, lit from one side: 0 is shade, 1 is sunlit. */
function treetops(cells: number, random: () => number): (x: number, y: number) => number {
  const points = Float32Array.from({ length: cells * cells * 3 }, random);
  return (u, v) => {
    const x = u * cells;
    const y = v * cells;
    let best = 0;
    let light = 0;
    for (let cy = Math.floor(y) - 1; cy <= Math.floor(y) + 1; cy++) {
      for (let cx = Math.floor(x) - 1; cx <= Math.floor(x) + 1; cx++) {
        const index = (((cy + cells) % cells) * cells + ((cx + cells) % cells)) * 3;
        const dx = x - (cx + points[index]);
        const dy = y - (cy + points[index + 1]);
        const radius = 0.65 + 0.45 * points[index + 2];
        const bump = 1 - (dx * dx + dy * dy) / (radius * radius);
        if (bump <= best) continue;
        best = bump;
        light = Math.min(1, Math.sqrt(bump) * 0.65 + 0.2 + (0.45 * (dx * 0.77 + dy * 0.64)) / radius);
      }
    }
    return Math.max(0, light * Math.min(1, best * 6));
  };
}

/** Channels: soft patches, treetops, ripple slope east, ripple slope south. */
export function createDetailPixels(size: number = DETAIL_SIZE): Uint8Array<ArrayBuffer> {
  let seed = 20261;
  const random = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const patches = [4, 9, 21, 47].map(cells => smoothNoise(cells, random));
  const weights = [0.4, 0.3, 0.18, 0.12];
  const tops = treetops(15, random);
  const smallTops = treetops(31, random);
  const ripples = [smoothNoise(13, random), smoothNoise(29, random)];
  const height = (u: number, v: number): number => ripples[0](u, v) * 0.65 + ripples[1](u, v) * 0.35;

  const pixels = new Uint8Array(size * size * 4);
  const step = 1 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const patch = patches.reduce((sum, noise, i) => sum + noise(u, v) * weights[i], 0);
      const here = height(u, v);
      const slope = (other: number): number => 128 + (other - here) * 900;
      const index = (y * size + x) * 4;
      // Stretch the patches, since averaged noise bunches up around the middle.
      pixels[index] = Math.max(0, Math.min(255, 128 + (patch - 0.5) * 480));
      pixels[index + 1] = (tops(u, v) * 0.6 + smallTops(u, v) * 0.4) * 255;
      pixels[index + 2] = Math.max(0, Math.min(255, slope(height((u + step) % 1, v))));
      pixels[index + 3] = Math.max(0, Math.min(255, slope(height(u, (v + step) % 1))));
    }
  }
  return pixels;
}
