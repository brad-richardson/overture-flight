import { getTerrainHeight } from './elevation.js';
import { ELEVATION } from './constants.js';
import { geoToWorld } from './scene.js';
import type { PlaneState } from './plane.js';
import { cellRange, type PackedColliders } from './building-colliders.js';

export const BUILDING_COLLISION_ENABLED = true;

const SEGMENT_EPSILON = 1e-9;

export interface CollisionPoint {
  x: number;
  y: number;
  z: number;
}

interface Box {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** A building's outline as flattened x/z pairs, standing between two heights. */
export interface BuildingPrism extends Box {
  outerRing: ArrayLike<number>;
  holes: readonly ArrayLike<number>[];
}

/**
 * Collision result interface
 */
export interface CollisionResult {
  collided: boolean;
  type?: 'ground' | 'terrain' | 'building';
  height?: number;
}

/**
 * Test a finite 3D segment against an axis-aligned box using the slab method.
 * Exported as a pure helper so the tunnelling behavior can be unit-tested.
 */
export function segmentIntersectsAABB(
  start: CollisionPoint,
  end: CollisionPoint,
  bounds: Box
): boolean {
  let tMin = 0;
  let tMax = 1;

  let delta = end.x - start.x;
  if (Math.abs(delta) < SEGMENT_EPSILON) {
    if (start.x < bounds.minX || start.x > bounds.maxX) return false;
  } else {
    let entry = (bounds.minX - start.x) / delta;
    let exit = (bounds.maxX - start.x) / delta;
    if (entry > exit) {
      const swap = entry;
      entry = exit;
      exit = swap;
    }
    tMin = Math.max(tMin, entry);
    tMax = Math.min(tMax, exit);
    if (tMin > tMax) return false;
  }

  delta = end.y - start.y;
  if (Math.abs(delta) < SEGMENT_EPSILON) {
    if (start.y < bounds.minY || start.y > bounds.maxY) return false;
  } else {
    let entry = (bounds.minY - start.y) / delta;
    let exit = (bounds.maxY - start.y) / delta;
    if (entry > exit) {
      const swap = entry;
      entry = exit;
      exit = swap;
    }
    tMin = Math.max(tMin, entry);
    tMax = Math.min(tMax, exit);
    if (tMin > tMax) return false;
  }

  delta = end.z - start.z;
  if (Math.abs(delta) < SEGMENT_EPSILON) {
    if (start.z < bounds.minZ || start.z > bounds.maxZ) return false;
  } else {
    let entry = (bounds.minZ - start.z) / delta;
    let exit = (bounds.maxZ - start.z) / delta;
    if (entry > exit) {
      const swap = entry;
      entry = exit;
      exit = swap;
    }
    tMin = Math.max(tMin, entry);
    tMax = Math.min(tMax, exit);
    if (tMin > tMax) return false;
  }

  return true;
}

interface HorizontalPoint {
  x: number;
  z: number;
}

const FOOTPRINT_EPSILON = 1e-7;

function pointOnHorizontalSegment(
  point: HorizontalPoint,
  start: HorizontalPoint,
  end: HorizontalPoint
): boolean {
  const cross = (point.z - start.z) * (end.x - start.x)
    - (point.x - start.x) * (end.z - start.z);
  if (Math.abs(cross) > FOOTPRINT_EPSILON) return false;

  return point.x >= Math.min(start.x, end.x) - FOOTPRINT_EPSILON
    && point.x <= Math.max(start.x, end.x) + FOOTPRINT_EPSILON
    && point.z >= Math.min(start.z, end.z) - FOOTPRINT_EPSILON
    && point.z <= Math.max(start.z, end.z) + FOOTPRINT_EPSILON;
}

/** 0 = outside, 1 = inside, 2 = on a wall/edge. */
function classifyPointInRing(point: HorizontalPoint, ring: ArrayLike<number>): 0 | 1 | 2 {
  const vertexCount = Math.floor(ring.length / 2);
  if (vertexCount < 3) return 0;

  let inside = false;
  for (let i = 0, j = vertexCount - 1; i < vertexCount; j = i++) {
    const current = { x: ring[i * 2], z: ring[i * 2 + 1] };
    const previous = { x: ring[j * 2], z: ring[j * 2 + 1] };

    if (pointOnHorizontalSegment(point, previous, current)) return 2;

    const crossesRay = (current.z > point.z) !== (previous.z > point.z);
    if (crossesRay) {
      const crossingX = previous.x
        + ((point.z - previous.z) * (current.x - previous.x))
          / (current.z - previous.z);
      if (crossingX > point.x) inside = !inside;
    }
  }

  return inside ? 1 : 0;
}

function pointInBuildingFootprint(
  point: HorizontalPoint,
  collider: BuildingPrism
): boolean {
  const outerClassification = classifyPointInRing(point, collider.outerRing);
  if (outerClassification === 0) return false;
  if (outerClassification === 2) return true;

  for (const hole of collider.holes) {
    const holeClassification = classifyPointInRing(point, hole);
    if (holeClassification === 2) return true; // Inner walls are solid.
    if (holeClassification === 1) return false;
  }

  return true;
}

function orientation(a: HorizontalPoint, b: HorizontalPoint, c: HorizontalPoint): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function horizontalSegmentsIntersect(
  a: HorizontalPoint,
  b: HorizontalPoint,
  c: HorizontalPoint,
  d: HorizontalPoint
): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);

  if (
    ((o1 > FOOTPRINT_EPSILON && o2 < -FOOTPRINT_EPSILON)
      || (o1 < -FOOTPRINT_EPSILON && o2 > FOOTPRINT_EPSILON))
    && ((o3 > FOOTPRINT_EPSILON && o4 < -FOOTPRINT_EPSILON)
      || (o3 < -FOOTPRINT_EPSILON && o4 > FOOTPRINT_EPSILON))
  ) {
    return true;
  }

  if (Math.abs(o1) <= FOOTPRINT_EPSILON && pointOnHorizontalSegment(c, a, b)) return true;
  if (Math.abs(o2) <= FOOTPRINT_EPSILON && pointOnHorizontalSegment(d, a, b)) return true;
  if (Math.abs(o3) <= FOOTPRINT_EPSILON && pointOnHorizontalSegment(a, c, d)) return true;
  if (Math.abs(o4) <= FOOTPRINT_EPSILON && pointOnHorizontalSegment(b, c, d)) return true;
  return false;
}

function horizontalSegmentIntersectsRing(
  start: HorizontalPoint,
  end: HorizontalPoint,
  ring: ArrayLike<number>
): boolean {
  const vertexCount = Math.floor(ring.length / 2);
  if (vertexCount < 3) return false;

  for (let i = 0, j = vertexCount - 1; i < vertexCount; j = i++) {
    const edgeStart = { x: ring[j * 2], z: ring[j * 2 + 1] };
    const edgeEnd = { x: ring[i * 2], z: ring[i * 2 + 1] };
    if (horizontalSegmentsIntersect(start, end, edgeStart, edgeEnd)) return true;
  }

  return false;
}

function getVerticalSlabInterval(
  startY: number,
  endY: number,
  minY: number,
  maxY: number
): [number, number] | null {
  const deltaY = endY - startY;
  if (Math.abs(deltaY) < SEGMENT_EPSILON) {
    return startY >= minY && startY <= maxY ? [0, 1] : null;
  }

  let entry = (minY - startY) / deltaY;
  let exit = (maxY - startY) / deltaY;
  if (entry > exit) [entry, exit] = [exit, entry];

  const tMin = Math.max(0, entry);
  const tMax = Math.min(1, exit);
  return tMin <= tMax ? [tMin, tMax] : null;
}

/** Swept point against the collider's vertical polygonal prism. */
export function segmentIntersectsBuilding(
  start: CollisionPoint,
  end: CollisionPoint,
  collider: BuildingPrism
): boolean {
  if (!segmentIntersectsAABB(start, end, collider)) return false;

  const verticalInterval = getVerticalSlabInterval(
    start.y,
    end.y,
    collider.minY,
    collider.maxY
  );
  if (!verticalInterval) return false;

  const horizontalPointAt = (t: number): HorizontalPoint => ({
    x: start.x + (end.x - start.x) * t,
    z: start.z + (end.z - start.z) * t,
  });
  const horizontalStart = horizontalPointAt(verticalInterval[0]);
  const horizontalEnd = horizontalPointAt(verticalInterval[1]);

  if (
    pointInBuildingFootprint(horizontalStart, collider)
    || pointInBuildingFootprint(horizontalEnd, collider)
    || horizontalSegmentIntersectsRing(horizontalStart, horizontalEnd, collider.outerRing)
  ) {
    return true;
  }

  return collider.holes.some(hole =>
    horizontalSegmentIntersectsRing(horizontalStart, horizontalEnd, hole)
  );
}

/**
 * How far along the segment it first meets a building's walls, roof or underside,
 * from 0 at the start to 1 at the end. Null when it misses.
 * The segment must cross its box.
 */
function findBuildingEntry(
  start: CollisionPoint,
  end: CollisionPoint,
  collider: BuildingPrism
): number | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  let nearest = Infinity;

  if (Math.abs(dy) > SEGMENT_EPSILON) {
    const t = ((dy < 0 ? collider.maxY : collider.minY) - start.y) / dy;
    if (t >= 0 && t <= 1
      && pointInBuildingFootprint({ x: start.x + dx * t, z: start.z + dz * t }, collider)) {
      nearest = t;
    }
  }

  for (const ring of [collider.outerRing, ...collider.holes]) {
    const vertexCount = Math.floor(ring.length / 2);
    for (let i = 0, j = vertexCount - 1; i < vertexCount; j = i++) {
      const wallX = ring[i * 2] - ring[j * 2];
      const wallZ = ring[i * 2 + 1] - ring[j * 2 + 1];
      const cross = dx * wallZ - dz * wallX;
      if (Math.abs(cross) < SEGMENT_EPSILON) continue;
      const toWallX = ring[j * 2] - start.x;
      const toWallZ = ring[j * 2 + 1] - start.z;
      const t = (toWallX * wallZ - toWallZ * wallX) / cross;
      const alongWall = (toWallX * dz - toWallZ * dx) / cross;
      if (t < 0 || t >= nearest || alongWall < 0 || alongWall > 1) continue;
      const y = start.y + dy * t;
      if (y >= collider.minY && y <= collider.maxY) nearest = t;
    }
  }
  return nearest <= 1 ? nearest : null;
}

const boxScratch: Box = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };

/** Only good until the next call, so that checking every frame creates no garbage. */
function readBox({ bounds }: PackedColliders, building: number): Box {
  const i = building * 6;
  boxScratch.minX = bounds[i];
  boxScratch.minY = bounds[i + 1];
  boxScratch.minZ = bounds[i + 2];
  boxScratch.maxX = bounds[i + 3];
  boxScratch.maxY = bounds[i + 4];
  boxScratch.maxZ = bounds[i + 5];
  return boxScratch;
}

function readPrism(tile: PackedColliders, building: number): BuildingPrism {
  const { points, ringStarts, buildingRings } = tile;
  const rings: Float64Array[] = [];
  for (let ring = buildingRings[building]; ring < buildingRings[building + 1]; ring++) {
    rings.push(points.subarray(ringStarts[ring], ringStarts[ring + 1]));
  }
  const [outerRing, ...holes] = rings;
  return { ...readBox(tile, building), outerRing, holes };
}

/** The buildings of every loaded tile, in the order the tiles arrived. */
const buildingTiles = new Map<string, PackedColliders>();

/** The first building found on the segment, which need not be the nearest. */
function findIntersection(start: CollisionPoint, end: CollisionPoint): Box | null {
  const range = cellRange({
    minX: Math.min(start.x, end.x),
    minZ: Math.min(start.z, end.z),
    maxX: Math.max(start.x, end.x),
    maxZ: Math.max(start.z, end.z),
  });

  for (let cellX = range.minX; cellX <= range.maxX; cellX++) {
    for (let cellZ = range.minZ; cellZ <= range.maxZ; cellZ++) {
      for (const tile of buildingTiles.values()) {
        const column = cellX - tile.grid.minX;
        const row = cellZ - tile.grid.minZ;
        if (column < 0 || row < 0 || column >= tile.grid.columns || row >= tile.grid.rows) continue;

        const cell = row * tile.grid.columns + column;
        for (let i = tile.cellStarts[cell]; i < tile.cellStarts[cell + 1]; i++) {
          const building = tile.cellBuildings[i];
          if (!segmentIntersectsAABB(start, end, readBox(tile, building))) continue;
          const prism = readPrism(tile, building);
          if (segmentIntersectsBuilding(start, end, prism)) return prism;
        }
      }
    }
  }

  return null;
}

/** Checks every building, which is fine for a click but not for every frame. */
function findNearestEntry(start: CollisionPoint, end: CollisionPoint): number | null {
  let nearest: number | null = null;
  for (const tile of buildingTiles.values()) {
    const count = tile.bounds.length / 6;
    for (let building = 0; building < count; building++) {
      if (!segmentIntersectsAABB(start, end, readBox(tile, building))) continue;
      const entry = findBuildingEntry(start, end, readPrism(tile, building));
      if (entry !== null && (nearest === null || entry < nearest)) nearest = entry;
    }
  }
  return nearest;
}

let previousCollisionPosition: CollisionPoint | null = null;
let buildingCollisionsSuppressedUntilClear = false;

/** Register the buildings of a loaded tile. */
export function registerBuildingColliders(tileKey: string, colliders: PackedColliders | null): void {
  buildingTiles.delete(tileKey); // So that a tile loaded again counts as the latest
  if (colliders) buildingTiles.set(tileKey, colliders);
}

/** Remove all building bounds owned by an unloaded tile. */
export function unregisterBuildingColliders(tileKey: string): void {
  buildingTiles.delete(tileKey);
}

/** Where a line of sight first meets a loaded building, or null. */
export function findBuildingInSight(start: CollisionPoint, end: CollisionPoint): CollisionPoint | null {
  const t = findNearestEntry(start, end);
  if (t === null) return null;
  return {
    x: start.x + (end.x - start.x) * t,
    y: start.y + (end.y - start.y) * t,
    z: start.z + (end.z - start.z) * t,
  };
}

/** Clear every loaded building bound, used when replacing the whole local world. */
export function clearBuildingColliders(): void {
  buildingTiles.clear();
  buildingCollisionsSuppressedUntilClear = false;
}

/**
 * Ignore building hits after a building crash until the respawned plane is no
 * longer inside a loaded collider. Terrain collision remains active.
 */
export function suppressBuildingCollisionsUntilClear(): void {
  buildingCollisionsSuppressedUntilClear = true;
}

/**
 * Forget the previous frame position after a teleport or respawn. The next
 * collision check starts a fresh sweep at the new position.
 */
export function resetCollisionSweep(): void {
  previousCollisionPosition = null;
}

/**
 * Check if plane has collided with terrain or buildings.
 * Uses elevation data for accurate ground collision detection.
 */
export function checkCollision(planeState: PlaneState): boolean {
  return checkCollisionDetailed(planeState).collided;
}

/**
 * Check collision with detailed information. Building checks sweep from the
 * previous checked position to prevent a fast plane tunnelling between frames.
 */
export function checkCollisionDetailed(planeState: PlaneState): CollisionResult {
  const { lng, lat, altitude } = planeState;
  const currentWorldPosition = geoToWorld(lng, lat, altitude);
  const sweepStart = previousCollisionPosition ?? currentWorldPosition;
  previousCollisionPosition = { ...currentWorldPosition };

  // Preserve the existing terrain collision behavior at the current position.
  let groundHeight = 0;
  if (ELEVATION.TERRAIN_ENABLED) {
    groundHeight = getTerrainHeight(lng, lat) * ELEVATION.VERTICAL_EXAGGERATION;
  }

  if (altitude <= groundHeight) {
    return {
      collided: true,
      type: groundHeight > 0 ? 'terrain' : 'ground',
      height: groundHeight,
    };
  }

  if (BUILDING_COLLISION_ENABLED) {
    if (buildingCollisionsSuppressedUntilClear) {
      const stillInside = findIntersection(
        currentWorldPosition,
        currentWorldPosition
      );
      if (stillInside) {
        return { collided: false };
      }
      buildingCollisionsSuppressedUntilClear = false;
      // Do not sweep from the last suppressed point inside the building to the
      // first clear point outside it. The next frame starts fully outside.
      return { collided: false };
    }

    const buildingHit = findIntersection(sweepStart, currentWorldPosition);
    if (buildingHit) {
      return {
        collided: true,
        type: 'building',
        height: buildingHit.maxY,
      };
    }
  }

  return { collided: false };
}

/**
 * Get the ground height at a specific location
 * Useful for UI display or spawn point calculation
 */
export function getGroundHeight(lng: number, lat: number): number {
  if (!ELEVATION.TERRAIN_ENABLED) {
    return 0;
  }
  return getTerrainHeight(lng, lat) * ELEVATION.VERTICAL_EXAGGERATION;
}
