/**
 * Full-pipeline texture worker
 * Handles fetch -> parse -> render entirely in worker to avoid structured clone overhead
 *
 * Benefits:
 * - No structured clone for feature arrays (they never leave the worker)
 * - Only ImageBitmap transferred back (zero-copy)
 * - PMTiles fetch happens in worker thread (no main thread blocking)
 */

import type { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { RenderedGround, SceneOrigin, WorkerResponse, TileBounds, ParsedFeature } from './types.js';
import { MIN_LINE_OPACITY, renderTileTextureToCanvas } from './offscreen-renderer.js';
import { isPaintedInfrastructure, selectPainted } from './ground-surfaces.js';
import { buildRoadField, getMetersPerPixel } from './road-field.js';
import { addShores } from './shore-field.js';
import { AIRPORT_LINE_CLASSES, collectRoadLines } from './road-style.js';
import { buildRoads, withoutBridges } from './build-roads.js';
import { getBorderTile, loadRoadTiles, type PlacedTile, type TileOffset } from './road-tiles.js';
import type { RoadMeshData } from './road-mesh.js';
import type { TerrainGrid } from './terrain-surface.js';
import { compressBytes } from '../compress-bytes.js';
import { getWrappedTileNeighbor, getWrappedTileNeighborhood } from '../tile-coordinates.js';
import { parseVectorTileLayers, type FeaturePredicate } from './mvt-layer-parser.js';
import {
  copyFeatureWithProperties,
  ParsedSourceTileCache,
  type ParsedSourceKind,
} from './parsed-source-tile.js';
import { joinDownloadMeter } from '../download-meter.js';
import { joinSharedDownloads, openTiles } from './shared-source.js';

joinDownloadMeter(self);
joinSharedDownloads(self);

// `infrastructure` is decoded for pavement, piers and airports, but it also
// carries high-volume features we never draw (power poles, fences, crossings,
// benches). keepBaseFeature drops those before the expensive geometry decode
// (toGeoJSON); only the cheaper per-feature property read is still paid.
const BASE_LAYER_NAMES = ['land', 'land_use', 'land_cover', 'water', 'infrastructure'] as const;
const WATER_LAYER_NAMES = ['water'] as const;
const TRANSPORTATION_LAYER_NAMES = ['segment'] as const;

/** Drop features the ground never shows: street furniture and single trees. */
const keepBaseFeature: FeaturePredicate = (layerName, properties) => {
  if (layerName === 'land') return properties.class !== 'tree' && properties.class !== 'shrub';
  if (layerName !== 'infrastructure') return true;
  return isPaintedInfrastructure(properties)
    || properties.subtype === 'bridge' // Says where bridges are, and how high
    || (typeof properties.class === 'string' && AIRPORT_LINE_CLASSES.includes(properties.class));
};
const PARSED_SOURCE_TILE_CACHE_SIZE = 64;

// Each worker owns a small cache. Fulfilled empty arrays also provide bounded
// negative caching for missing source tiles; rejected parses are not retained.
const parsedSourceTiles = new ParsedSourceTileCache(PARSED_SOURCE_TILE_CACHE_SIZE);

// PMTiles sources (lazy initialized)
let basePMTiles: PMTiles | null = null;
let transportationPMTiles: PMTiles | null = null;
let baseMaxZoom: number | null = null;
let transportationMaxZoom: number | null = null;
let pmtilesInitialized = false;
let pmtilesInitPromise: Promise<void> | null = null;

// Cached PMTiles URLs for initialization
let basePMTilesUrl: string | null = null;
let transportationPMTilesUrl: string | null = null;

// Test OffscreenCanvas capability
let offscreenCanvasSupported = false;
try {
  const testCanvas = new OffscreenCanvas(1, 1);
  const testCtx = testCanvas.getContext('2d');
  offscreenCanvasSupported = testCtx !== null;
} catch {
  offscreenCanvasSupported = false;
}

/**
 * Request types for full pipeline worker
 */
interface FullPipelineRequest {
  type: 'RENDER_FULL_PIPELINE';
  id: string;
  payload: {
    tileX: number;
    tileY: number;
    tileZ: number;
    textureSize: number;
    basePMTilesUrl: string;
    transportationPMTilesUrl: string;
    includeNeighbors: boolean;
    includeTransportation: boolean;
    persistTexture: boolean;
    roadFieldSize: number;
    /** Leave bridges off the ground, because they are built in 3D. */
    omitBridges: boolean;
  };
}

interface BuildRoadsRequest {
  type: 'BUILD_ROADS';
  id: string;
  payload: {
    tileX: number;
    tileY: number;
    tileZ: number;
    basePMTilesUrl: string;
    transportationPMTilesUrl: string;
    origin: SceneOrigin;
    /** Drawn ground of the tile and its neighbors, by their distance in tiles. */
    grids: Array<{ dx: number; dy: number; grid: TerrainGrid }>;
    raiseAll: boolean;
  };
}

interface InitRequest {
  type: 'INIT_PMTILES';
  id: string;
  payload: {
    basePMTilesUrl: string;
    transportationPMTilesUrl: string;
  };
}

type WorkerRequest = FullPipelineRequest | BuildRoadsRequest | InitRequest;

/**
 * Initialize PMTiles sources (called once, lazy)
 */
async function initializePMTiles(baseUrl: string, transportUrl: string): Promise<void> {
  // Already initialized with matching URLs
  if (pmtilesInitialized && basePMTilesUrl === baseUrl && transportationPMTilesUrl === transportUrl) {
    return;
  }

  // If there's a pending init, check if URLs match before awaiting
  if (pmtilesInitPromise) {
    // URLs changed during pending init - wait for current to finish, then re-init
    if (basePMTilesUrl !== baseUrl || transportationPMTilesUrl !== transportUrl) {
      await pmtilesInitPromise;
      // Reset and fall through to re-initialize with new URLs
      pmtilesInitialized = false;
    } else {
      await pmtilesInitPromise;
      return;
    }
  }

  pmtilesInitPromise = (async () => {
    try {
      basePMTilesUrl = baseUrl;
      transportationPMTilesUrl = transportUrl;

      basePMTiles = openTiles(baseUrl);
      transportationPMTiles = openTiles(transportUrl);

      // Verify headers are accessible (validates CORS)
      const [baseHeader, transportationHeader] = await Promise.all([
        basePMTiles.getHeader(),
        transportationPMTiles.getHeader(),
      ]);
      baseMaxZoom = baseHeader.maxZoom;
      transportationMaxZoom = transportationHeader.maxZoom;

      pmtilesInitialized = true;
    } catch (error) {
      console.error('[FullPipelineWorker] Failed to initialize PMTiles:', error);
      basePMTiles = null;
      transportationPMTiles = null;
      baseMaxZoom = null;
      transportationMaxZoom = null;
      basePMTilesUrl = null;
      transportationPMTilesUrl = null;
      pmtilesInitialized = false;
      throw error;
    }
  })();

  try {
    await pmtilesInitPromise;
  } finally {
    // Always clear promise to allow retries after transient failures
    pmtilesInitPromise = null;
  }
}

interface SourceTileCoordinates {
  x: number;
  y: number;
  z: number;
}

/** Map a requested tile to the highest zoom available from a source. */
function mapTileToSourceZoom(
  x: number,
  y: number,
  zoom: number,
  maxZoom: number
): SourceTileCoordinates {
  if (zoom <= maxZoom) {
    return { x, y, z: zoom };
  }

  const scale = Math.pow(2, zoom - maxZoom);
  return {
    x: Math.floor(x / scale),
    y: Math.floor(y / scale),
    z: maxZoom,
  };
}

function tileKey(tile: SourceTileCoordinates): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

/**
 * Calculate tile bounds from tile coordinates
 */
function tileToBounds(x: number, y: number, z: number): TileBounds {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  const north = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));

  const n2 = Math.PI - (2 * Math.PI * (y + 1)) / Math.pow(2, z);
  const south = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n2) - Math.exp(-n2)));

  const west = (x / Math.pow(2, z)) * 360 - 180;
  const east = ((x + 1) / Math.pow(2, z)) * 360 - 180;

  return { north, south, west, east };
}

/**
 * Parse MVT data to features
 */
function parseMVT(
  data: ArrayBuffer,
  tileX: number,
  tileY: number,
  zoom: number,
  requestedLayerNames: readonly string[] | null,
  keepFeature?: FeaturePredicate
): ParsedFeature[] {
  const tile = new VectorTile(new PbfReader(data));
  return parseVectorTileLayers(
    tile.layers,
    tileX,
    tileY,
    zoom,
    requestedLayerNames,
    keepFeature
  );
}

/**
 * Fetch tile data from PMTiles
 */
async function fetchTileData(
  pmtiles: PMTiles,
  z: number,
  x: number,
  y: number
): Promise<ArrayBuffer | null> {
  const result = await pmtiles.getZxy(z, x, y);
  return result?.data ?? null;
}

async function loadParsedSourceTile(
  pmtiles: PMTiles,
  sourceKind: ParsedSourceKind,
  sourceIdentity: string,
  tile: SourceTileCoordinates,
  selectedLayers: readonly string[] | null,
  keepFeature?: FeaturePredicate,
  onMissed?: () => void
): Promise<ParsedFeature[]> {
  // The cache key is (sourceKind, tile, selectedLayers); keepFeature is not part
  // of it, so a given sourceKind must always pass the same predicate. `base`
  // always uses keepBaseFeature; other kinds pass none.
  return parsedSourceTiles.load(
    {
      sourceKind,
      sourceIdentity,
      ...tile,
      selectedLayers,
    },
    () => fetchTileData(pmtiles, tile.z, tile.x, tile.y),
    data => parseMVT(data, tile.x, tile.y, tile.z, selectedLayers, keepFeature),
    error => {
      console.warn(
        `[FullPipelineWorker] Failed to load ${sourceKind} tile ${tile.z}/${tile.x}/${tile.y}:`,
        error
      );
    },
    onMissed
  );
}

// Lower zoom levels to check for water polygons (highest detail first)
// Include more zoom levels to catch river polygons that may only exist at certain zooms
const WATER_POLYGON_ZOOM_LEVELS = [13, 12, 11, 10, 8, 6];

// Stop loading lower zoom water once we have this many polygons intersecting the tile
// This prevents loading overly simplified z6 data when we already have good coverage
const WATER_POLYGON_SUFFICIENT_COUNT = 5;

/**
 * Load water polygons from lower zoom levels for ocean coverage
 * Loads water from higher detail levels first, bailing out early once sufficient coverage is found.
 * This prevents loading overly simplified z6 data when we already have good river/lake coverage.
 */
async function loadLowerZoomWater(
  tileX: number,
  tileY: number,
  tileZ: number
): Promise<ParsedFeature[]> {
  if (!basePMTiles || baseMaxZoom === null || !basePMTilesUrl) return [];
  const source = basePMTiles;
  const sourceIdentity = basePMTilesUrl;
  const sourceMaxZoom = baseMaxZoom;

  const waterPolygons: ParsedFeature[] = [];
  const seenAreas = new Set<string>(); // Track polygons to avoid duplicates
  const detailSourceZoom = Math.min(tileZ, sourceMaxZoom);

  for (const lowerZoom of WATER_POLYGON_ZOOM_LEVELS) {
    // The detail source tile is loaded separately with all layers, including water.
    // Only fetch genuinely lower zooms here to avoid duplicate parsing/features.
    if (lowerZoom >= detailSourceZoom) continue;
    if (lowerZoom > sourceMaxZoom) continue; // Never request beyond the source's advertised range

    // Calculate which lower-zoom tile contains this tile
    const scale = Math.pow(2, tileZ - lowerZoom);
    const lowerX = Math.floor(tileX / scale);
    const lowerY = Math.floor(tileY / scale);

    // Only extract water layer polygons
    const allFeatures = await loadParsedSourceTile(
      source,
      'lower-water',
      sourceIdentity,
      { x: lowerX, y: lowerY, z: lowerZoom },
      WATER_LAYER_NAMES
    );

    const waterFeatures = allFeatures.filter(f =>
      f.layer === 'water' &&
      (f.type === 'Polygon' || f.type === 'MultiPolygon')
    );

    // Dedupe across zoom levels using first coordinate as key
    for (const feature of waterFeatures) {
      const coords = feature.coordinates as number[][][] | number[][][][];
      const firstRing = feature.type === 'Polygon' ? coords[0] : (coords[0] as number[][][])[0];
      if (!firstRing || firstRing.length < 3) continue;

      const firstCoord = firstRing[0] as number[];
      const areaKey = `${firstCoord[0].toFixed(4)},${firstCoord[1].toFixed(4)}`;

      if (seenAreas.has(areaKey)) continue;
      seenAreas.add(areaKey);

      // Mark a copy as coming from lower zoom; never mutate the cached feature.
      waterPolygons.push(copyFeatureWithProperties(feature, {
        _fromLowerZoom: true,
        _sourceZoom: lowerZoom,
      }));
    }

    // Bail out early if we have sufficient water polygon coverage
    // This prevents loading overly simplified z6/z8 data when higher zoom data is available
    if (waterPolygons.length >= WATER_POLYGON_SUFFICIENT_COUNT) {
      break;
    }
  }

  return waterPolygons;
}

/**
 * Load base features for a tile and any neighbors asked for.
 * Lower zooms only stand in for a missing tile. They repeat the same features
 * with rougher outlines, which would spill over the detailed ones.
 */
async function loadBaseFeatures(
  tileX: number,
  tileY: number,
  tileZ: number,
  neighbors: ReadonlyArray<{ x: number; y: number }>,
  onMissed?: () => void
): Promise<ParsedFeature[]> {
  if (!basePMTiles || baseMaxZoom === null || !basePMTilesUrl) return [];
  const source = basePMTiles;
  const sourceIdentity = basePMTilesUrl;
  const sourceMaxZoom = baseMaxZoom;

  const detailTile = mapTileToSourceZoom(tileX, tileY, tileZ, sourceMaxZoom);
  const detail = loadParsedSourceTile(
    source, 'base', sourceIdentity, detailTile, BASE_LAYER_NAMES, keepBaseFeature, onMissed
  );
  // Start all fetches in parallel
  const promises: Promise<ParsedFeature[]>[] = [];
  const scheduledBaseTiles = new Set<string>([tileKey(detailTile)]);

  const scheduleBaseTile = (tile: SourceTileCoordinates): void => {
    const key = tileKey(tile);
    if (scheduledBaseTiles.has(key)) return;

    scheduledBaseTiles.add(key);
    promises.push(
      loadParsedSourceTile(
        source,
        'base',
        sourceIdentity,
        tile,
        BASE_LAYER_NAMES,
        keepBaseFeature,
        onMissed
      )
    );
  };

  // Several neighbors can map to the same parent source tile.
  // scheduleBaseTile deduplicates those requests before fetching.
  for (const { x, y } of neighbors) scheduleBaseTile(mapTileToSourceZoom(x, y, tileZ, sourceMaxZoom));

  const [center, ...others] = await Promise.all([detail, ...promises]);
  if (center.length === 0) {
    const coarse = await loadParsedSourceTile(
      source,
      'base',
      sourceIdentity,
      mapTileToSourceZoom(tileX, tileY, tileZ, Math.max(0, detailTile.z - 1)),
      BASE_LAYER_NAMES,
      keepBaseFeature
    );
    others.unshift(await loadLowerZoomWater(tileX, tileY, tileZ), coarse);
  }

  // One merged list. Avoid push(...tile): a dense tile can overflow the stack.
  return others.length === 0 ? center : center.concat(...others);
}

/**
 * Load transportation features for a tile
 */
async function loadTransportationFeatures(
  tileX: number,
  tileY: number,
  tileZ: number,
  onMissed?: () => void
): Promise<ParsedFeature[]> {
  if (
    !transportationPMTiles ||
    transportationMaxZoom === null ||
    !transportationPMTilesUrl
  ) return [];

  const sourceTile = mapTileToSourceZoom(
    tileX,
    tileY,
    tileZ,
    transportationMaxZoom
  );

  return loadParsedSourceTile(
    transportationPMTiles,
    'transportation',
    transportationPMTilesUrl,
    sourceTile,
    TRANSPORTATION_LAYER_NAMES,
    undefined,
    onMissed
  );
}

/**
 * Render full tile pipeline
 */
async function renderFullPipeline(
  tileX: number,
  tileY: number,
  tileZ: number,
  textureSize: number,
  basePMTilesUrl: string,
  transportationPMTilesUrl: string,
  includeNeighbors: boolean,
  includeTransportation: boolean,
  persistTexture: boolean,
  roadFieldSize: number,
  omitBridges: boolean
): Promise<RenderedGround> {
  // Initialize PMTiles if needed
  await initializePMTiles(basePMTilesUrl, transportationPMTilesUrl);

  // Calculate bounds
  const bounds = tileToBounds(tileX, tileY, tileZ);

  // Fetch and parse features in parallel
  let isComplete = true;
  const onMissed = (): void => { isComplete = false; };
  const neighbors = includeNeighbors ? getWrappedTileNeighborhood(tileX, tileY, tileZ, 1) : [];
  const [baseFeatures, transportFeatures] = await Promise.all([
    loadBaseFeatures(tileX, tileY, tileZ, neighbors, onMissed),
    includeTransportation ? loadTransportationFeatures(tileX, tileY, tileZ, onMissed) : Promise.resolve([]),
  ]);

  // Create OffscreenCanvas and render
  const canvas = new OffscreenCanvas(textureSize, textureSize);
  let segments = transportFeatures;
  if (omitBridges) {
    const home = { dx: 0, dy: 0, bounds, features: transportFeatures };
    const [, ...around] = await loadRoadTiles<PlacedTile>(home, false, offset =>
      loadRoadTile(tileX, tileY, tileZ, offset, onMissed));
    segments = withoutBridges(transportFeatures, baseFeatures, bounds, around);
  }
  const roadLines = collectRoadLines(baseFeatures, segments);
  const painted = selectPainted(baseFeatures, omitBridges);
  renderTileTextureToCanvas(canvas, painted, bounds, roadFieldSize > 0 ? null : roadLines);
  let roads: Uint8Array<ArrayBuffer> | undefined;
  if (roadFieldSize > 0) {
    roads = buildRoadField(roadLines, bounds, roadFieldSize);
    // The painter leaves out streams that would be too faint, so do the same.
    const thinnest = MIN_LINE_OPACITY * getMetersPerPixel(bounds, textureSize);
    addShores(roads, painted, bounds, roadFieldSize, thinnest);
  }

  let blob: Blob | undefined;
  let roadsBlob: Blob | undefined;
  // A picture with something missing must not outlive this visit.
  if (persistTexture && isComplete) {
    try {
      [blob, roadsBlob] = await Promise.all([
        canvas.convertToBlob({ type: 'image/png' }),
        roads && compressBytes(roads),
      ]);
    } catch (error) {
      blob = undefined;
      console.warn('[FullPipelineWorker] Texture persistence encode failed', error);
    }
  }
  return { bitmap: canvas.transferToImageBitmap(), roads, blob, roadsBlob };
}

/** Roads of the tile this far from the given one. */
async function loadRoadTile(
  tileX: number,
  tileY: number,
  tileZ: number,
  { dx, dy }: TileOffset,
  onMissed: () => void
): Promise<PlacedTile> {
  const tile = getWrappedTileNeighbor(tileX, tileY, tileZ, dx, dy);
  return {
    dx,
    dy,
    bounds: tileToBounds(tile?.x ?? tileX, tileY + dy, tileZ),
    features: tile ? await loadTransportationFeatures(tile.x, tile.y, tileZ, onMissed) : [], // Beyond the poles
  };
}

/** Build the raised roads and bridges of a tile. Returns null if it has none. */
async function buildTileRoads(payload: BuildRoadsRequest['payload']): Promise<RoadMeshData | null> {
  const { tileX, tileY, tileZ, origin, grids, raiseAll } = payload;
  await initializePMTiles(payload.basePMTilesUrl, payload.transportationPMTilesUrl);

  let missed = 0;
  const onMissed = (): void => { missed++; };
  const load = (offset: TileOffset): Promise<PlacedTile> =>
    loadRoadTile(tileX, tileY, tileZ, offset, onMissed);
  const loaded = await loadRoadTiles(await load({ dx: 0, dy: 0 }), true, load);
  const base = await loadBaseFeatures(tileX, tileY, tileZ, loaded.slice(1).flatMap(({ dx, dy }) =>
    getWrappedTileNeighbor(tileX, tileY, tileZ, dx, dy) ?? []), onMissed);
  // Half a bridge, or one at the wrong height, is worse than one that comes later.
  if (missed > 0) throw new Error(`${missed} map tiles failed to load`);

  const [home] = loaded;
  const tiles = grids.map(({ dx, dy, grid }) => ({
    ...(loaded.find(tile => tile.dx === dx && tile.dy === dy)
      ?? getBorderTile(home, { dx, dy }, tileToBounds(tileX + dx, tileY + dy, tileZ))),
    grid,
  })).sort((a, b) => Math.abs(a.dx) + Math.abs(a.dy) - Math.abs(b.dx) - Math.abs(b.dy));
  return buildRoads({ origin, tiles, baseFeatures: base, raiseAll });
}

/**
 * Handle incoming messages
 */
self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

  try {
    switch (request.type) {
      case 'INIT_PMTILES': {
        const { basePMTilesUrl, transportationPMTilesUrl } = request.payload;
        await initializePMTiles(basePMTilesUrl, transportationPMTilesUrl);

        const response: WorkerResponse = {
          type: 'CAPABILITY_CHECK_RESULT',
          id: request.id,
          supported: true,
        };
        self.postMessage(response);
        break;
      }

      case 'RENDER_FULL_PIPELINE': {
        if (!offscreenCanvasSupported) {
          const response: WorkerResponse = {
            type: 'ERROR',
            id: request.id,
            error: 'OffscreenCanvas not supported',
          };
          self.postMessage(response);
          return;
        }

        const {
          tileX,
          tileY,
          tileZ,
          textureSize,
          basePMTilesUrl,
          transportationPMTilesUrl,
          includeNeighbors,
          includeTransportation,
          persistTexture,
          roadFieldSize,
          omitBridges,
        } = request.payload;

        const result = await renderFullPipeline(
          tileX,
          tileY,
          tileZ,
          textureSize,
          basePMTilesUrl,
          transportationPMTilesUrl,
          includeNeighbors,
          includeTransportation,
          persistTexture,
          roadFieldSize,
          omitBridges
        );

        const response: WorkerResponse = {
          type: 'RENDER_TILE_TEXTURE_RESULT',
          id: request.id,
          result,
        };
        self.postMessage(response, {
          transfer: result.roads ? [result.bitmap, result.roads.buffer] : [result.bitmap],
        });
        break;
      }

      case 'BUILD_ROADS': {
        const result = await buildTileRoads(request.payload);
        const response: WorkerResponse = { type: 'BUILD_ROADS_RESULT', id: request.id, result };
        self.postMessage(response, {
          transfer: result
            ? [result.positions.buffer, result.normals.buffer, result.lanes.buffer, result.marks.buffer,
              result.indices.buffer]
            : [],
        });
        break;
      }

      default: {
        // Safe extraction of id and type from unknown request
        const unknownRequest = request as Record<string, unknown>;
        const requestId = typeof unknownRequest.id === 'string' ? unknownRequest.id : 'unknown';
        const requestType = typeof unknownRequest.type === 'string' ? unknownRequest.type : 'undefined';

        const response: WorkerResponse = {
          type: 'ERROR',
          id: requestId,
          error: `Unknown request type: ${requestType}`,
        };
        self.postMessage(response);
      }
    }
  } catch (error) {
    const response: WorkerResponse = {
      type: 'ERROR',
      id: request.id,
      error: error instanceof Error ? error.message : 'Unknown error in full-pipeline worker',
    };
    self.postMessage(response);
  }
};

// Signal that worker is ready
self.postMessage({ type: 'READY', supported: offscreenCanvasSupported });
