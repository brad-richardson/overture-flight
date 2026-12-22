import * as THREE from 'three';
import { getScene, getSceneOriginForWorker } from './scene.js';
import { loadBuildingTile, lngLatToTile } from './tile-manager.js';
import { ELEVATION, FAR_BUILDINGS } from './constants.js';
import { isBuildingFeature, isUndergroundBuilding } from './building-materials.js';
import { createBuildingMesh, DEFAULT_BUILDING_HEIGHT, getBuildingElevationConfig, LODLevel } from './buildings.js';
import { TilePriority } from './semaphore.js';
import { getBuildingGeometryWorkerPool, type BuildingFeatureInput } from './workers/index.js';
import { TileLifecycleCoordinator } from './tile-lifecycle-coordinator.js';
import { getWrappedTileRing, wrappedTileChebyshevDistance } from './tile-coordinates.js';
import { orderTilesAhead } from './tile-order.js';
import { isSkylineBuilding } from './skyline-filter.js';

/**
 * Simplified buildings just beyond the core tiles.
 *
 * Core tiles carry every building, collisions and click details, but only reach
 * about 2.5 km. This ring adds the buildings that shape the skyline, and nothing
 * else. A tile keeps its simplified buildings until the full ones are in place.
 */

const ZOOM = 14;

interface FarTile {
  x: number;
  y: number;
  /** Null when the tile holds nothing worth drawing. */
  mesh: THREE.Mesh | null;
}

const farTiles = new Map<string, FarTile>();
// One at a time: this is background work and must never delay core tiles.
const lifecycle = new TileLifecycleCoordinator<string>(1);

export function updateFarBuildings(
  lng: number,
  lat: number,
  heading: number,
  hasFullBuildings: (key: string) => boolean
): void {
  if (FAR_BUILDINGS.TILE_RADIUS <= 0) return;
  const [centerX, centerY] = lngLatToTile(lng, lat, ZOOM);

  for (const [key, tile] of farTiles) {
    const distance = wrappedTileChebyshevDistance(tile, { x: centerX, y: centerY }, ZOOM);
    if (distance > FAR_BUILDINGS.TILE_RADIUS + 1) {
      removeFarTile(key);
    } else if (tile.mesh) {
      tile.mesh.visible = !hasFullBuildings(key);
    }
  }

  if (!lifecycle.hasCapacity) return;
  const wanted = orderTilesAhead(
    getWrappedTileRing(centerX, centerY, ZOOM, FAR_BUILDINGS.TILE_RADIUS, 1),
    heading
  );
  for (const { x, y } of wanted) {
    const key = `${ZOOM}/${x}/${y}`;
    if (farTiles.has(key) || hasFullBuildings(key)) continue;
    void loadFarTile(x, y, key);
    return;
  }
}

async function loadFarTile(x: number, y: number, key: string): Promise<void> {
  const token = lifecycle.claim(key);
  if (!token) return;

  try {
    const loaded = await loadBuildingTile(x, y, ZOOM, TilePriority.EXPANDED_TERRAIN);
    if (!lifecycle.isCurrent(token)) return;

    const features: BuildingFeatureInput[] = [];
    for (const feature of loaded) {
      if (!isBuildingFeature(feature) || isUndergroundBuilding(feature)) continue;
      const input = feature as unknown as BuildingFeatureInput;
      if (isSkylineBuilding(input)) features.push(input);
    }

    let mesh: THREE.Mesh | null = null;
    if (features.length > 0) {
      const result = await getBuildingGeometryWorkerPool().createBuildingGeometry(
        features,
        getSceneOriginForWorker(),
        x,
        y,
        ZOOM,
        LODLevel.LOW,
        DEFAULT_BUILDING_HEIGHT,
        getBuildingElevationConfig(),
        ELEVATION.VERTICAL_EXAGGERATION
      );
      if (!lifecycle.isCurrent(token)) return;
      if (result.geometry) {
        mesh = createBuildingMesh(result.geometry);
        mesh.name = `far-buildings-${key}`;
        // Beyond the shadowed area
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        getScene()?.add(mesh);
      }
    }
    farTiles.set(key, { x, y, mesh });
  } catch (error) {
    if (lifecycle.isCurrent(token)) console.warn(`Failed to load distant buildings ${key}:`, error);
  } finally {
    lifecycle.release(token);
  }
}

function removeFarTile(key: string): void {
  const mesh = farTiles.get(key)?.mesh;
  farTiles.delete(key);
  if (!mesh) return;
  getScene()?.remove(mesh);
  mesh.geometry.dispose();
  mesh.dispose(); // Or the shared material keeps its vertex arrays alive
}

/** Drop everything, because the local origin moved. */
export function clearFarBuildings(): void {
  lifecycle.invalidate();
  for (const key of [...farTiles.keys()]) removeFarTile(key);
}

/** How many distant tiles have buildings on screen. */
export function getFarBuildingTileCount(): number {
  return [...farTiles.values()].filter(tile => tile.mesh).length;
}
