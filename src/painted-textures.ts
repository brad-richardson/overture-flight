import { setBuildingAtlas } from './building-atlas.js';
import { setDetailPixels } from './ground-texture/ground-shading.js';
import type { PaintedTextures } from './workers/paint-textures.worker.js';

/** Longest wait for the worker, in ms */
const MAX_WAIT = 3000;

/**
 * Let a worker paint the facades and the ground detail while the game starts.
 * Resolves when they are in place. Never rejects: if it doesn't work out, each
 * texture is painted when it is first needed, which holds up the picture.
 */
export async function paintTexturesAhead(): Promise<void> {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const painted = await new Promise<PaintedTextures>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('No answer')), MAX_WAIT);
      worker = new Worker(new URL('./workers/paint-textures.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<PaintedTextures>) => resolve(data);
      worker.onerror = event => {
        event.preventDefault();
        reject(new Error(event.message || 'The worker did not start'));
      };
    });
    setBuildingAtlas(painted.facades);
    setDetailPixels(painted.groundDetail);
  } catch (error) {
    console.warn('Textures will be painted when they are needed:', error);
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
