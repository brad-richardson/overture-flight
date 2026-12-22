import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { TerrainQuad } from '../src/ground-texture/terrain-quad.js';
import { createGroundTexture } from '../src/ground-texture/ground-tile-texture.js';

const BOUNDS = { west: 11.25, east: 11.26, north: 43.78, south: 43.77 };

async function createQuad(): Promise<TerrainQuad> {
  const quad = new TerrainQuad(BOUNDS, 1);
  await quad.applyGPUDisplacementWebGPU(new Float32Array([1, 2, 3, 4]), 2, BOUNDS);
  return quad;
}

function createTexture(roads = true): THREE.CanvasTexture {
  const bitmap = { width: 4, height: 4 } as ImageBitmap;
  return createGroundTexture({ bitmap, roads: roads ? new Uint8Array(2 * 16) : null } as never, BOUNDS);
}

describe('ground material on WebGPU', () => {
  it('is the same for every tile with roads, so its shader is made once', async () => {
    const [a, b, bare] = [await createQuad(), await createQuad(), await createQuad()];
    a.setTexture(createTexture());
    b.setTexture(createTexture());
    expect(a.getMesh().material).toBe(b.getMesh().material);
    expect(bare.getMesh().material).not.toBe(a.getMesh().material);

    b.setTexture(createTexture(false));
    expect(b.getMesh().material).not.toBe(a.getMesh().material);
  });

  it('outlives a removed tile, which three has to forget itself', async () => {
    const [a, b] = [await createQuad(), await createQuad()];
    a.setTexture(createTexture());
    b.setTexture(createTexture());
    const materialDisposed = vi.fn();
    const meshDisposed = vi.fn();
    a.getMaterial().addEventListener('dispose', materialDisposed);
    a.getMesh().addEventListener('dispose' as never, meshDisposed);

    a.dispose({ disposeColorTexture: false });
    expect(materialDisposed).not.toHaveBeenCalled();
    expect(meshDisposed).toHaveBeenCalledOnce();
  });
});
