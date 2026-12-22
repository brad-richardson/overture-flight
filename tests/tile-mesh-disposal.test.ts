import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const TRIANGLE = () => ({
  positions: new Float32Array(9),
  normals: new Int8Array(12),
  colors: new Uint8Array(12),
  uvs: new Float32Array(6),
  indices: new Uint32Array([0, 1, 2]),
  bounds: { min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0], radius: 0 },
});

vi.mock('../src/scene.js', async () => {
  const THREE = await import('three');
  const scene = new THREE.Scene();
  return {
    getScene: () => scene,
    getCamera: () => null,
    getRendererType: () => 'webgpu',
    getSceneOriginForWorker: () => ({ lng: 0, lat: 0 }),
    geoToWorld: (lng: number, lat: number, alt: number) => ({ x: lng, y: alt, z: -lat }),
    refreshSunShadow: () => {},
  };
});

vi.mock('../src/tile-manager.js', () => ({
  loadBuildingTileSource: async () => ({ x: 8192, y: 8192, z: 14, data: new ArrayBuffer(0) }),
  lngLatToTile: () => [8192, 8192],
  tileToWorldBounds: () => ({ minX: 0, maxX: 100, minZ: 0, maxZ: 100 }),
}));

vi.mock('../src/workers/index.js', () => ({
  getMVTWorkerPool: () => ({ initialize: async () => true }),
  getBuildingGeometryWorkerPool: () => ({
    isWorkerSupported: async () => true,
    createBuildingGeometry: async () => ({ geometry: TRIANGLE(), colliders: null }),
  }),
  getTreeProcessingWorkerPool: () => ({
    processTrees: async () => ({
      trees: [
        { lng: 0, lat: 0, height: 8, leafType: 'needleleaved' },
        { lng: 0, lat: 0, height: 8, leafType: 'broadleaved' },
      ],
    }),
  }),
}));

// Painting the facades needs a canvas
vi.mock('../src/building-atlas.js', () => ({ getBuildingAtlas: () => null }));

vi.mock('../src/overture-sources.js', () => ({
  getOvertureSources: () => ({ base: '', buildings: '', transportation: '' }),
}));

vi.mock('../src/constants.js', async (original) => {
  const constants = await original<typeof import('../src/constants.js')>();
  return { ...constants, FAR_BUILDINGS: { ...constants.FAR_BUILDINGS, TILE_RADIUS: 2 } };
});

import { getCamera, getScene } from '../src/scene.js';
import { createBuildingsForTile, removeBuildingsGroup } from '../src/buildings.js';
import { clearFarBuildings, updateFarBuildings } from '../src/far-buildings.js';
import { createTreesForTile, removeTreesGroup } from '../src/tree-layer.js';

function meshesIn(root: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse(child => {
    if ((child as THREE.Mesh).isMesh) meshes.push(child as THREE.Mesh);
  });
  return meshes;
}

/** three lets go of a mesh, and its arrays, only when the mesh or its material is disposed. */
function countReleased(meshes: THREE.Mesh[]): () => number {
  const released = new Set<THREE.Mesh>();
  for (const mesh of meshes) {
    mesh.addEventListener('dispose', () => released.add(mesh));
    for (const material of [mesh.material].flat()) material.addEventListener('dispose', () => released.add(mesh));
  }
  return () => released.size;
}

describe('removing a tile releases its meshes', () => {
  beforeEach(() => getScene()!.clear());

  it('releases buildings', async () => {
    const group = await createBuildingsForTile(8192, 8192, 14, { lng: 0, lat: 0 });
    const meshes = meshesIn(group!);
    const released = countReleased(meshes);
    expect(meshes.length).toBeGreaterThan(0);

    removeBuildingsGroup(group!);
    expect(released()).toBe(meshes.length);
  });

  it('releases distant buildings', async () => {
    updateFarBuildings(0, 0, 0, () => false);
    await vi.waitFor(() => expect(meshesIn(getScene()!)).toHaveLength(1));
    const released = countReleased(meshesIn(getScene()!));

    clearFarBuildings();
    expect(released()).toBe(1);
  });

  it('releases trees', async () => {
    const group = await createTreesForTile(8192, 8192, 14);
    const meshes = meshesIn(group!);
    const released = countReleased(meshes);
    expect(meshes).toHaveLength(4);

    removeTreesGroup(group!);
    expect(released()).toBe(4);
  });

  it('keeps only the GPU copy of building shapes once they are drawn', async () => {
    const group = await createBuildingsForTile(8192, 8192, 14, { lng: 0, lat: 0 });
    updateFarBuildings(0, 0, 0, () => false);
    await vi.waitFor(() => expect(meshesIn(getScene()!)).toHaveLength(2));
    const meshes = meshesIn(getScene()!);
    const sizes = () => meshes.map(({ geometry }) => geometry.attributes.position.array.length + geometry.index!.array.length);
    expect(sizes()).toEqual([12, 12]);

    for (const mesh of meshes) {
      mesh.onAfterRender(
        {} as THREE.WebGLRenderer, getScene()!, getCamera()!, mesh.geometry, mesh.material as THREE.Material, null as never
      );
    }
    expect(sizes()).toEqual([0, 0]);

    // Looking for what was clicked must not read shapes that are gone
    for (const mesh of meshes) expect(mesh.raycast).not.toBe(THREE.Mesh.prototype.raycast);

    clearFarBuildings();
    removeBuildingsGroup(group!);
  });
});
