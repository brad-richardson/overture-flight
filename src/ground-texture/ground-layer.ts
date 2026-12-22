import * as THREE from 'three';
import type { GroundTileData } from './types.js';
import { TileTextureCache } from './tile-texture-cache.js';
import { TerrainQuad } from './terrain-quad.js';
import { createGroundTexture } from './ground-tile-texture.js';
import { createWithGroundWorkers, NEEDS_WORKERS } from './ground-workers.js';
import { applyTileElevation } from './tile-elevation.js';
import { tileToBounds } from '../tile-manager.js';
import { getScene, refreshSunShadow } from '../scene.js';
import { decompressBytes } from '../compress-bytes.js';
import { GROUND_TEXTURE } from '../constants.js';
import { has3dBridges } from '../road-detail.js';
import { getOvertureSources } from '../overture-sources.js';
import { registerTileForLazyPicking, unregisterTileForLazyPicking } from '../feature-picker.js';
import { getFullPipelineWorkerPool } from '../workers/index.js';
import { TilePriority } from '../semaphore.js';
import * as profiler from '../profiling/tile-profiler.js';
import {
  getCachedTexture,
  cacheTexture,
  blobToImageBitmap,
  isTextureCacheEnabled,
} from '../cache/indexed-db-texture-cache.js';
import { addRoadsToTile, removeRoadsFromTile } from './road-layer.js';
import { promoteExpandedToCore, demoteFromCore, hasExpandedTile } from './expanded-ground-layer.js';
import {
  createGroundTextureCacheNamespace,
  GROUND_TEXTURE_RENDER_VERSION,
} from './persistent-cache-identity.js';

/** Longest wait for 3D bridges while a far tile still shows its painted ones, in milliseconds. */
const MAX_BRIDGE_WAIT = 3000;

// Active ground tiles
const activeTiles = new Map<string, GroundTileData>();

// Track tiles currently being loaded to prevent race conditions
const loadingTiles = new Set<string>();

// Texture cache (initialized lazily)
let textureCache: TileTextureCache | null = null;

/**
 * Get or initialize the texture cache
 */
function getCache(): TileTextureCache {
  if (!textureCache) {
    // Create a separate cache instance for ground tiles (not using singleton)
    // The deferDisposal config is no longer needed - the cache uses the global
    // texture-disposal utility which automatically handles WebGPU deferral
    textureCache = new TileTextureCache({
      maxSize: GROUND_TEXTURE.CACHE_MAX_SIZE,
      disposeThreshold: GROUND_TEXTURE.CACHE_DISPOSE_THRESHOLD,
    });
  }
  return textureCache;
}

/**
 * Create ground layer for a tile
 * Loads features, renders to texture, and creates terrain-following quad
 */
export async function createGroundForTile(
  tileX: number,
  tileY: number,
  tileZ: number
): Promise<THREE.Group | null> {
  const scene = getScene();
  if (!scene) {
    console.warn('Scene not initialized');
    return null;
  }

  const key = `ground-${tileZ}/${tileX}/${tileY}`;

  // Check if already loaded
  if (activeTiles.has(key)) {
    return activeTiles.get(key)!.group;
  }

  // Check if currently loading (prevent race condition)
  if (loadingTiles.has(key)) {
    return null;
  }

  // Mark as loading
  loadingTiles.add(key);

  // Use semaphore to limit concurrent tile processing (maintains 60fps)
  // Z14 ground tiles have highest priority
  const bridgesIn3d = has3dBridges();
  try {
    const group = await createWithGroundWorkers(
      () => createGroundForTileInner(tileX, tileY, tileZ, key, bridgesIn3d), TilePriority.Z14_GROUND);
    // Waiting for bridges must not hold up other tiles, so it happens out here.
    return group && await showGroundTile(group, tileX, tileY, tileZ, key, bridgesIn3d);
  } finally {
    loadingTiles.delete(key);
  }
}

/**
 * Put a finished ground tile on screen, in place of any far tile there.
 * Returns null if it was removed in the meantime.
 */
async function showGroundTile(
  group: THREE.Group,
  tileX: number,
  tileY: number,
  tileZ: number,
  key: string,
  bridgesIn3d: boolean
): Promise<THREE.Group | null> {
  const isCurrent = (): boolean => activeTiles.get(key)?.group === group;
  if (bridgesIn3d && isCurrent()) {
    // This ground has no bridges painted on. If a far tile already shows them,
    // keep that until the 3D ones are ready. Otherwise they arrive after the
    // buildings, because the same workers paint the ground of other tiles.
    const isAwaited = hasExpandedTile(tileX, tileY, tileZ);
    const roads = addRoadsToTile(group, tileX, tileY, tileZ, isCurrent, isAwaited);
    if (isAwaited) {
      await Promise.race([roads, new Promise(resolve => setTimeout(resolve, MAX_BRIDGE_WAIT))]);
    }
  }
  const scene = getScene();
  if (!scene || !isCurrent()) return null;

  scene.add(group);
  refreshSunShadow();

  // Promote: remove any expanded tile at this position (expanded tiles are terrain-only)
  // Core tiles have full features (buildings, etc), so they take precedence
  promoteExpandedToCore(tileX, tileY, tileZ);
  return group;
}

/**
 * Prepare a ground tile without showing it (runs with semaphore permit)
 */
async function createGroundForTileInner(
  tileX: number,
  tileY: number,
  tileZ: number,
  key: string,
  bridgesIn3d: boolean
): Promise<THREE.Group | null | typeof NEEDS_WORKERS> {
  // Start profiling this tile
  profiler.startTile(key);

  try {
    if (!getScene()) return null;

  const bounds = tileToBounds(tileX, tileY, tileZ);
  const cache = getCache();
  const overtureSources = getOvertureSources();
  const persistentCacheNamespace = createGroundTextureCacheNamespace({
    baseSource: overtureSources.base,
    transportationSource: overtureSources.transportation,
    textureSize: GROUND_TEXTURE.TEXTURE_SIZE,
    roadFieldSize: GROUND_TEXTURE.ROAD_FIELD_SIZE,
    includeNeighbors: !GROUND_TEXTURE.SKIP_NEIGHBOR_TILES,
    includeTransportation: true,
    omitBridges: bridgesIn3d,
    renderVersion: GROUND_TEXTURE_RENDER_VERSION,
  });

  // Try to get texture from in-memory cache first
  const textureKey = bridgesIn3d ? key : `${key}-bridges`;
  let texture = cache.get(textureKey);

  // If not in memory, try IndexedDB persistent cache
  if (!texture && isTextureCacheEnabled()) {
    try {
      const persistedTexture = await getCachedTexture(key, persistentCacheNamespace);
      if (persistedTexture) {
        // Rebuild the texture from its compressed copies
        const [bitmap, roads] = await Promise.all([
          blobToImageBitmap(persistedTexture.blob),
          decompressBytes(persistedTexture.roads),
        ]);
        texture = createGroundTexture({ bitmap, roads }, bounds);

        // Store in memory cache for faster subsequent access
        cache.set(textureKey, texture, bounds);
      }
    } catch (error) {
      // IndexedDB errors shouldn't block rendering
      console.warn('[TextureCache] Failed to restore from IndexedDB:', error);
    }
  }

  const fullPipelinePool = getFullPipelineWorkerPool();
  if (!texture && !fullPipelinePool.isReady) return NEEDS_WORKERS;

  // Track cache hit/miss for profiling
  if (texture) {
    profiler.recordCacheHit();
  } else {
    profiler.recordCacheMiss();
  }

  // Register tile for lazy feature picking
  // Features are only loaded when user enables feature picking in settings
  registerTileForLazyPicking(tileX, tileY, tileZ, key);

  if (!texture) {
    // Full pipeline: fetches, parses, renders all in worker (avoids structured clone overhead)
    profiler.startPhase(key, 'fullPipeline');
    const result = await fullPipelinePool.renderTile(
      tileX,
      tileY,
      tileZ,
      GROUND_TEXTURE.TEXTURE_SIZE,
      overtureSources.base,
      overtureSources.transportation,
      !GROUND_TEXTURE.SKIP_NEIGHBOR_TILES, // includeNeighbors
      true, // includeTransportation
      isTextureCacheEnabled(),
      GROUND_TEXTURE.ROAD_FIELD_SIZE,
      bridgesIn3d
    );
    if (result.blob && result.roadsBlob) {
      void cacheTexture(key, result.blob, result.roadsBlob, bounds, persistentCacheNamespace);
    }

    texture = createGroundTexture(result, bounds);
    profiler.endPhase(key, 'fullPipeline');

    cache.set(textureKey, texture, bounds);
  }

  // Create terrain-following quad
  const quad = new TerrainQuad(bounds, GROUND_TEXTURE.TERRAIN_QUAD_SEGMENTS);
  let quadTransferredToActiveTile = false;

  try {
    // Apply terrain elevation
    profiler.startPhase(key, 'terrainElevation');
    await applyTileElevation(quad, tileX, tileY, tileZ, bounds);
    profiler.endPhase(key, 'terrainElevation');

    // Apply ground texture
    if (!texture) {
      console.error(`Cannot apply texture for tile ${key}: texture is null`);
      return null;
    }
    quad.setTexture(texture);

    // Mark texture as in-use so it won't be evicted while bound to this tile
    cache.markInUse(textureKey);

    const mesh = quad.getMesh();

    // Create group
    const group = new THREE.Group();
    group.name = key;
    group.add(mesh);

    // Store in active tiles
    activeTiles.set(key, {
      group,
      quad,
      x: tileX,
      y: tileY,
      z: tileZ,
      key,
      textureKey,
    });
    quadTransferredToActiveTile = true;

    return group;
  } finally {
    if (!quadTransferredToActiveTile) {
      // The albedo is cache-owned even when elevation/material setup fails.
      quad.dispose({ disposeColorTexture: false });
    }
  }
  } finally {
    // Always end profiling, even if an error occurred
    profiler.endTile(key);
  }
}

/**
 * Remove a ground tile group from scene
 */
export function removeGroundGroup(group: THREE.Group): void {
  const key = group.name;
  const tileData = activeTiles.get(key);

  if (tileData) {
    // Unmark texture as in-use so it can be evicted if needed
    const cache = getCache();
    cache.unmarkInUse(tileData.textureKey);

    // Unregister from lazy feature picking
    unregisterTileForLazyPicking(key);

    // Clear promoted status so this position can become an expanded tile again
    demoteFromCore(tileData.x, tileData.y, tileData.z);

    removeRoadsFromTile(tileData.group);
    // The quad owns geometry/material/elevation. The albedo remains cache-owned.
    tileData.quad.dispose({ disposeColorTexture: false });

    activeTiles.delete(key);
  }

  const scene = getScene();
  if (scene) {
    scene.remove(group);
  }
}

/**
 * Check if a ground tile exists for given coordinates
 */
export function hasGroundTile(tileX: number, tileY: number, tileZ: number): boolean {
  const key = `ground-${tileZ}/${tileX}/${tileY}`;
  return activeTiles.has(key);
}

/**
 * Get count of active ground tiles
 */
export function getActiveGroundTileCount(): number {
  return activeTiles.size;
}

/**
 * Evict distant textures from cache based on player position
 * @param lng Player longitude
 * @param lat Player latitude
 * @param maxDistance Maximum distance in degrees before eviction
 */
export function evictDistantGroundTextures(lng: number, lat: number, maxDistance: number = 0.1): number {
  const cache = getCache();
  return cache.evictDistant(lng, lat, maxDistance);
}

/**
 * Clear all ground tiles and textures
 */
export function clearAllGroundTiles(): void {
  const scene = getScene();
  const cache = textureCache;

  for (const [key, tileData] of activeTiles) {
    // Mirror removeGroundGroup's non-render state cleanup for bulk removal.
    cache?.unmarkInUse(tileData.textureKey);
    unregisterTileForLazyPicking(key);
    demoteFromCore(tileData.x, tileData.y, tileData.z);

    if (scene) {
      scene.remove(tileData.group);
    }

    removeRoadsFromTile(tileData.group);
    // The cache is cleared below and remains the sole albedo owner.
    tileData.quad.dispose({ disposeColorTexture: false });
  }

  activeTiles.clear();

  // Clear texture cache
  if (textureCache) {
    textureCache.clear();
  }
}

/**
 * Get cache statistics
 */
export function getGroundCacheStats(): { activeTiles: number; cachedTextures: number } {
  return {
    activeTiles: activeTiles.size,
    cachedTextures: textureCache?.size ?? 0,
  };
}
