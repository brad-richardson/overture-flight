import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const mocks = vi.hoisted(() => ({ camera: null as unknown, rendererType: 'webgpu' }));

vi.mock('../src/scene.js', () => ({
  getCamera: () => mocks.camera,
  getRendererType: () => mocks.rendererType,
}));

import { freeVertexArraysOnceDrawn } from '../src/free-vertex-arrays.js';

function createMesh(): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 6, 0, 0, 0, 8, 0]), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(12), 4, true));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(12), 4, true));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(6), 2));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1));
  return new THREE.Mesh(geometry);
}

function draw(mesh: THREE.Mesh, camera: THREE.Camera): void {
  mesh.onAfterRender(
    {} as THREE.WebGLRenderer, new THREE.Scene(), camera, mesh.geometry, mesh.material as THREE.Material, null as never
  );
}

const lengths = ({ geometry }: THREE.Mesh): number[] =>
  [...Object.values(geometry.attributes), geometry.index!].map(attribute => attribute.array.length);
const FULL = [9, 12, 12, 6, 3];
const EMPTY = [0, 0, 0, 0, 0];

describe('freeVertexArraysOnceDrawn', () => {
  const camera = new THREE.PerspectiveCamera();
  const shadowCamera = new THREE.OrthographicCamera();

  beforeEach(() => {
    mocks.camera = camera;
    mocks.rendererType = 'webgpu';
  });

  it('keeps everything through the shadow pass, or buildings would turn black', () => {
    const mesh = createMesh();
    freeVertexArraysOnceDrawn(mesh);
    draw(mesh, shadowCamera);
    draw(mesh, new THREE.PerspectiveCamera()); // A spotlight's shadow would look like this
    expect(lengths(mesh)).toEqual(FULL);

    draw(mesh, camera);
    expect(lengths(mesh)).toEqual(EMPTY);
  });

  it('keeps what three needs to go on drawing', () => {
    const mesh = createMesh();
    freeVertexArraysOnceDrawn(mesh);
    const { attributes, index } = mesh.geometry;
    const before = [...Object.values(attributes), index!].map(a => [a.count, a.array.constructor, (a as THREE.BufferAttribute).version]);
    draw(mesh, camera);
    draw(mesh, shadowCamera); // Shadows switched on later
    expect([...Object.values(attributes), index!].map(a => [a.count, a.array.constructor, (a as THREE.BufferAttribute).version])).toEqual(before);
    expect(mesh.geometry.boundingSphere!.radius).toBe(5);
  });

  it('keeps the arrays with WebGL, which needs them after losing its context', () => {
    mocks.rendererType = 'webgl';
    const mesh = createMesh();
    freeVertexArraysOnceDrawn(mesh);
    draw(mesh, camera);
    expect(lengths(mesh)).toEqual(FULL);
  });
});
