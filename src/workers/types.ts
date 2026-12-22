/**
 * Worker message protocol types for tile rendering
 */

import type { RoadMeshData } from './road-mesh.js';
import type { PackedColliders } from '../building-colliders.js';

/**
 * Geographic bounds of a tile
 */
export interface TileBounds {
  west: number;
  east: number;
  north: number;
  south: number;
}

/**
 * Parsed feature from vector tile
 */
export interface ParsedFeature {
  type: string;
  coordinates: number[] | number[][] | number[][][] | number[][][][];
  properties: Record<string, unknown>;
  layer: string;
}

/** Ground painted for one tile. */
export interface RenderedGround {
  bitmap: ImageBitmap;
  /** Distance to the nearest road, if asked for. See road-field.ts. */
  roads?: Uint8Array<ArrayBuffer>;
  /** Compressed copies for the persistent cache, if asked for. */
  blob?: Blob;
  roadsBlob?: Blob;
}

/**
 * Scene origin for coordinate conversion
 * Used by geometry workers to convert geo coords to world coords
 */
export interface SceneOrigin {
  lng: number;
  lat: number;
  metersPerDegLng: number;
  metersPerDegLat: number;
}

/**
 * Geometry buffer group - represents a set of geometries with same color/layer
 * All arrays are transferable (will be moved, not copied)
 */
export interface GeometryBufferGroup {
  /** Layer name (land, water, land_cover, etc.) */
  layer: string;
  /** Hex color value */
  color: number;
  /** Vertex positions (x, y, z interleaved) - Float32Array */
  positions: Float32Array;
  /** Triangle indices - Uint32Array */
  indices: Uint32Array;
  /** Vertex normals (x, y, z interleaved) - Float32Array */
  normals: Float32Array;
  /** Whether this layer follows terrain (Y values need adjustment on main thread) */
  terrainFollowing: boolean;
  /** Y offset to apply (for non-terrain-following, or base offset for terrain-following) */
  yOffset: number;
  /** Render order for this layer */
  renderOrder: number;
}

/**
 * Line geometry buffer group - for water lines (rivers, streams)
 */
export interface LineGeometryBufferGroup {
  /** Layer name */
  layer: string;
  /** Hex color value */
  color: number;
  /** Vertex positions (x, y, z interleaved) as segment pairs */
  positions: Float32Array;
  /** Y offset to apply */
  yOffset: number;
  /** Render order */
  renderOrder: number;
}

/**
 * Payload for creating base layer geometry
 */
export interface CreateBaseGeometryPayload {
  /** Parsed features from MVT */
  features: ParsedFeature[];
  /** Scene origin for coordinate conversion */
  origin: SceneOrigin;
  /** Tile coordinates (for debugging) */
  tileX: number;
  tileY: number;
  tileZ: number;
}

/**
 * Result of base layer geometry creation
 */
export interface BaseGeometryResult {
  /** Polygon geometry groups (one per color+layer combination) */
  polygonGroups: GeometryBufferGroup[];
  /** Line geometry groups (for water lines) */
  lineGroups: LineGeometryBufferGroup[];
}

/**
 * Payload for MVT parsing
 */
export interface ParseMVTPayload {
  /** Raw MVT ArrayBuffer (transferable) */
  data: ArrayBuffer;
  /** Tile coordinates */
  tileX: number;
  tileY: number;
  zoom: number;
  /** Layer name to extract (null = all layers) */
  layerName: string | null;
}

/**
 * Compact feature representation for worker transfer
 * Uses transferable typed arrays instead of nested JS arrays
 */
export interface CompactFeature {
  /** Feature type: 0=Point, 1=MultiPoint, 2=LineString, 3=MultiLineString, 4=Polygon, 5=MultiPolygon */
  typeIndex: number;
  /** Layer name */
  layer: string;
  /** Flattened coordinates [x1, y1, x2, y2, ...] - transferable */
  coords: Float64Array;
  /** Ring/part start indices (for polygons/multi-geometries) */
  ringIndices: Uint32Array;
  /** Polygon start indices into ringIndices (for MultiPolygon only) - tracks which rings belong to which polygon */
  polygonIndices?: Uint32Array;
  /** Simplified properties (only commonly used fields for styling) */
  props: {
    subtype?: string;
    class?: string;
    names?: { primary?: string };
    surface?: string;
    road_flags?: string;
    level_rules?: string;
    level?: number;
    _fromLowerZoom?: boolean;
    _sourceZoom?: number;
    // Additional styling properties
    type?: string;
    category?: string;
    depth?: number;
    road_class?: string;
    highway?: string;
    is_tunnel?: boolean;
    is_underground?: boolean;
    // Building properties
    id?: string;
    building_id?: string;
    height?: number;
    num_floors?: number;
    min_height?: number;
    num_floors_underground?: number;
    has_parts?: boolean;
    [key: string]: unknown;
  };
}

/**
 * Result of MVT parsing in worker
 */
export interface ParseMVTResult {
  /** Compact feature array */
  features: CompactFeature[];
  /** Feature count by layer (for profiling) */
  layerCounts: Record<string, number>;
}

/**
 * Payload for elevation tile decoding
 */
export interface DecodeElevationPayload {
  /** URL of the Terrarium PNG tile */
  url: string;
  /** Tile size (typically 256) */
  tileSize: number;
  /** Terrarium offset constant (32768) */
  terrariumOffset: number;
}

/**
 * Result of elevation tile decoding
 */
export interface DecodeElevationResult {
  /** Height values as Float32Array (tileSize * tileSize) - transferable */
  heights: Float32Array;
}

/**
 * Building feature for worker processing
 */
export interface BuildingFeatureInput {
  /** Feature type: 'Polygon' or 'MultiPolygon' */
  type: 'Polygon' | 'MultiPolygon';
  /** Coordinates in GeoJSON format */
  coordinates: number[][][] | number[][][][];
  /** Layer name (building or building_part) */
  layer?: string;
  /** Building properties */
  properties: {
    id?: string;
    building_id?: string;
    height?: number;
    num_floors?: number;
    min_height?: number;
    subtype?: string;
    class?: string;
    is_underground?: boolean;
    has_parts?: boolean;
    [key: string]: unknown;
  };
}

/**
 * Elevation configuration for worker-side terrain lookups
 */
export interface ElevationConfig {
  /** URL template with {z}, {x}, {y} placeholders */
  urlTemplate: string;
  /** Zoom level for elevation tiles */
  zoom: number;
  /** Tile size (typically 256) */
  tileSize: number;
  /** Terrarium offset constant (32768) */
  terrariumOffset: number;
}

/**
 * Payload for building geometry creation
 */
export interface CreateBuildingGeometryPayload {
  /** Building features */
  features: BuildingFeatureInput[];
  /** Scene origin for coordinate conversion */
  origin: SceneOrigin;
  /** Tile coordinates (for debugging) */
  tileX: number;
  tileY: number;
  tileZ: number;
  /** LOD level: 0=HIGH, 1=MEDIUM, 2=LOW */
  lodLevel: number;
  /** Default building height when not specified */
  defaultHeight: number;
  /** Elevation config for worker-side terrain lookups */
  elevationConfig?: ElevationConfig;
  /** Vertical exaggeration factor for terrain */
  verticalExaggeration: number;
  /** Rooftop units, shop fronts and pitched roofs on tiny houses. Off on phones. */
  fullDetail?: boolean;
  /** Leave out the collision outlines, for buildings too far away to hit. */
  skipColliders?: boolean;
}

/** A downloaded building tile. Covers more than the wanted tile where the source stops at a lower zoom. */
export interface BuildingTileSource {
  x: number;
  y: number;
  z: number;
  data: ArrayBuffer;
}

/** What the building worker needs to turn a downloaded tile into geometry. */
export interface BuildBuildingTilePayload extends Omit<CreateBuildingGeometryPayload, 'features'> {
  source: BuildingTileSource;
  /** Keep only what is tall or large enough to see from a few kilometers away. */
  skylineOnly?: boolean;
  /** The 3D bridges bring their own masonry. */
  omitBridgeMasonry?: boolean;
}

export interface BuildingGeometryBuffers {
  positions: Float32Array;
  /** Four signed bytes per vertex; the last is padding. */
  normals: Int8Array;
  /** Four bytes per vertex: linear RGB, and an unused 255. */
  colors: Uint8Array;
  indices: Uint32Array;
  uvs?: Float32Array;
  bounds: ShapeBounds;
}

/** The smallest box around a shape, and a sphere around that box's center. */
export interface ShapeBounds {
  min: [number, number, number];
  max: [number, number, number];
  center: [number, number, number];
  radius: number;
}

/**
 * Collision prism for one rendered building polygon, in scene coordinates.
 * Rings are flattened x/z pairs. The AABB is used by the broad phase while
 * the rings provide the footprint-aware narrow phase. Only the worker holds
 * these; it sends them on as `PackedColliders`.
 */
export interface BuildingColliderBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  outerRing: number[];
  holes: number[][];
}

/**
 * Result of building geometry creation
 */
export interface CreateBuildingGeometryResult {
  /** Merged building geometry buffers */
  geometry: BuildingGeometryBuffers | null;
  /** Generated from the same outlines as the rendered geometry. Null when there are none, or not asked for. */
  colliders: PackedColliders | null;
  /** Statistics */
  stats: {
    buildingsProcessed: number;
    buildingsSkipped: number;
    totalVertices: number;
    totalTriangles: number;
  };
}

/**
 * Tree data for rendering
 */
export interface TreeData {
  lat: number;
  lng: number;
  height?: number;
  leafType?: string;  // 'needleleaved' | 'broadleaved'
  terrainHeight?: number;  // Terrain elevation at tree position (computed in worker)
}

/**
 * Landcover configuration for procedural tree generation
 */
export interface LandcoverTreeConfig {
  density: number;
  coniferRatio: number;
  minHeight: number;
  maxHeight: number;
  heightVariation: number;
}

/**
 * Payload for tree processing
 * Note: Worker fetches its own PMTiles data and tree hints to avoid structured clone overhead
 */
export interface ProcessTreesPayload {
  /** Tile coordinates */
  tileX: number;
  tileY: number;
  tileZ: number;
  /** Landcover tree config */
  landcoverConfig: Record<string, LandcoverTreeConfig>;
  /** Maximum trees per category */
  maxProceduralTrees: number;
  maxOSMDensityTrees: number;
  /** PMTiles URLs for worker to fetch data */
  basePMTilesUrl: string;
  buildingsPMTilesUrl: string;
  transportationPMTilesUrl: string;
  /** URL for tree-tiles.bin (OSM tree density hints) */
  treeTilesUrl: string;
  /** Elevation config for worker-side terrain lookups */
  elevationConfig?: ElevationConfig;
  /** Vertical exaggeration factor for terrain */
  verticalExaggeration?: number;
}

/**
 * Result of tree processing
 */
export interface ProcessTreesResult {
  /** Filtered tree data */
  trees: TreeData[];
  /** Stats */
  stats: {
    osmTrees: number;
    proceduralTrees: number;
    filteredOut: number;
  };
}

/**
 * Request types (main thread -> worker)
 */
export type WorkerRequest =
  | { type: 'CREATE_BASE_GEOMETRY'; id: string; payload: CreateBaseGeometryPayload }
  | { type: 'CREATE_BUILDING_GEOMETRY'; id: string; payload: BuildBuildingTilePayload }
  | { type: 'PARSE_MVT'; id: string; payload: ParseMVTPayload }
  | { type: 'DECODE_ELEVATION'; id: string; payload: DecodeElevationPayload }
  | { type: 'PROCESS_TREES'; id: string; payload: ProcessTreesPayload }
  | { type: 'CAPABILITY_CHECK'; id: string };

/**
 * Response types (worker -> main thread)
 */
export type WorkerResponse =
  | {
      type: 'RENDER_TILE_TEXTURE_RESULT';
      id: string;
      result: RenderedGround;
    }
  | { type: 'BUILD_ROADS_RESULT'; id: string; result: RoadMeshData | null }
  | { type: 'CREATE_BASE_GEOMETRY_RESULT'; id: string; result: BaseGeometryResult }
  | { type: 'CREATE_BUILDING_GEOMETRY_RESULT'; id: string; result: CreateBuildingGeometryResult }
  | { type: 'PARSE_MVT_RESULT'; id: string; result: ParseMVTResult }
  | { type: 'DECODE_ELEVATION_RESULT'; id: string; result: DecodeElevationResult }
  | { type: 'PROCESS_TREES_RESULT'; id: string; result: ProcessTreesResult }
  | { type: 'CAPABILITY_CHECK_RESULT'; id: string; supported: boolean }
  | { type: 'ERROR'; id: string; error: string };
