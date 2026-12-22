import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACADE_HEIGHT, FACADE_WIDTH } from '../src/facade-layout.js';
import { createDetailPixels } from '../src/ground-texture/ground-detail.js';
import type { PaintedTextures } from '../src/workers/paint-textures.worker.js';

/** Ignores what is drawn, and gives pixels that tell the rows apart. */
class FakeCanvas {
  constructor(readonly width: number, readonly height: number) {}

  getContext() {
    const { width, height } = this;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) data.fill(row % 256, row * width * 4, (row + 1) * width * 4);
    return new Proxy({}, {
      get: (_, name) => (name === 'getImageData' ? () => ({ data }) : () => {}),
      set: () => true,
    });
  }
}

/** Runs the real worker code, and hands its answer over the way a browser does. */
async function runWorker(): Promise<PaintedTextures> {
  let answer: PaintedTextures | undefined;
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('self', {
    postMessage: (data: PaintedTextures, options: StructuredSerializeOptions) => {
      answer = structuredClone(data, options);
    },
  });
  await import('../src/workers/paint-textures.worker.js');
  return answer!;
}

let worker: { onmessage?: (event: unknown) => void; onerror?: (event: unknown) => void; terminate: () => void };

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('Worker', class {
    terminate = vi.fn();
    constructor() {
      worker = this as unknown as typeof worker;
    }
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('paintTexturesAhead', () => {
  it('puts what the worker painted in place', async () => {
    const painted = await runWorker();
    const { paintTexturesAhead } = await import('../src/painted-textures.js');
    const { getBuildingAtlas } = await import('../src/building-atlas.js');
    const { getDetailTexture } = await import('../src/ground-texture/ground-shading.js');
    const ready = paintTexturesAhead();
    worker.onmessage!({ data: painted });
    await ready;

    const atlas = getBuildingAtlas(); // Can't paint here, as there is no document
    expect(atlas.image).toMatchObject({ width: FACADE_WIDTH, height: FACADE_HEIGHT });
    expect((atlas.image as { data: Uint8Array }).data[0]).toBe((FACADE_HEIGHT - 1) % 256); // Bottom row first
    expect(atlas.mipmaps!.length).toBeGreaterThan(5);
    expect(atlas.generateMipmaps).toBe(false);
    expect(getDetailTexture().image.data).toBe(painted.groundDetail);
    expect(painted.groundDetail).toEqual(createDetailPixels());
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('leaves the painting for later if the worker fails or never answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { paintTexturesAhead } = await import('../src/painted-textures.js');
    const { getDetailTexture } = await import('../src/ground-texture/ground-shading.js');
    const failed = paintTexturesAhead();
    worker.onerror!({ message: 'No OffscreenCanvas', preventDefault: () => {} });
    await failed;
    expect(worker.terminate).toHaveBeenCalled();

    vi.useFakeTimers();
    const silent = paintTexturesAhead();
    await vi.advanceTimersByTimeAsync(3000);
    await silent;
    expect(worker.terminate).toHaveBeenCalled();
    expect(getDetailTexture().image.data).toEqual(createDetailPixels());
  });
});
