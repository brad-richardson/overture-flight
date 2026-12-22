import * as THREE from 'three';
import {
  FACADES,
  FACADE_BAYS,
  FACADE_CELL,
  FACADE_HEIGHT,
  FACADE_ROWS,
  FACADE_WIDTH,
  type FacadeName,
} from './facade-layout.js';
import { buildFacadeMips } from './facade-mips.js';

/**
 * Draws the shared facade texture. It is multiplied by each building's own
 * color, so walls are near white and only windows, joints and tiles are toned.
 */

let atlasTexture: THREE.Texture | null = null;

/** Repeatable 0-1 noise for a cell. */
function noise(x: number, y: number, salt = 0): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(salt + 1, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function grey(level: number): string {
  const v = Math.round(level);
  return `rgb(${v},${v},${v})`;
}

/** Window glass: mostly dark, some catching the sky, some with a blind down. */
function glassColor(n: number, lift = 0): string {
  const base = n > 0.86 ? 150 : n > 0.6 ? 96 : 70;
  const v = base + lift;
  return `rgb(${v},${v + 10},${v + 22})`;
}

type CellPainter = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  bay: number,
  row: number
) => void;

const C = FACADE_CELL;

function punchedWindow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  n: number
): void {
  // Recess shadow, pane, sill
  ctx.fillStyle = grey(172);
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
  ctx.fillStyle = glassColor(n);
  ctx.fillRect(x, y, w, h);
  if (n < 0.28) {
    ctx.fillStyle = 'rgb(206,202,192)';
    ctx.fillRect(x, y, w, Math.round(h * (0.25 + n)));
  }
  ctx.fillStyle = 'rgba(235,235,232,0.75)';
  ctx.fillRect(x + (w >> 1), y, 1, h);
  ctx.fillRect(x, y + (h >> 1), w, 1);
  ctx.fillStyle = grey(255);
  ctx.fillRect(x - 2, y + h + 1, w + 4, 2);
}

const PAINTERS: Record<FacadeName, CellPainter> = {
  plain: () => {},

  storefront: (ctx, x, y, bay) => {
    const n = noise(bay, 1);
    ctx.fillStyle = glassColor(n * 0.8, 6);
    ctx.fillRect(x + 2, y + 11, C - 4, C - 13);
    ctx.fillStyle = grey(225);
    ctx.fillRect(x + 15, y + 11, 1, C - 13);
    // Sign or awning band
    const tones = ['rgb(150,96,84)', 'rgb(92,116,110)', 'rgb(96,108,136)', 'rgb(190,172,128)', 'rgb(120,120,120)'];
    ctx.fillStyle = tones[Math.floor(noise(bay >> 1, 2) * tones.length)];
    ctx.fillRect(x, y + 5, C, 5);
  },

  industrial: (ctx, x, y, bay, row) => {
    ctx.fillStyle = 'rgba(0,0,0,0.06)';
    for (let i = 0; i < C; i += 4) ctx.fillRect(x + i, y, 1, C);
    if (row === 1 && bay % 4 !== 3) {
      ctx.fillStyle = glassColor(noise(bay, 3), 24);
      ctx.fillRect(x + 1, y + 7, C - 2, 8);
      ctx.fillStyle = grey(200);
      ctx.fillRect(x + 10, y + 7, 1, 8);
      ctx.fillRect(x + 21, y + 7, 1, 8);
    }
  },

  flatRoof: (ctx, x, y, bay, row) => {
    // Seams between sheets, stains, and the odd vent or hatch
    ctx.fillStyle = `rgba(0,0,0,${noise(bay, row, 13) * 0.06})`;
    ctx.fillRect(x, y, C, C);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 1, C);
    if (row % 2 === 0) ctx.fillRect(x, y, C, 1);
    const n = noise(bay, row, 14);
    if (n > 0.72) {
      const size = 5 + Math.floor(n * 40) % 7;
      const left = x + 4 + Math.floor(noise(bay, row, 15) * 14);
      const top = y + 4 + Math.floor(noise(bay, row, 16) * 14);
      ctx.fillStyle = 'rgba(0,0,0,0.32)';
      ctx.fillRect(left + 2, top + 2, size, size);
      ctx.fillStyle = grey(n > 0.86 ? 236 : 168);
      ctx.fillRect(left, top, size, size);
    }
  },

  roofTile: (ctx, x, y, bay, row) => {
    ctx.fillStyle = `rgba(0,0,0,${0.02 + noise(bay, row, 9) * 0.07})`;
    ctx.fillRect(x, y, C, C);
    for (let i = 0; i < C; i += 4) {
      ctx.fillStyle = 'rgba(0,0,0,0.13)';
      ctx.fillRect(x, y + i, C, 1);
      for (let j = (i >> 2) % 2 === 0 ? 0 : 3; j < C; j += 6) {
        ctx.fillStyle = `rgba(0,0,0,${noise(bay * 9 + j, row * 9 + i, 4) * 0.14})`;
        ctx.fillRect(x + j, y + i, 5, 4);
      }
    }
  },

  masonry: (ctx, x, y, bay, row) => {
    punchedWindow(ctx, x + 9, y + 7, 14, 17, noise(bay, row, 5));
  },

  shuttered: (ctx, x, y, bay, row) => {
    const n = noise(bay, row, 6);
    ctx.fillStyle = 'rgb(122,134,116)';
    if (n > 0.8) {
      // Shutters closed
      ctx.fillRect(x + 10, y + 7, 12, 19);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(x + 16, y + 7, 1, 19);
      return;
    }
    ctx.fillRect(x + 5, y + 7, 5, 19);
    ctx.fillRect(x + 22, y + 7, 5, 19);
    punchedWindow(ctx, x + 11, y + 7, 10, 18, n / 0.8);
  },

  ribbon: (ctx, x, y, bay, row) => {
    ctx.fillStyle = grey(205);
    ctx.fillRect(x, y + 6, C, 1);
    for (let i = 0; i < 2; i++) {
      ctx.fillStyle = glassColor(noise(bay * 2 + i, row, 7), 4);
      ctx.fillRect(x + i * 16, y + 7, 16, 15);
      ctx.fillStyle = grey(190);
      ctx.fillRect(x + i * 16, y + 7, 1, 15);
    }
  },

  glass: (ctx, x, y, bay, row) => {
    // Pale panes, so the building's own color becomes the tint of the glass
    for (let i = 0; i < 2; i++) {
      const v = 158 + noise(bay * 2 + i, row, 8) * 62;
      ctx.fillStyle = `rgb(${v - 3},${v},${v + 3})`;
      ctx.fillRect(x + i * 16, y, 16, C);
    }
    ctx.fillStyle = 'rgb(118,126,136)';
    ctx.fillRect(x, y + C - 6, C, 6);
    ctx.fillStyle = 'rgba(240,244,248,0.55)';
    ctx.fillRect(x, y, 1, C);
    ctx.fillRect(x + 16, y, 1, C);
    ctx.fillRect(x, y + C - 7, C, 1);
  },

  arched: (ctx, x, y, bay, row) => {
    const arch = (inset: number): void => {
      ctx.beginPath();
      ctx.arc(x + 16, y + 11, 7 - inset, Math.PI, 0);
      ctx.lineTo(x + 23 - inset, y + 27);
      ctx.lineTo(x + 9 + inset, y + 27);
      ctx.fill();
    };
    ctx.fillStyle = grey(178);
    arch(-1);
    ctx.fillStyle = glassColor(noise(bay, row, 10) * 0.85);
    arch(1);
    ctx.fillStyle = 'rgba(235,235,230,0.7)';
    ctx.fillRect(x + 16, y + 5, 1, 22);
    // String course between floors
    ctx.fillStyle = grey(214);
    ctx.fillRect(x, y + C - 2, C, 1);
  },

  piers: (ctx, x, y, bay, row) => {
    // Recessed strip with a darker panel between windows, for a vertical look
    ctx.fillStyle = grey(176);
    ctx.fillRect(x + 7, y, 18, C);
    ctx.fillStyle = glassColor(noise(bay, row, 11));
    ctx.fillRect(x + 8, y + 5, 16, 19);
    ctx.fillStyle = 'rgba(225,225,222,0.7)';
    ctx.fillRect(x + 15, y + 5, 2, 19);
  },
};

function drawAtlas(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = FACADE_WIDTH;
  canvas.height = FACADE_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Faint weathering, so large plain walls aren't perfectly flat
  for (let row = 0; row < FACADE_ROWS * 2; row++) {
    for (let bay = 0; bay < FACADE_BAYS * 2; bay++) {
      ctx.fillStyle = `rgba(0,0,0,${noise(bay, row, 12) * 0.05})`;
      ctx.fillRect(bay * 16, row * 16, 16, 16);
    }
  }

  for (const name of Object.keys(FACADES) as FacadeName[]) {
    const style = FACADES[name];
    for (let floor = 0; floor < style.floors; floor++) {
      // Rows count up from the bottom of the texture, canvas y counts down
      const y = FACADE_HEIGHT - (style.row + floor + 1) * C;
      for (let bay = 0; bay < FACADE_BAYS; bay++) {
        PAINTERS[name](ctx, bay * C, y, bay, floor);
      }
    }
  }

  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const texture = createAtlasTexture(data, canvas.width, canvas.height);
  const { image } = texture;
  texture.mipmaps = buildFacadeMips(image.data as Uint8Array, image.width, image.height);
  texture.generateMipmaps = false;
  texture.wrapS = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Wrap canvas pixels (top row first) in a texture that owns its data.
 *
 * The atlas is uploaded once, when the first buildings render. iOS can discard
 * a canvas's contents before then, and a blank atlas turns every building black.
 */
export function createAtlasTexture(
  pixels: ArrayLike<number>,
  width: number,
  height: number = width
): THREE.DataTexture {
  // Texture data starts at the bottom row.
  const data = new Uint8Array(pixels.length);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row++) {
    for (let i = 0; i < rowBytes; i++) {
      data[(height - 1 - row) * rowBytes + i] = pixels[row * rowBytes + i];
    }
  }

  const texture = new THREE.DataTexture(data, width, height);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true; // Off by default for data textures
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function getBuildingAtlas(): THREE.Texture {
  atlasTexture ??= drawAtlas();
  return atlasTexture;
}
