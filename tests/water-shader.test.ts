import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createGroundNodes } from '../src/ground-texture/terrain-shader-tsl.js';
import { applyTerrainShader } from '../src/ground-texture/terrain-shader.js';
import { LAKE_COLOR, OCEAN_COLOR, ROAD_RAMP } from '../src/ground-texture/ground-shading.js';
import { LAKE_TONE } from '../src/workers/road-field.js';

type Value = number | Num;

/** Stands in for a shader node, but works out its value right away. */
class Num {
  constructor(readonly v: number[]) {}
  private with(other: Value, f: (a: number, b: number) => number): Num {
    const o = toNum(other).v;
    const length = Math.max(this.v.length, o.length);
    return new Num(Array.from({ length }, (_, i) => f(this.v[i] ?? this.v[0], o[i] ?? o[0])));
  }
  add(o: Value): Num { return this.with(o, (a, b) => a + b); }
  sub(o: Value): Num { return this.with(o, (a, b) => a - b); }
  mul(o: Value): Num { return this.with(o, (a, b) => a * b); }
  div(o: Value): Num { return this.with(o, (a, b) => a / b); }
  max(o: Value): Num { return this.with(o, Math.max); }
  min(o: Value): Num { return this.with(o, Math.min); }
  oneMinus(): Num { return new Num(this.v.map(a => 1 - a)); }
  negate(): Num { return this.mul(-1); }
  onObjectUpdate(): Num { return this; }
  get x(): Num { return this.r; }
  get y(): Num { return this.g; }
  get r(): Num { return new Num([this.v[0]]); }
  get g(): Num { return new Num([this.v[1]]); }
  get b(): Num { return new Num([this.v[2]]); }
  get a(): Num { return new Num([this.v[3]]); }
  get rgb(): Num { return new Num(this.v.slice(0, 3)); }
  get ba(): Num { return new Num(this.v.slice(2, 4)); }
  get zw(): Num { return this.ba; }
  get xz(): Num { return new Num([this.v[0], this.v[2]]); }
}
const toNum = (value: Value): Num => (typeof value === 'number' ? new Num([value]) : value);
const clamp = (x: Value, low: number, high: number): Num => toNum(x).max(low).min(high);
const mix = (a: Value, b: Value, t: Value): Num => toNum(a).mul(toNum(t).oneMinus()).add(toNum(b).mul(t));

/** Color on the ground, over grass, where the road field has these four values */
function shade(field: number[], pixelMeters = 0.1): { color: number[]; water: number } {
  const colorTexture = {};
  const roads = { texture: {}, metersPerPixel: 4 };
  const TSL = {
    positionWorld: new Num([0, 0, 0]),
    positionViewDirection: new Num([0, 1, 0]),
    cameraViewMatrix: { transformDirection: (v: Num) => v },
    uv: () => new Num([0, 0]),
    texture: (texture: unknown) =>
      new Num(texture === colorTexture ? [0.25, 0.35, 0.12, 1] : texture === roads.texture ? field : [0.5, 0.5, 0.5, 0.5]),
    uniform: (value: number | THREE.Vector2) => new Num(typeof value === 'number' ? [value] : value.toArray()),
    vec2: (...parts: Value[]) => new Num(parts.flatMap(part => toNum(part).v)),
    vec3: (...parts: Value[]) => new Num(parts.flatMap(part => toNum(part).v)),
    color: (hex: number) => new Num(new THREE.Color(hex).toArray()),
    length: (a: Num) => new Num([Math.hypot(...a.v)]),
    dot: (a: Num, b: Num) => new Num([a.v.reduce((sum, x, i) => sum + x * b.v[i], 0)]),
    pow: (a: Num, n: number) => new Num(a.v.map(x => x ** n)),
    dFdx: () => new Num([pixelMeters, 0]),
    dFdy: () => new Num([0, pixelMeters]),
    fwidth: () => new Num([pixelMeters]),
    max: (a: Value, b: Value) => toNum(a).max(b),
    min: (a: Value, b: Value) => toNum(a).min(b),
    clamp, mix,
    smoothstep: (from: number, to: number, x: Value) => {
      const t = clamp(toNum(x).sub(from).div(to - from), 0, 1);
      return t.mul(t).mul(toNum(3).sub(t.mul(2)));
    },
  };
  const nodes = createGroundNodes(TSL as never, {
    colorTexture, colorPixel: new THREE.Vector2(), roads,
  } as never);
  return { color: nodes.color.v, water: nodes.roughness.v[0] };
}

const closest = (color: number[]): string => {
  const known = { sea: OCEAN_COLOR, lake: LAKE_COLOR, path: ROAD_RAMP.at(-1)!.color, asphalt: ROAD_RAMP[0].color, grass: 0x8da261 };
  const distance = (hex: number): number =>
    Math.hypot(...new THREE.Color(hex).toArray().map((x, i) => x - color[i]));
  return Object.entries(known).sort((a, b) => distance(a[1]) - distance(b[1]))[0][0];
};

describe('water in the WebGPU ground shader', () => {
  it('comes from the last channel of the road field, with its kind in the second', () => {
    expect(closest(shade([0, 0, 0, 0]).color)).toBe('grass');
    expect(closest(shade([0, 0, 0, 1]).color)).toBe('sea');
    expect(closest(shade([0, LAKE_TONE, 0, 1]).color)).toBe('lake');
    expect(closest(shade([0, LAKE_TONE, 1, 1]).color)).toBe('path');
    expect(closest(shade([1, 0, 0, 1]).color)).toBe('asphalt');
  });

  it('is glossy only where it shows', () => {
    const grass = shade([0, 0, 0, 0]).water;
    expect(shade([0, 0, 0, 1]).water).not.toBeCloseTo(grass, 2);
    expect(shade([0, 1, 1, 1]).water).toBeCloseTo(grass, 2);
    expect(shade([1, 0, 0, 1]).water).toBeCloseTo(grass, 2);
  });
});

describe('water in the WebGL ground shader', () => {
  it('comes from the last channel of the road field, with its kind in the second', () => {
    const material = new THREE.MeshStandardMaterial();
    applyTerrainShader(material, {
      elevationTexture: new THREE.DataTexture(), verticalExaggeration: 1,
      bounds: { west: 11.24, east: 11.26, south: 43.76, north: 43.78 },
      tileCenter: new THREE.Vector3(), tileDimensions: { width: 1, height: 1 },
    });
    const { vertexShader, fragmentShader } = THREE.ShaderLib.standard;
    const shader = { uniforms: {}, vertexShader, fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    const vec3 = (hex: number): string =>
      `vec3(${new THREE.Color(hex).toArray().map(x => x.toFixed(4)).join(', ')})`;
    // Nothing here can run GLSL, so this only looks for the lines that matter.
    for (const line of [
      'vec4 road = texture2D(uRoadField, vMapUv);',
      'float shore = max(measureField(road.a, farAway).z, road.a * farAway);',
      `vec3 waterColor = mix(${vec3(OCEAN_COLOR)}, ${vec3(LAKE_COLOR)}, lake);`,
      'ground = mix(ground, waterColor * ',
      'groundWater = max(groundWater, shore);',
    ]) expect(shader.fragmentShader).toContain(line);
    expect(shader.fragmentShader).toMatch(/float lake = smoothstep\([\d., ]+road\.g\)/);
  });
});
