import type {
  SceneOrigin,
  BuildingFeatureInput,
  CreateBuildingGeometryPayload,
  CreateBuildingGeometryResult,
  BuildingGeometryBuffers,
  BuildingColliderBounds,
  ElevationConfig,
} from './types.js';
import { generateSeed, getBuildingCategory, seededRandom } from '../building-colors.js';
import { estimateHeight, getBuildingStyle, regionAt, type BuildingStyle } from '../building-style.js';
import { createBuildingGeometryWriter, type BuildingExtrusion } from './building-extruder.js';
import { getColliderTransferables, packColliders } from '../building-colliders.js';
import { fitFootprintBox, signedArea, type Point } from '../roof-shapes.js';
import {
  clampMercatorLatitude,
  normalizeLongitude,
  shortestLongitudeDelta,
} from '../geo.js';

interface CachedElevationTile {
  heights: Float32Array;
  bounds: { west: number; east: number; north: number; south: number };
}
const elevationCache = new Map<string, CachedElevationTile>();

function lngLatToTile(lng: number, lat: number, zoom: number): [number, number] {
  const n = Math.pow(2, zoom);
  const x = Math.floor(((normalizeLongitude(lng) + 180) / 360) * n);
  const latRad = (clampMercatorLatitude(lat) * Math.PI) / 180;
  const rawY = Math.floor((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2 * n);
  return [x, Math.max(0, Math.min(n - 1, rawY))];
}
function tileToBounds(x: number, y: number, zoom: number) {
  const n = Math.pow(2, zoom);
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const north = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * (180 / Math.PI);
  const south = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * (180 / Math.PI);
  return { west, east, north, south };
}
function decodeTerrarium(r: number, g: number, b: number, offset: number) {
  return (r * 256 + g + b / 256) - offset;
}
async function fetchElevationTile(x: number, y: number, config: ElevationConfig) {
  const key = `${config.zoom}/${x}/${y}`;
  const cached = elevationCache.get(key);
  if (cached) return cached;
  const url = config.urlTemplate.replace('{z}', config.zoom.toString()).replace('{x}', x.toString()).replace('{y}', y.toString());
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(config.tileSize, config.tileSize);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0, config.tileSize, config.tileSize);
    const imageData = ctx.getImageData(0, 0, config.tileSize, config.tileSize);
    const heights = new Float32Array(config.tileSize * config.tileSize);
    for (let i = 0; i < config.tileSize * config.tileSize; i++) {
      const r = imageData.data[i * 4];
      const g = imageData.data[i * 4 + 1];
      const b = imageData.data[i * 4 + 2];
      heights[i] = decodeTerrarium(r, g, b, config.terrariumOffset);
    }
    const bounds = tileToBounds(x, y, config.zoom);
    const tile: CachedElevationTile = { heights, bounds };
    elevationCache.set(key, tile);
    return tile;
  } catch { return null; }
}
function bilinearInterpolate(heights: Float32Array, gridX: number, gridY: number, gridSize: number) {
  const clampedX = Math.max(0, Math.min(gridSize - 1, gridX));
  const clampedY = Math.max(0, Math.min(gridSize - 1, gridY));
  const x0 = Math.floor(clampedX);
  const y0 = Math.floor(clampedY);
  const x1 = Math.min(x0 + 1, gridSize - 1);
  const y1 = Math.min(y0 + 1, gridSize - 1);
  const fx = clampedX - x0;
  const fy = clampedY - y0;
  const h00 = heights[y0 * gridSize + x0];
  const h10 = heights[y0 * gridSize + x1];
  const h01 = heights[y1 * gridSize + x0];
  const h11 = heights[y1 * gridSize + x1];
  const corners = [h00, h10, h01, h11];
  const validCorners = corners.filter(h => !Number.isNaN(h));
  if (validCorners.length === 0) return 0;
  if (validCorners.length < 4) {
    const avg = validCorners.reduce((a, b) => a + b, 0) / validCorners.length;
    const h00Safe = Number.isNaN(h00) ? avg : h00;
    const h10Safe = Number.isNaN(h10) ? avg : h10;
    const h01Safe = Number.isNaN(h01) ? avg : h01;
    const h11Safe = Number.isNaN(h11) ? avg : h11;
    return h00Safe * (1 - fx) * (1 - fy) + h10Safe * fx * (1 - fy) + h01Safe * (1 - fx) * fy + h11Safe * fx * fy;
  }
  return h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy;
}
function getTerrainHeightFromCache(lng: number, lat: number, config: ElevationConfig) {
  const [tileX, tileY] = lngLatToTile(lng, lat, config.zoom);
  const key = `${config.zoom}/${tileX}/${tileY}`;
  const cached = elevationCache.get(key);
  if (!cached) return 0;
  const { heights, bounds } = cached;
  const relX = (lng - bounds.west) / (bounds.east - bounds.west);
  const relY = (bounds.north - lat) / (bounds.north - bounds.south);
  const gridX = relX * (config.tileSize - 1);
  const gridY = relY * (config.tileSize - 1);
  const height = bilinearInterpolate(heights, gridX, gridY, config.tileSize);
  return Number.isNaN(height) ? 0 : height;
}
async function prefetchElevationTiles(features: BuildingFeatureInput[], config: ElevationConfig) {
  const neededTiles = new Set<string>();
  for (const feature of features) {
    const polygons = feature.type === 'Polygon' ? [feature.coordinates as number[][][]] : feature.coordinates as number[][][][];
    for (const polygon of polygons) {
      const outerRing = polygon[0];
      if (!outerRing) continue;
      for (const coord of outerRing) {
        const [tileX, tileY] = lngLatToTile(coord[0], coord[1], config.zoom);
        neededTiles.add(`${tileX}/${tileY}`);
      }
    }
  }
  const fetchPromises: Promise<CachedElevationTile | null>[] = [];
  for (const tileKey of neededTiles) {
    const [x, y] = tileKey.split('/').map(Number);
    fetchPromises.push(fetchElevationTile(x, y, config));
  }
  await Promise.all(fetchPromises);
}
function computeTerrainHeights(coordinates: number[][][] | number[][][][], type: 'Polygon' | 'MultiPolygon', config: ElevationConfig): [number, number] {
  const coords = type === 'Polygon' ? [coordinates as number[][][]] : coordinates as number[][][][];
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  let validCount = 0;
  for (const polygon of coords) {
    const outerRing = polygon[0];
    if (!outerRing) continue;
    for (const coord of outerRing) {
      const h = getTerrainHeightFromCache(coord[0], coord[1], config);
      if (!Number.isNaN(h)) {
        minHeight = Math.min(minHeight, h);
        maxHeight = Math.max(maxHeight, h);
        validCount++;
      }
    }
  }
  if (validCount === 0) return [0, 0];
  return [minHeight, maxHeight];
}

const LOD_LOW = 2;
const BUILDING_TERRAIN_OFFSET = 0.5;
const SLOPE_COMPENSATION_FACTOR = 0.3;
const MIN_BUILDING_AREA_FAR = 50;

function geoToWorld(lng: number, lat: number, altitude: number, origin: SceneOrigin) {
  const x = shortestLongitudeDelta(origin.lng, lng) * origin.metersPerDegLng;
  const z = -(clampMercatorLatitude(lat) - origin.lat) * origin.metersPerDegLat;
  const y = altitude;
  return { x, y, z };
}
// A building_part whose base sits at or below this height (meters) is treated as
// reaching the ground, so its parent `building` outline can stay skipped.
const GROUND_EPS = 0.5;

interface BuildingPartInfo {
  /** Representative point (lng/lat) of the part footprint. */
  cx: number;
  cy: number;
  /** Elevation of the part base above ground; 0 when it reaches the ground. */
  minHeight: number;
}

function getOuterRings(feature: BuildingFeatureInput): number[][][] {
  if (feature.type === 'Polygon') {
    const poly = feature.coordinates as number[][][];
    return poly[0] ? [poly[0]] : [];
  }
  const multi = feature.coordinates as number[][][][];
  const rings: number[][][] = [];
  for (const poly of multi) if (poly[0]) rings.push(poly[0]);
  return rings;
}

/** Collect footprint centroid + base height for every building_part feature. */
function collectBuildingPartInfos(features: BuildingFeatureInput[]): BuildingPartInfo[] {
  const infos: BuildingPartInfo[] = [];
  for (const f of features) {
    if (f.layer !== 'building_part') continue;
    let sx = 0, sy = 0, count = 0;
    for (const ring of getOuterRings(f)) {
      for (const coord of ring) { sx += coord[0]; sy += coord[1]; count++; }
    }
    if (count === 0) continue;
    const minHeight = typeof f.properties.min_height === 'number' && f.properties.min_height > 0
      ? f.properties.min_height
      : 0;
    infos.push({ cx: sx / count, cy: sy / count, minHeight });
  }
  return infos;
}

/** Ray-casting point-in-polygon against a single ring (lng/lat). */
function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) && (lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Decide how to render the outline of a `has_parts` building. Overture models
 * some landmarks (bell towers, domes, spires) as a `has_parts` building outline
 * plus only the FLOATING upper `building_part`s, with no ground-level part.
 * Skipping the outline then drops the entire shaft and leaves a slab floating in
 * the air (e.g. Giotto's Campanile: an 80-84.75m belfry over an 85m tower). When
 * a part already reaches the ground (e.g. the Empire State Building) the parts
 * describe the full massing, so the outline is correctly skipped to preserve
 * their detail.
 *
 * Returns the height to extrude the outline to (ground -> lowest floating part
 * base), or null to skip the outline as before.
 */
function computeUnsupportedShaftTop(
  building: BuildingFeatureInput,
  partInfos: BuildingPartInfo[]
): number | null {
  const rings = getOuterRings(building);
  if (rings.length === 0) return null;
  let lowestFloatingBase = Infinity;
  for (const part of partInfos) {
    let inside = false;
    for (const ring of rings) {
      if (pointInRing(part.cx, part.cy, ring)) { inside = true; break; }
    }
    if (!inside) continue;
    // A part reaching the ground means the parts cover the base: keep skipping.
    if (part.minHeight <= GROUND_EPS) return null;
    lowestFloatingBase = Math.min(lowestFloatingBase, part.minHeight);
  }
  return Number.isFinite(lowestFloatingBase) ? lowestFloatingBase : null;
}

/** How far walls reach below the lowest terrain sample, so slopes never show a gap. */
const FOUNDATION_DEPTH = 1;
/** Meters a corner may sit off a straight wall and still be dropped. */
const MAX_STRAIGHT_OFFSET = 0.2;

/** Project a ring to scene meters, without the repeated last point. */
function projectRing(ring: number[][] | undefined, origin: SceneOrigin): Point[] {
  const points: Point[] = [];
  if (!ring) return points;
  for (const coord of ring) {
    const { x, z } = geoToWorld(coord[0], coord[1], 0, origin);
    const last = points[points.length - 1];
    if (last && Math.abs(last.x - x) < 0.01 && Math.abs(last.z - z) < 0.01) continue;
    points.push({ x, z });
  }
  const first = points[0];
  const last = points[points.length - 1];
  if (points.length > 1 && Math.abs(first.x - last.x) < 0.01 && Math.abs(first.z - last.z) < 0.01) points.pop();
  return dropStraightPoints(points);
}

/** Remove corners that bend a wall by less than anyone could see from the air. */
function dropStraightPoints(points: Point[]): Point[] {
  const kept: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    const from = kept[kept.length - 1] ?? points[points.length - 1];
    const p = points[i];
    const to = points[(i + 1) % points.length];
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dz);
    const offset = Math.abs((p.x - from.x) * dz - (p.z - from.z) * dx) / length;
    if (length > 0.01 && offset < MAX_STRAIGHT_OFFSET && points.length - i + kept.length > 3) continue;
    kept.push(p);
  }
  return kept;
}

/** Buildings that have parts, by id. */
function collectParents(features: BuildingFeatureInput[]): Map<string, BuildingFeatureInput> {
  const parents = new Map<string, BuildingFeatureInput>();
  for (const feature of features) {
    const { id, has_parts: hasParts } = feature.properties;
    if (hasParts === true && id !== undefined) parents.set(String(id), feature);
  }
  return parents;
}

/** Parts rarely say what they are; take the use and materials of their building. */
function inheritLook(
  part: BuildingFeatureInput['properties'],
  parent: BuildingFeatureInput['properties']
): BuildingFeatureInput['properties'] {
  const { subtype, class: buildingClass, facade_color, facade_material, roof_color, roof_material } = parent;
  return { subtype, class: buildingClass, facade_color, facade_material, roof_color, roof_material, ...part };
}

/** A height from the data, or null when there is none. */
function getTaggedHeight(props: BuildingFeatureInput['properties']): number | null {
  if (typeof props.height === 'number' && props.height > 0) return props.height;
  if (typeof props.num_floors === 'number' && props.num_floors > 0) return props.num_floors * 3.2;
  return null;
}

interface ProjectedPolygon {
  outer: Point[];
  holes: Point[][];
  area: number;
}

/** Project a polygon, wound so walls face outward. Null when it is too small to draw. */
function projectPolygon(
  polygon: number[][][],
  origin: SceneOrigin,
  lodLevel: number
): ProjectedPolygon | null {
  const outer = projectRing(polygon?.[0], origin);
  if (outer.length < 3) return null;
  const signed = signedArea(outer);
  const area = Math.abs(signed);
  if (area < 1 || (lodLevel === LOD_LOW && area < MIN_BUILDING_AREA_FAR)) return null;
  if (signed < 0) outer.reverse();

  const holes: Point[][] = [];
  if (lodLevel !== LOD_LOW) {
    for (let i = 1; i < polygon.length; i++) {
      const hole = projectRing(polygon[i], origin);
      if (hole.length < 3) continue;
      const holeArea = signedArea(hole);
      if (Math.abs(holeArea) < 1) continue;
      if (holeArea > 0) hole.reverse();
      holes.push(hole);
    }
  }
  return { outer, holes, area };
}

export async function buildBuildingGeometry(payload: CreateBuildingGeometryPayload): Promise<CreateBuildingGeometryResult> {
  const { features, origin, lodLevel, defaultHeight, elevationConfig, verticalExaggeration, fullDetail, skipColliders } = payload;
  if (elevationConfig) await prefetchElevationTiles(features, elevationConfig);
  const writer = createBuildingGeometryWriter();
  const colliders: BuildingColliderBounds[] = [];
  let buildingsProcessed = 0;
  let buildingsSkipped = 0;

  const partInfos = collectBuildingPartInfos(features);
  const parents = collectParents(features);

  for (let i = 0; i < features.length; i++) {
    const feature = features[i];
    if (feature.properties.is_underground) { buildingsSkipped++; continue; }

    const isPart = feature.layer === 'building_part';
    const parent = isPart ? parents.get(String(feature.properties.building_id)) : undefined;
    const taggedHeight = getTaggedHeight(feature.properties);
    let height = taggedHeight ?? (parent && getTaggedHeight(parent.properties)) ?? defaultHeight;
    let minHeight = typeof feature.properties.min_height === 'number' && feature.properties.min_height > 0
      ? feature.properties.min_height
      : 0;

    if (feature.properties.has_parts === true) {
      // Render the outline as a ground-up shaft only when its parts float with no
      // ground coverage; otherwise keep skipping so the parts carry the massing.
      const shaftTop = computeUnsupportedShaftTop(feature, partInfos);
      if (shaftTop === null) { buildingsSkipped++; continue; }
      height = shaftTop;
      minHeight = 0;
    } else if (minHeight > 0 && height <= minHeight) {
      // Overture encodes `height` as the absolute top of a part above ground and
      // `min_height` as its base. A missing/degenerate height would extrude the
      // part inverted into a thin slab floating at min_height; give it a positive
      // extent above its base instead.
      height = minHeight + defaultHeight;
    }

    const polygons = feature.type === 'Polygon' ? [feature.coordinates as number[][][]] : feature.coordinates as number[][][][];
    const anchor = polygons[0]?.[0]?.[0];
    if (!anchor) { buildingsSkipped++; continue; }

    let terrainHeight = 0;
    let terrainSlope = 0;
    if (elevationConfig) {
      const [minH, maxH] = computeTerrainHeights(
        // Parts stand on their building's ground, or stacked parts come apart on a slope
        (parent ?? feature).coordinates, (parent ?? feature).type, elevationConfig
      );
      terrainHeight = minH;
      terrainSlope = maxH - minH;
    }
    const lowest = terrainHeight * verticalExaggeration;
    const baseY = lowest + BUILDING_TERRAIN_OFFSET + terrainSlope * SLOPE_COMPENSATION_FACTOR;

    for (const polygon of polygons) {
      const projected = projectPolygon(polygon, origin, lodLevel);
      if (!projected) { buildingsSkipped++; continue; }
      const { outer, holes, area } = projected;

      if (taggedHeight === null && !isPart && feature.properties.has_parts !== true) {
        height = minHeight + estimateHeight(
          regionAt(anchor[0], anchor[1]),
          getBuildingCategory(feature),
          String(feature.properties.class ?? '').toLowerCase(),
          area,
          seededRandom(generateSeed(feature) + 1)()
        );
      }

      const box = fitFootprintBox(outer);
      const style: BuildingStyle = getBuildingStyle(
        parent ? { ...feature, properties: inheritLook(feature.properties, parent.properties) } : feature,
        {
          lng: anchor[0],
          lat: anchor[1],
          area,
          fill: box.fill,
          aspect: box.halfU / Math.max(0.1, box.halfV),
          hasHoles: holes.length > 0,
        },
        height - minHeight,
        fullDetail === true
      );
      const floating = minHeight > 0;
      const extrusion: BuildingExtrusion = {
        outer,
        holes,
        area,
        box,
        style,
        bottomY: floating ? baseY + minHeight : lowest - FOUNDATION_DEPTH,
        baseY: baseY + minHeight,
        topY: baseY + height,
        floating,
        seed: generateSeed(feature),
        simple: lodLevel === LOD_LOW,
        fullDetail: fullDetail === true && lodLevel !== LOD_LOW,
      };
      if (!writer.addBuilding(extrusion)) { buildingsSkipped++; continue; }

      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of outer) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      colliders.push({
        minX, maxX, minZ, maxZ,
        minY: extrusion.bottomY,
        maxY: extrusion.topY,
        outerRing: outer.flatMap(p => [p.x, p.z]),
        holes: holes.map(hole => hole.flatMap(p => [p.x, p.z])),
      });
      buildingsProcessed++;
    }
  }

  const geometry: BuildingGeometryBuffers | null = writer.finish();
  if (!geometry) {
    return { geometry: null, colliders: null, stats: { buildingsProcessed: 0, buildingsSkipped, totalVertices: 0, totalTriangles: 0 } };
  }

  return {
    geometry,
    colliders: skipColliders ? null : packColliders(colliders),
    stats: { buildingsProcessed, buildingsSkipped, totalVertices: geometry.positions.length / 3, totalTriangles: geometry.indices.length / 3 },
  };
}

export function getBuildingTransferables(result: CreateBuildingGeometryResult): ArrayBuffer[] {
  if (!result.geometry) return [];
  const buffers: ArrayBuffer[] = [
    result.geometry.positions.buffer as ArrayBuffer,
    result.geometry.normals.buffer as ArrayBuffer,
    result.geometry.colors.buffer as ArrayBuffer,
    result.geometry.indices.buffer as ArrayBuffer,
  ];
  if (result.geometry.uvs) buffers.push(result.geometry.uvs.buffer as ArrayBuffer);
  if (result.colliders) buffers.push(...getColliderTransferables(result.colliders));
  return buffers;
}
