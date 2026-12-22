import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { prepareShaders } from '../src/shader-warmup.js';

const camera = new THREE.PerspectiveCamera();

function setUp() {
  const scene = new THREE.Scene();
  const plane = new THREE.Mesh();
  const specimen = new THREE.Mesh();
  const afterRender = vi.fn();
  specimen.onAfterRender = afterRender;
  scene.add(plane);
  return { scene, plane, specimen, afterRender };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('prepareShaders', () => {
  it('compiles the scene and the specimens, also what the camera does not see', async () => {
    const { scene, plane, specimen, afterRender } = setUp();
    const compileAsync = vi.fn(async (compiled: THREE.Object3D) => {
      expect(compiled.children).toEqual([plane, specimen]);
      expect(compiled.children.map(child => child.frustumCulled)).toEqual([false, false]);
    });
    await prepareShaders({ compileAsync }, scene, camera, async () => specimen);

    expect(compileAsync).toHaveBeenCalledOnce();
    expect(scene.children).toEqual([plane]);
    expect(plane.frustumCulled).toBe(true);
    expect(specimen.onAfterRender).toBe(afterRender);
  });

  it('keeps three from reporting objects as drawn while it compiles', async () => {
    const { scene, specimen, afterRender } = setUp();
    const compileAsync = async (compiled: THREE.Object3D) => {
      compiled.traverse(child => (child.onAfterRender as () => void)());
    };
    await prepareShaders({ compileAsync }, scene, camera, async () => specimen);
    expect(afterRender).not.toHaveBeenCalled();
  });

  it('starts the game anyway if compiling fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { scene, plane, specimen } = setUp();
    await prepareShaders({ compileAsync: () => Promise.reject(new Error('lost')) }, scene, camera, async () => specimen);
    await prepareShaders({ compileAsync: async () => {} }, scene, camera, () => Promise.reject(new Error('no specimens')));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(scene.children).toEqual([plane]);
  });

  it('starts the game anyway if compiling never ends', async () => {
    vi.useFakeTimers();
    const { scene, plane, specimen } = setUp();
    const prepared = prepareShaders({ compileAsync: () => new Promise(() => {}) }, scene, camera, async () => specimen);
    await vi.advanceTimersByTimeAsync(5000);
    await prepared;
    expect(scene.children).toEqual([plane]);
  });
});
