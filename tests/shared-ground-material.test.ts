import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { TerrainQuad } from '../src/ground-texture/terrain-quad.js';
import { createGroundTexture, getRoadField } from '../src/ground-texture/ground-tile-texture.js';

// The parts of the shaders that take their value from the tile being drawn
const perTile = vi.hoisted(() => [] as { value: unknown; update: (frame: object) => void }[]);

vi.mock('three/tsl', async (original) => {
  const TSL = await original<Record<string, any>>();
  const watch = (create: (...args: unknown[]) => any) => (...args: unknown[]) => {
    const node = create(...args);
    const onObjectUpdate = node.onObjectUpdate;
    node.onObjectUpdate = (callback: unknown) => {
      perTile.push(node);
      return onObjectUpdate.call(node, callback);
    };
    return node;
  };
  return { ...TSL, texture: watch(TSL.texture), uniform: watch(TSL.uniform) };
});

const BOUNDS = { west: 11.25, east: 11.26, north: 43.78, south: 43.77 };
const OTHER_BOUNDS = { west: 11.26, east: 11.28, north: 43.77, south: 43.75 };

async function createQuad(): Promise<TerrainQuad> {
  const quad = new TerrainQuad(BOUNDS, 1);
  await quad.applyGPUDisplacementWebGPU(new Float32Array([1, 2, 3, 4]), 2, BOUNDS);
  return quad;
}

function createTexture(roads = true, size = 4, bounds = BOUNDS): THREE.CanvasTexture {
  const bitmap = { width: size, height: size } as ImageBitmap;
  return createGroundTexture({ bitmap, roads: roads ? new Uint8Array(2 * 16) : null } as never, bounds);
}

/** What the shaders use while three draws this tile */
function valuesFor(quad: TerrainQuad): unknown[] {
  return perTile.map(node => {
    node.update({ object: quad.getMesh() });
    return node.value instanceof THREE.Vector2 ? node.value.toArray() : node.value;
  });
}

describe('ground material on WebGPU', () => {
  it('draws every tile with its own colors, heights, place and roads', async () => {
    const [a, b] = [new TerrainQuad(BOUNDS, 1), new TerrainQuad(OTHER_BOUNDS, 1)];
    await a.applyGPUDisplacementWebGPU(new Float32Array([1, 2, 3, 4]), 2, BOUNDS);
    await b.applyGPUDisplacementWebGPU(new Float32Array([5, 6, 7, 8]), 2, OTHER_BOUNDS, 2);
    perTile.length = 0; // Only the material with roads, which both tiles share
    const [textureA, textureB, newTexture] = [createTexture(), createTexture(true, 8, OTHER_BOUNDS), createTexture()];
    a.setTexture(textureA);
    b.setTexture(textureB);

    const valuesA = valuesFor(a);
    const valuesB = valuesFor(b);
    expect(valuesA).toHaveLength(9);
    valuesA.forEach((value, i) => expect(valuesB[i]).not.toEqual(value));
    expect(valuesFor(a)).toEqual(valuesA);

    const heights = (values: unknown[]) => values
      .filter((value): value is THREE.DataTexture => value instanceof THREE.DataTexture && value.type === THREE.HalfFloatType)
      .map(({ image }) => THREE.DataUtils.fromHalfFloat((image.data as unknown as Uint16Array)[0]));
    expect(heights(valuesA)).toEqual([1]);
    expect(heights(valuesB)).toEqual([5]);
    expect(valuesA).toContain(textureA);
    expect(valuesB).toContain(textureB);
    expect(valuesA).toContain(getRoadField(textureA)!.texture);
    expect(valuesB).toContain(getRoadField(textureB)!.texture);

    a.setTexture(newTexture);
    expect(valuesFor(a)).toContain(newTexture);
    expect(valuesFor(a)).not.toContain(textureA);
    expect(valuesFor(b)).toEqual(valuesB);
  });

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

  it('leaves no plain material behind, whether or not a tile got its heights', async () => {
    const [removed, kept] = [new TerrainQuad(BOUNDS, 1), new TerrainQuad(BOUNDS, 1)];
    const disposed = vi.fn();
    removed.getMaterial().addEventListener('dispose', disposed);
    kept.getMaterial().addEventListener('dispose', disposed);

    removed.dispose({ disposeColorTexture: false });
    expect(disposed).toHaveBeenCalledTimes(1);
    await kept.applyGPUDisplacementWebGPU(new Float32Array([1, 2, 3, 4]), 2, BOUNDS);
    expect(disposed).toHaveBeenCalledTimes(2);
  });
});
