/** Raised roads and bridges of the core ground tiles. */

import * as THREE from 'three';
import { ELEVATION, GROUND_TEXTURE } from '../constants.js';
import { getElevationDataForTile } from '../elevation.js';
import { getOvertureSources } from '../overture-sources.js';
import { hasRaisedStreets } from '../road-detail.js';
import {
  geoToWorld, getRendererType, getSceneOriginForWorker, refreshSunShadow,
} from '../scene.js';
import { getTileSemaphore, PrioritySemaphore, TilePriority } from '../semaphore.js';
import { getWrappedTileNeighborhood } from '../tile-coordinates.js';
import { tileToBounds } from '../tile-manager.js';
import { getFullPipelineWorkerPool } from '../workers/index.js';
import type { RoadMeshData } from '../workers/road-mesh.js';
import type { TerrainGrid } from '../workers/terrain-surface.js';
import { getRoadMaterial } from './road-material.js';
import { buildTerrainGrid } from './terrain-grid.js';

const MESH_NAME = 'roads-3d';

/** Waits before trying again to build the roads of a tile, in milliseconds. */
const RETRY_DELAYS = [2000, 8000, 30_000];

/** Few tiles get their roads at a time, because the same workers paint the ground. */
const building = new PrioritySemaphore(2);

function createRoadMesh(data: RoadMeshData, material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  // Four values each, because WebGPU has no three-byte formats.
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 4, true));
  geometry.setAttribute('lane', new THREE.BufferAttribute(data.lanes, 4, true));
  geometry.setAttribute('marks', new THREE.BufferAttribute(data.marks, 4, true));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(...data.sphere.center), data.sphere.radius);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = MESH_NAME;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** The drawn ground of a tile and its neighbors, measured from the tile's middle. */
async function collectGrids(
  tileX: number,
  tileY: number,
  tileZ: number,
  center: { x: number; z: number }
): Promise<Array<{ dx: number; dy: number; grid: TerrainGrid }>> {
  const shift = tileZ - ELEVATION.ZOOM;
  return Promise.all(getWrappedTileNeighborhood(tileX, tileY, tileZ, 1).map(async ({ x, y, dx, dy }) => {
    const bounds = tileToBounds(x, y, tileZ);
    const data = ELEVATION.TERRAIN_ENABLED ? await getElevationDataForTile(x >> shift, y >> shift) : null;
    return {
      dx,
      dy,
      grid: buildTerrainGrid({
        bounds,
        segments: GROUND_TEXTURE.TERRAIN_QUAD_SEGMENTS,
        elevation: data?.heights ?? new Float32Array(ELEVATION.TILE_SIZE ** 2),
        elevationSize: ELEVATION.TILE_SIZE,
        elevationBounds: data?.bounds ?? bounds,
        exaggeration: ELEVATION.VERTICAL_EXAGGERATION,
        usesHalfFloats: getRendererType() === 'webgpu',
        project: (lng, lat) => geoToWorld(lng, lat, 0),
        center,
      }),
    };
  }));
}

async function buildRoadMesh(
  tileX: number,
  tileY: number,
  tileZ: number,
  isCurrent: () => boolean,
  isUrgent: boolean
): Promise<THREE.Mesh | null> {
  const bounds = tileToBounds(tileX, tileY, tileZ);
  const center = geoToWorld((bounds.west + bounds.east) / 2, (bounds.north + bounds.south) / 2, 0);
  const origin = getSceneOriginForWorker();
  const sources = getOvertureSources();
  const [grids, material] = await Promise.all([
    collectGrids(tileX, tileY, tileZ, center),
    getRoadMaterial(getRendererType()),
  ]);
  const build = async (): Promise<RoadMeshData | null> => (isCurrent() ? getFullPipelineWorkerPool().buildRoads({
    tileX,
    tileY,
    tileZ,
    basePMTilesUrl: sources.base,
    transportationPMTilesUrl: sources.transportation,
    origin,
    grids,
    raiseAll: hasRaisedStreets(),
  }) : null);
  const data = await (isUrgent ? build() : building.run(async () => {
    // Wait until no ground or buildings are waiting, but leave the place to
    // them: the downloads of a build can take long.
    await getTileSemaphore()?.run(async () => {}, TilePriority.BRIDGES);
    return build();
  }));
  if (!data || !isCurrent()) return null;
  const mesh = createRoadMesh(data, material);
  mesh.position.set(center.x, 0, center.z);
  return mesh;
}

/**
 * Build the raised roads of a ground tile and add them to its group. Its ground
 * has no bridges painted on, so a failed build, such as after a lost connection,
 * is tried again a few times.
 * `isCurrent` tells whether the tile is still on screen when they are ready.
 * Unless they are urgent, the ground and buildings nearby come first.
 */
export async function addRoadsToTile(
  group: THREE.Group,
  tileX: number,
  tileY: number,
  tileZ: number,
  isCurrent: () => boolean,
  isUrgent: boolean
): Promise<void> {
  for (let attempt = 0; isCurrent(); attempt++) {
    try {
      const mesh = await buildRoadMesh(tileX, tileY, tileZ, isCurrent, isUrgent);
      if (mesh) {
        group.add(mesh);
        refreshSunShadow();
      }
      return;
    } catch (error) {
      if (!isCurrent()) return;
      const name = `${tileZ}/${tileX}/${tileY}`;
      if (attempt >= RETRY_DELAYS.length) {
        console.error(`[Roads] Gave up on the bridges of tile ${name}:`, error);
        return;
      }
      console.warn(`[Roads] No bridges yet for tile ${name}, trying again:`, error);
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS[attempt]));
    }
  }
}

/** Free the raised roads of a ground tile. The material is shared and stays. */
export function removeRoadsFromTile(group: THREE.Group): void {
  for (const child of [...group.children]) {
    if (child.name !== MESH_NAME) continue;
    group.remove(child);
    (child as THREE.Mesh).geometry.dispose();
    // three only lets go of a mesh with a lasting material when told to.
    (child as unknown as THREE.EventDispatcher<{ dispose: object }>).dispatchEvent({ type: 'dispose' });
  }
}
