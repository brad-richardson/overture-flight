/**
 * TSL (Three.js Shading Language) terrain displacement for WebGPU
 *
 * Provides GPU terrain displacement using node-based materials
 * compatible with WebGPURenderer.
 *
 * This module is dynamically imported only when WebGPU is active
 * to avoid bundling WebGPU code in the WebGL build.
 */

import * as THREE from 'three';
import { getHalfFloatElevationData } from './terrain-derived-data.js';
import {
  getDetailTexture,
  GROUND_SHADING as G,
  HORIZON_COLOR,
  LAKE_COLOR,
  OCEAN_COLOR,
  ROAD_FIELD_OUTSIDE,
  ROAD_FIELD_SPAN,
  ROAD_RAMP,
  ZENITH_COLOR,
  type RoadFieldTexture,
} from './ground-shading.js';

// WebGPU module types (dynamically imported)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TSLModule = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WebGPUModule = any;

// Cached module references
let tslModule: TSLModule | null = null;
let webgpuModule: WebGPUModule | null = null;

/**
 * Load TSL module for node shader functions
 */
async function loadTSL(): Promise<TSLModule> {
  if (!tslModule) {
    tslModule = await import('three/tsl');
  }
  return tslModule;
}

/**
 * Get cached TSL module (must call loadTSL first)
 */
export function getTSLModule(): TSLModule {
  if (!tslModule) {
    throw new Error('TSL module not loaded. Call loadTSL() first.');
  }
  return tslModule;
}

/**
 * Load WebGPU module for node materials
 */
async function loadWebGPU(): Promise<WebGPUModule> {
  if (!webgpuModule) {
    webgpuModule = await import('three/webgpu');
  }
  return webgpuModule;
}

/**
 * Configuration for TSL terrain material
 */
export interface TSLTerrainConfig {
  /** The mesh to put the material on */
  mesh: THREE.Mesh;
  /** Elevation data texture (Float32 or HalfFloat, single channel) */
  elevationTexture: THREE.DataTexture;
  /** Vertical exaggeration factor */
  verticalExaggeration: number;
  /** World position of elevation tile center */
  tileCenter: THREE.Vector3;
  /** Dimensions of the elevation tile in world units */
  tileDimensions: {
    width: number;
    height: number;
  };
  /** Optional color texture to apply */
  colorTexture?: THREE.Texture;
  /** Roads that go with the color texture */
  roads?: RoadFieldTexture | null;
}

/** Method to change the color texture of a tile later on */
export type SetColorTexture = (texture: THREE.Texture | null, roads?: RoadFieldTexture | null) => void;

/** What differs between tiles. Everything else about the ground is the same shader. */
interface TerrainTile {
  elevationTexture: THREE.DataTexture;
  verticalExaggeration: number;
  tileCenter: THREE.Vector2;
  tileDimensions: THREE.Vector2;
  /** Size of an elevation texel in world units */
  texelSize: number;
  colorTexture: THREE.Texture | null;
  /** Size of a pixel of the color texture, in texture coordinates */
  colorPixel: THREE.Vector2;
  roads: RoadFieldTexture | null;
}

const tiles = new WeakMap<THREE.Object3D, TerrainTile>();

/** Make a node take its value from the tile that is being drawn. */
function perTile(node: any, read: (tile: TerrainTile) => unknown): any {
  return node.onObjectUpdate(({ object }: { object: THREE.Object3D }) => {
    const tile = tiles.get(object);
    return tile && read(tile);
  });
}

/**
 * Color, gloss, ripples and sky reflection of the ground.
 * Keep in step with groundColorMain in terrain-shader.ts.
 */
export function createGroundNodes(
  TSL: TSLModule,
  { colorTexture, colorPixel, roads }: TerrainTile
): { color: any; roughness: any; ripple: any; emissive: any } {
  const position = TSL.positionWorld.xz;
  const detail = getDetailTexture();
  const coarse = TSL.texture(detail, position.div(G.COARSE_PERIOD));
  const fine = TSL.texture(detail, position.div(G.FINE_PERIOD));
  const grain = TSL.texture(detail, position.div(G.GRAIN_PERIOD));

  // Wander off the texture grid a little, so soft edges look natural.
  const pixel = perTile(TSL.uniform(colorPixel), tile => tile.colorPixel);
  const wander = fine.zw.add(grain.zw).sub(1).mul(pixel).mul(G.EDGE_WANDER * 2);
  let ground = perTile(TSL.texture(colorTexture, TSL.uv().add(wander)), tile => tile.colorTexture).rgb;

  // Tell the kind of ground from its color.
  let water = TSL.smoothstep(G.WATER_FROM, G.WATER_TO, ground.b.sub(ground.r));
  const plants = TSL.smoothstep(G.PLANTS_FROM, G.PLANTS_TO, ground.g.sub(ground.r));
  const trees = plants.mul(TSL.smoothstep(G.TREES_FULL, G.TREES_NONE, ground.g).oneMinus());

  const patches = coarse.r.add(fine.r).add(grain.r.mul(0.7)).sub(1.35);
  const mottle = patches.mul(TSL.mix(G.PAVED_DETAIL, G.GRASS_DETAIL, plants)).add(1);
  const canopy = fine.g.mul(G.TREE_LIGHT).add(G.TREE_SHADE).mul(coarse.r.sub(0.5).mul(0.3).add(1));
  ground = ground.mul(TSL.mix(
    TSL.mix(mottle, canopy, trees), patches.mul(G.WATER_DETAIL).add(1), water));

  if (roads) {
    const road = perTile(TSL.texture(roads.texture, TSL.uv()), tile => tile.roads?.texture);
    const meters = perTile(TSL.uniform(roads.metersPerPixel), tile => tile.roads?.metersPerPixel);
    const pixelMeters = TSL.length(TSL.vec2(
      TSL.length(TSL.dFdx(position)), TSL.length(TSL.dFdy(position)))).mul(0.7);
    const farAway = TSL.smoothstep(G.FAR_FROM, G.FAR_TO, pixelMeters.div(meters));
    const measure = (channel: any): { edge: any; blur: any; near: any; coverage: any } => {
      const inside = channel.mul(ROAD_FIELD_SPAN);
      const edge = inside.sub(ROAD_FIELD_OUTSIDE).mul(meters);
      const blur = TSL.max(TSL.fwidth(edge), 0.05);
      const near = TSL.clamp(edge.div(blur).add(0.5), 0, 1);
      const coverage = TSL.mix(near, TSL.clamp(inside.mul(G.FAR_COVERAGE), 0, 1), farAway);
      return { edge, blur, near, coverage };
    };
    const getColor = (tone: any): any => {
      let color = TSL.color(ROAD_RAMP[0].color);
      for (let i = 1; i < ROAD_RAMP.length; i++) {
        const from = ROAD_RAMP[i - 1].at;
        const step = TSL.clamp(tone.sub(from).div(ROAD_RAMP[i].at - from), 0, 1);
        color = TSL.mix(color, TSL.color(ROAD_RAMP[i].color), step);
      }
      return color.mul(patches.mul(G.PAVED_DETAIL).add(1));
    };

    // Water is mostly wide, so its edge can be found at any distance. Only streams need the average.
    const shore = TSL.max(measure(road.a).near, road.a.mul(farAway));
    // Not beside a path, where the tone is that of the path.
    const lake = TSL.smoothstep(G.LAKE_FROM, G.LAKE_TO, road.g)
      .mul(TSL.clamp(road.b.mul(ROAD_FIELD_SPAN / (ROAD_FIELD_OUTSIDE - 1)), 0, 1).oneMinus());
    const waterColor = TSL.mix(TSL.color(OCEAN_COLOR), TSL.color(LAKE_COLOR), lake);
    ground = TSL.mix(ground, waterColor.mul(patches.mul(G.WATER_DETAIL).add(1)), shore);
    water = TSL.max(water, shore);

    const path = measure(road.b).coverage;
    ground = TSL.mix(ground, getColor(TSL.max(road.g, G.PATH_TONE_MIN)), path);
    water = water.mul(path.oneMinus());

    const { edge, blur, coverage } = measure(road.r);
    const verge = TSL.clamp(edge.add(G.VERGE_WIDTH).div(TSL.max(blur, 1)).add(0.5), 0, 1)
      .mul(G.VERGE_STRENGTH).mul(farAway.oneMinus()).mul(water.oneMinus());
    // Far off, the tone blends with bare ground or water, so narrow roads count as asphalt.
    const tone = TSL.mix(
      TSL.min(road.g, G.ROAD_TONE_MAX), 0.27, farAway.mul(TSL.max(coverage.oneMinus(), shore)));
    ground = TSL.mix(ground, TSL.color(ROAD_RAMP[3].color), verge);
    ground = TSL.mix(ground, getColor(tone), coverage);
    water = water.mul(coverage.oneMinus());
  }

  // Water mirrors more of the sky the flatter you look at it.
  const facing = TSL.clamp(
    TSL.dot(TSL.positionViewDirection, TSL.cameraViewMatrix.transformDirection(TSL.vec3(0, 1, 0))), 0, 1);
  const mirror = water.mul(TSL.pow(facing.oneMinus(), 4).mul(G.REFLECTION).add(0.03));
  const ripple = fine.ba.add(grain.ba.mul(0.7)).sub(0.85).mul(water).mul(G.RIPPLE);
  return {
    color: ground.mul(mirror.oneMinus()),
    roughness: TSL.mix(0.9, G.WATER_ROUGHNESS, water),
    ripple: TSL.vec3(ripple.x.negate(), 0, ripple.y.negate()),
    emissive: TSL.mix(TSL.color(HORIZON_COLOR), TSL.color(ZENITH_COLOR), facing).mul(mirror),
  };
}

// Making the shader takes tens of milliseconds on a phone, so tiles share it.
// One for bare ground, one with a color texture and one with roads as well.
const sharedMaterials = new Map<string, THREE.Material>();

function getSharedMaterial(tile: TerrainTile): THREE.Material {
  const kind = !tile.colorTexture ? 'bare' : tile.roads ? 'roads' : 'color';
  let material = sharedMaterials.get(kind);
  if (!material) {
    material = createMaterial(tile);
    sharedMaterials.set(kind, material);
  }
  return material;
}

/**
 * Give a mesh a WebGPU-compatible terrain material with elevation displacement.
 * The material is shared, so remove a tile with `mesh.dispose()`.
 */
export async function applyTSLTerrainMaterial(config: TSLTerrainConfig): Promise<SetColorTexture> {
  // Load both modules - TSL for node functions, WebGPU for material classes
  await Promise.all([loadTSL(), loadWebGPU()]);

  const { mesh, tileDimensions } = config;
  const tile: TerrainTile = {
    elevationTexture: config.elevationTexture,
    verticalExaggeration: config.verticalExaggeration,
    tileCenter: new THREE.Vector2(config.tileCenter.x, config.tileCenter.z),
    tileDimensions: new THREE.Vector2(tileDimensions.width, tileDimensions.height),
    texelSize: Math.max(tileDimensions.width, tileDimensions.height) / 256.0,
    colorTexture: null,
    colorPixel: new THREE.Vector2(),
    roads: null,
  };
  tiles.set(mesh, tile);

  const setColorTexture: SetColorTexture = (texture, roads = null) => {
    tile.colorTexture = texture;
    tile.roads = texture && roads;
    if (texture) {
      const image = texture.image as { width: number; height: number };
      tile.colorPixel.set(1 / image.width, 1 / image.height);
    }
    mesh.material = getSharedMaterial(tile);
  };
  setColorTexture(config.colorTexture ?? null, config.roads);
  return setColorTexture;
}

/**
 * Create the material for tiles like this one
 *
 * Uses MeshStandardNodeMaterial for full PBR support including:
 * - Vertex position displacement based on elevation texture
 * - Terrain normals computed from elevation gradient
 * - Standard material properties (roughness, metalness, shadows)
 */
function createMaterial(tile: TerrainTile): THREE.Material {
  const TSL = getTSLModule();
  const { MeshStandardNodeMaterial } = webgpuModule!;

  // Create uniform nodes for elevation sampling
  const elevationMapUniform = perTile(TSL.texture(tile.elevationTexture), t => t.elevationTexture);
  const vertExaggerationUniform = perTile(TSL.uniform(tile.verticalExaggeration), t => t.verticalExaggeration);
  const tileCenterUniform = perTile(TSL.uniform(tile.tileCenter), t => t.tileCenter);
  const tileDimensionsUniform = perTile(TSL.uniform(tile.tileDimensions), t => t.tileDimensions);
  // For normal computation
  const texelSizeUniform = perTile(TSL.uniform(tile.texelSize), t => t.texelSize);

  // Helper function: Convert world position to normalized tile UV coordinates
  const worldToTileUV = TSL.Fn(([worldPos2]: [any]) => {
    const localPos = worldPos2.sub(tileCenterUniform);
    const normalizedPos = localPos.div(tileDimensionsUniform).add(0.5);
    // Clamp to valid texture range (ClampToEdgeWrapping handles edge pixels)
    return TSL.clamp(normalizedPos, 0.0, 1.0);
  });

  // Helper function: Sample elevation at a world position
  const sampleElevation = TSL.Fn(([worldPos2]: [any]) => {
    const uv = worldToTileUV(worldPos2);
    // Sample red channel of elevation texture
    const elevation = elevationMapUniform.sample(uv).r;
    return elevation.mul(vertExaggerationUniform);
  });

  // Helper function: Compute terrain normal from elevation gradient using finite differences
  const computeTerrainNormal = TSL.Fn(([worldPos2]: [any]) => {
    // Sample neighboring elevations
    const hL = sampleElevation(worldPos2.add(TSL.vec2(texelSizeUniform.negate(), 0.0)));
    const hR = sampleElevation(worldPos2.add(TSL.vec2(texelSizeUniform, 0.0)));
    const hD = sampleElevation(worldPos2.add(TSL.vec2(0.0, texelSizeUniform.negate())));
    const hU = sampleElevation(worldPos2.add(TSL.vec2(0.0, texelSizeUniform)));

    // Compute gradient (change in elevation per world unit)
    const dX = hR.sub(hL).div(texelSizeUniform.mul(2.0));
    const dZ = hU.sub(hD).div(texelSizeUniform.mul(2.0));

    // Normal from gradient (Y-up coordinate system)
    // The normal points in the direction perpendicular to the surface
    return TSL.normalize(TSL.vec3(dX.negate(), 1.0, dZ.negate()));
  });

  // Position node: Displaces vertex Y based on sampled elevation
  // Handles terrain skirts: vertices with Y < 0 extend below terrain
  const positionNode = TSL.Fn(() => {
    const pos = TSL.positionLocal;

    // Transform to world space to get world coordinates for elevation sampling
    const worldPos = TSL.modelWorldMatrix.mul(TSL.vec4(pos, 1.0));
    const worldPos2 = TSL.vec2(worldPos.x, worldPos.z);

    // Sample elevation at this world position
    const elevation = sampleElevation(worldPos2);

    // Check if this is a skirt bottom vertex (original Y < -0.5)
    // Skirt bottom vertices extend below terrain; normal vertices get displaced to elevation
    const isSkirt = pos.y.lessThan(-0.5);
    const skirtY = elevation.add(pos.y); // Extend below terrain
    const normalY = elevation; // Normal terrain displacement

    // Select Y based on whether this is a skirt vertex
    const finalY = TSL.select(isSkirt, skirtY, normalY);

    return TSL.vec3(pos.x, finalY, pos.z);
  })();

  // Terrain normal: Computes terrain normal from elevation gradient
  // CRITICAL: Without this, lighting will be broken on displaced terrain
  // Skirt vertices keep their original outward-pointing normals
  const worldNormal = TSL.varying(TSL.Fn(() => {
    const pos = TSL.positionLocal;

    // Transform to world space
    const worldPos = TSL.modelWorldMatrix.mul(TSL.vec4(pos, 1.0));
    const worldPos2 = TSL.vec2(worldPos.x, worldPos.z);

    // Compute terrain normal from elevation gradient
    const terrainNormal = computeTerrainNormal(worldPos2);

    // For skirt vertices, keep original normal (already set in geometry)
    // For normal vertices, use computed terrain normal
    const isSkirt = pos.y.lessThan(-0.5);
    return TSL.select(isSkirt, TSL.normalLocal, terrainNormal);
  })());
  // Materials expect the normal as seen from the camera. The terrain mesh is
  // never rotated, so only the camera's own rotation has to be applied.
  const toView = (normal: any) => TSL.cameraViewMatrix.transformDirection(normal);

  // Create MeshStandardNodeMaterial with displacement
  const ground = tile.colorTexture ? createGroundNodes(TSL, tile) : null;
  const material = new MeshStandardNodeMaterial();
  material.positionNode = positionNode;
  material.colorNode = ground?.color ?? null;
  material.roughnessNode = ground?.roughness ?? null;
  material.emissiveNode = ground?.emissive ?? null;
  material.normalNode = toView(ground ? worldNormal.add(ground.ripple) : worldNormal);
  material.roughness = 0.9;
  material.metalness = 0.0;
  material.side = THREE.DoubleSide;
  return material;
}

/**
 * Create elevation DataTexture from height data for WebGPU
 *
 * Uses HalfFloatType for wider WebGPU device compatibility.
 * Float32 with linear filtering requires the 'float32-filterable' feature
 * which is not universally supported.
 */
export function createElevationDataTextureWebGPU(
  heights: Float32Array,
  size: number
): THREE.DataTexture {
  // Reuse the conversion across all ground tiles backed by the same elevation tile.
  const float16Data = getHalfFloatElevationData(heights);

  const texture = new THREE.DataTexture(
    float16Data,
    size,
    size,
    THREE.RedFormat,
    THREE.HalfFloatType
  );

  // Configure for shader sampling
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  return texture;
}
