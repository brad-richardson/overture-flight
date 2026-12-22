import * as THREE from 'three';
import { createBuildingMesh } from './buildings.js';
import { createGroundTexture } from './ground-texture/ground-tile-texture.js';
import { createRoadMesh } from './ground-texture/road-layer.js';
import { getRoadMaterial } from './ground-texture/road-material.js';
import { TerrainQuad } from './ground-texture/terrain-quad.js';
import { getRendererType } from './scene.js';
import { createTreeMeshes } from './tree-layer.js';
import { ROAD_FIELD_CHANNELS } from './workers/road-field.js';

const BOUNDS = { west: 0, south: 0, east: 0.01, north: 0.01 };
const TRIANGLE = {
  positions: new Float32Array(9),
  normals: new Int8Array(12),
  indices: new Uint32Array([0, 1, 2]),
};

function createBuilding(hasShadows: boolean): THREE.Mesh {
  const mesh = createBuildingMesh({
    ...TRIANGLE,
    colors: new Uint8Array(12),
    uvs: new Float32Array(6),
    bounds: { min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0], radius: 1 },
  });
  mesh.castShadow = hasShadows;
  mesh.receiveShadow = hasShadows;
  return mesh;
}

/** Tiles further away come without a road field. */
async function createGround(hasRoads: boolean): Promise<THREE.Mesh> {
  const quad = new TerrainQuad(BOUNDS, 1);
  await quad.applyGPUDisplacementWebGPU(new Float32Array(16), 4, BOUNDS);
  const bitmap = await createImageBitmap(new ImageData(4, 4));
  const roads = hasRoads ? new Uint8Array(16 * ROAD_FIELD_CHANNELS) : undefined;
  quad.setTexture(createGroundTexture({ bitmap, roads }, BOUNDS));
  return quad.getMesh();
}

/**
 * One small object of each kind that tiles consist of, made by the same code
 * and so with the same shaders. Only for compiling those ahead of time.
 */
export async function createSpecimens(): Promise<THREE.Group> {
  const specimens = new THREE.Group();
  specimens.name = 'specimens';
  const [ground, farGround, roadMaterial] = await Promise.all([
    createGround(true),
    createGround(false),
    getRoadMaterial(getRendererType()),
  ]);
  const road = createRoadMesh({
    ...TRIANGLE,
    lanes: new Int16Array(12),
    marks: new Uint8Array(12),
    sphere: { center: [0, 0, 0], radius: 1 },
  }, roadMaterial);
  specimens.add(ground, farGround, createBuilding(true), createBuilding(false), road, ...createTreeMeshes());
  return specimens;
}
