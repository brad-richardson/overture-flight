import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { compressBytes, decompressBytes } from '../src/compress-bytes.js';
import { createDetailPixels } from '../src/ground-texture/ground-detail.js';
import { ROAD_FIELD_CHANNELS } from '../src/workers/road-field.js';
import { createGroundTexture, getRoadField } from '../src/ground-texture/ground-tile-texture.js';
import { applyTerrainShader, removeTerrainShader, setTerrainRoadField } from '../src/ground-texture/terrain-shader.js';

const bounds = { west: 11.24, east: 11.26, north: 43.78, south: 43.76 };
const bitmap = { width: 4, height: 4, close: vi.fn() } as unknown as ImageBitmap;

describe('ground texture', () => {
  it('carries its road field and frees it with the texture', () => {
    const texture = createGroundTexture({ bitmap, roads: new Uint8Array(8 * 8 * ROAD_FIELD_CHANNELS) }, bounds);
    const roads = getRoadField(texture)!;
    expect(roads.texture.image.width).toBe(8);
    expect(roads.texture.format).toBe(THREE.RGBAFormat);
    expect(roads.metersPerPixel).toBeCloseTo((0.02 * 111320 * Math.cos(43.77 * Math.PI / 180)) / 8, 3);
    const dispose = vi.spyOn(roads.texture, 'dispose');
    texture.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('has no road field when the roads are painted', () => {
    expect(getRoadField(createGroundTexture({ bitmap }, bounds))).toBeNull();
  });

  it('restores compressed bytes exactly', async () => {
    const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i % 97) * (i % 3));
    const blob = await compressBytes(bytes);
    expect(blob!.size).toBeLessThan(bytes.length);
    expect(await decompressBytes(blob!)).toEqual(bytes);
  });
});

describe('ground detail', () => {
  it('repeats without a visible join', () => {
    const size = 64;
    const pixels = createDetailPixels(size);
    let inside = 0;
    let across = 0;
    for (let y = 0; y < size; y++) {
      const at = (x: number): number => pixels[(y * size + x) * 4];
      inside += Math.abs(at(31) - at(32));
      across += Math.abs(at(size - 1) - at(0));
    }
    expect(across).toBeLessThan(inside * 3);
  });

  it('averages out to the middle, so far ground keeps its painted color', () => {
    const pixels = createDetailPixels(64);
    for (const channel of [0, 2, 3]) {
      let sum = 0;
      for (let i = channel; i < pixels.length; i += 4) sum += pixels[i];
      expect(Math.abs(sum / (pixels.length / 4) - 128)).toBeLessThan(14);
    }
  });
});

describe('WebGL ground shader', () => {
  it('injects the ground once and turns roads on per tile', () => {
    const material = new THREE.MeshStandardMaterial();
    applyTerrainShader(material, {
      elevationTexture: new THREE.DataTexture(),
      verticalExaggeration: 1,
      bounds,
      tileCenter: new THREE.Vector3(),
      tileDimensions: { width: 1, height: 1 },
    });
    const texture = createGroundTexture({ bitmap, roads: new Uint8Array(8 * 8 * ROAD_FIELD_CHANNELS) }, bounds);
    const roads = getRoadField(texture);
    setTerrainRoadField(material, roads);
    expect(material.defines).toHaveProperty('GROUND_ROADS');

    const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
    const shader = { uniforms: {}, vertexShader, fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(shader.fragmentShader.match(/uniform sampler2D uGroundDetail;/g)).toHaveLength(1);
    expect(shader.fragmentShader).not.toContain('#include <map_fragment>');
    for (const name of ['groundRipple', 'totalEmissiveRadiance +=', 'roughnessFactor = mix']) {
      expect(shader.fragmentShader).toContain(name);
    }
    expect(shader.uniforms.uRoadField.value).toBe(roads!.texture);

    // Setting roads later reaches the compiled shader.
    setTerrainRoadField(material, null);
    expect(shader.uniforms.uRoadField.value).toBeNull();
    expect(material.defines).not.toHaveProperty('GROUND_ROADS');
    removeTerrainShader(material);
  });
});
