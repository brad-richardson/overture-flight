/**
 * GPU-based terrain displacement shader
 *
 * Uses onBeforeCompile to inject custom vertex displacement into MeshStandardMaterial.
 * This preserves all standard material features (stencil, lighting, PBR) while
 * moving elevation displacement to the GPU.
 *
 * Benefits:
 * - No CPU vertex loop (was ~256+ iterations per tile)
 * - No CPU normal computation
 * - Displacement computed per-fragment for smoother terrain
 * - Normals computed from elevation gradient for proper lighting
 */

import * as THREE from 'three';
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

/**
 * Configuration for GPU terrain displacement
 */
export interface TerrainShaderConfig {
  /** Elevation data texture (Float32, single channel) */
  elevationTexture: THREE.DataTexture;
  /** Vertical exaggeration factor */
  verticalExaggeration: number;
  /** Tile bounds for UV mapping */
  bounds: {
    west: number;
    east: number;
    north: number;
    south: number;
  };
  /** World position of tile center */
  tileCenter: THREE.Vector3;
  /** Original tile dimensions (without overlap) */
  tileDimensions: {
    width: number;
    height: number;
  };
}

/** Uniform holders stay with the material, so roads can be set after it compiles. */
interface RoadUniforms {
  uRoadField: THREE.IUniform<THREE.Texture | null>;
  uRoadFieldMeters: THREE.IUniform<number>;
}
const roadUniforms = new WeakMap<THREE.Material, RoadUniforms>();

function getRoadUniforms(material: THREE.Material): RoadUniforms {
  let uniforms = roadUniforms.get(material);
  if (!uniforms) {
    uniforms = { uRoadField: { value: null }, uRoadFieldMeters: { value: 1 } };
    roadUniforms.set(material, uniforms);
  }
  return uniforms;
}

/** Draw roads from a road field, or stop doing so. */
export function setTerrainRoadField(
  material: THREE.MeshStandardMaterial,
  roads: RoadFieldTexture | null
): void {
  const uniforms = getRoadUniforms(material);
  uniforms.uRoadField.value = roads?.texture ?? null;
  uniforms.uRoadFieldMeters.value = roads?.metersPerPixel ?? 1;
  // A define rather than a branch: distant tiles have no field to read.
  material.defines ??= {};
  if (roads) material.defines.GROUND_ROADS = '';
  else delete material.defines.GROUND_ROADS;
  material.needsUpdate = true;
}

type MaterialCompileCallback = THREE.Material['onBeforeCompile'];
const preTerrainCompileCallbacks = new WeakMap<
  THREE.MeshStandardMaterial,
  MaterialCompileCallback
>();

/**
 * GLSL code for vertex displacement
 * Samples elevation texture and displaces vertex position
 */
const vertexDisplacementPars = /* glsl */ `
  uniform sampler2D uElevationMap;
  uniform float uVerticalExaggeration;
  uniform vec4 uTileBounds; // west, east, north, south
  uniform vec2 uTileCenter;
  uniform vec2 uTileDimensions;
  varying vec2 vGroundPosition;

  // Sample elevation from texture
  float sampleElevation(vec2 worldPos) {
    // Convert world position to normalized tile coordinates (0-1)
    // Account for tile center offset
    vec2 localPos = worldPos - uTileCenter;
    vec2 normalizedPos = (localPos / uTileDimensions) + 0.5;

    // Clamp to valid texture range (ClampToEdgeWrapping handles edge pixels)
    normalizedPos = clamp(normalizedPos, 0.0, 1.0);

    // Sample elevation
    float elevation = texture2D(uElevationMap, normalizedPos).r;
    return elevation * uVerticalExaggeration;
  }

  // Compute normal from elevation gradient
  vec3 computeTerrainNormal(vec2 worldPos, float elevation) {
    // Sample neighbors for gradient
    float texelSize = 1.0 / 256.0 * max(uTileDimensions.x, uTileDimensions.y);
    float hL = sampleElevation(worldPos + vec2(-texelSize, 0.0));
    float hR = sampleElevation(worldPos + vec2(texelSize, 0.0));
    float hD = sampleElevation(worldPos + vec2(0.0, -texelSize));
    float hU = sampleElevation(worldPos + vec2(0.0, texelSize));

    // Compute gradient
    float dX = (hR - hL) / (2.0 * texelSize);
    float dZ = (hU - hD) / (2.0 * texelSize);

    // Normal from gradient (Y-up coordinate system)
    vec3 normal = normalize(vec3(-dX, 1.0, -dZ));
    return normal;
  }
`;

const vertexDisplacementMain = /* glsl */ `
  // Get world position for elevation sampling
  vec3 worldPos3 = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vec2 worldPos2 = vec2(worldPos3.x, worldPos3.z);
  vGroundPosition = worldPos2;

  // Sample elevation
  float elevation = sampleElevation(worldPos2);

  // Check if this is a skirt vertex (original Y < 0)
  // Skirt top vertices have Y=0 and get normal displacement
  // Skirt bottom vertices have Y<0 and extend below the terrain
  if (transformed.y < -0.5) {
    // Skirt bottom: extend below terrain surface
    transformed.y = elevation + transformed.y;
    // Keep normal pointing outward (already set in geometry)
  } else {
    // Normal terrain vertex: set Y to elevation
    transformed.y = elevation;
    // Compute terrain normal from gradient
    objectNormal = computeTerrainNormal(worldPos2, elevation);
  }
`;

const float = (value: number): string => value.toFixed(4);
const color = (value: THREE.Color): string =>
  `vec3(${float(value.r)}, ${float(value.g)}, ${float(value.b)})`;

const hex = (value: number): string => color(new THREE.Color(value));

/** GLSL for the color at position `tone` on ROAD_RAMP. */
const roadRamp = ROAD_RAMP.slice(1).reduce(
  (previous, stop, i) => `mix(${previous}, ${hex(stop.color)}, ` +
    `clamp((tone - ${float(ROAD_RAMP[i].at)}) / ${float(stop.at - ROAD_RAMP[i].at)}, 0.0, 1.0))`,
  hex(ROAD_RAMP[0].color)
);

const groundPars = /* glsl */ `
  uniform sampler2D uGroundDetail;
  varying vec2 vGroundPosition;
  #ifdef GROUND_ROADS
    uniform sampler2D uRoadField;
    uniform float uRoadFieldMeters;

    /** From one channel: meters to the edge, how far that blurs, and coverage up close and overall. */
    vec4 measureField(float channel, float farAway) {
      float inside = channel * ${float(ROAD_FIELD_SPAN)};
      float edge = (inside - ${float(ROAD_FIELD_OUTSIDE)}) * uRoadFieldMeters;
      float blur = max(fwidth(edge), 0.05);
      float near = clamp(edge / blur + 0.5, 0.0, 1.0);
      return vec4(edge, blur, near, mix(near, clamp(inside * ${float(G.FAR_COVERAGE)}, 0.0, 1.0), farAway));
    }

    vec3 getRoadColor(float tone) {
      return ${roadRamp};
    }
  #endif
`;

// Keep in step with createGroundNodes in terrain-shader-tsl.ts.
const groundColorMain = /* glsl */ `
  float groundWater = 0.0;
  vec2 groundRipple = vec2(0.0);
  float groundMirror = 0.0;
  #ifdef USE_MAP
    vec4 coarseDetail = texture2D(uGroundDetail, vGroundPosition / ${float(G.COARSE_PERIOD)});
    vec4 fineDetail = texture2D(uGroundDetail, vGroundPosition / ${float(G.FINE_PERIOD)});
    vec4 grainDetail = texture2D(uGroundDetail, vGroundPosition / ${float(G.GRAIN_PERIOD)});

    // Wander off the texture grid a little, so soft edges look natural.
    vec2 mapTexel = 1.0 / vec2(textureSize(map, 0));
    vec3 ground = texture2D(map, vMapUv + (fineDetail.zw + grainDetail.zw - 1.0) * mapTexel * ${float(G.EDGE_WANDER * 2)}).rgb;

    // Tell the kind of ground from its color.
    groundWater = smoothstep(${float(G.WATER_FROM)}, ${float(G.WATER_TO)}, ground.b - ground.r);
    float plants = smoothstep(${float(G.PLANTS_FROM)}, ${float(G.PLANTS_TO)}, ground.g - ground.r);
    float trees = plants * (1.0 - smoothstep(${float(G.TREES_FULL)}, ${float(G.TREES_NONE)}, ground.g));

    float patches = coarseDetail.r + fineDetail.r + grainDetail.r * 0.7 - 1.35;
    float mottle = 1.0 + patches * mix(${float(G.PAVED_DETAIL)}, ${float(G.GRASS_DETAIL)}, plants);
    float canopy = (${float(G.TREE_SHADE)} + ${float(G.TREE_LIGHT)} * fineDetail.g) * (1.0 + (coarseDetail.r - 0.5) * 0.3);
    ground *= mix(mix(mottle, canopy, trees), 1.0 + patches * ${float(G.WATER_DETAIL)}, groundWater);

    #ifdef GROUND_ROADS
      vec4 road = texture2D(uRoadField, vMapUv);
      float pixelMeters = 0.7 * length(vec2(length(dFdx(vGroundPosition)), length(dFdy(vGroundPosition))));
      float farAway = smoothstep(${float(G.FAR_FROM)}, ${float(G.FAR_TO)}, pixelMeters / uRoadFieldMeters);
      float pavedDetail = 1.0 + patches * ${float(G.PAVED_DETAIL)};

      // Water is mostly wide, so its edge can be found at any distance. Only streams need the average.
      float shore = max(measureField(road.a, farAway).z, road.a * farAway);
      // Not beside a path, where the tone is that of the path.
      float lake = smoothstep(${float(G.LAKE_FROM)}, ${float(G.LAKE_TO)}, road.g)
        * (1.0 - clamp(road.b * ${float(ROAD_FIELD_SPAN / (ROAD_FIELD_OUTSIDE - 1))}, 0.0, 1.0));
      vec3 waterColor = mix(${hex(OCEAN_COLOR)}, ${hex(LAKE_COLOR)}, lake);
      ground = mix(ground, waterColor * (1.0 + patches * ${float(G.WATER_DETAIL)}), shore);
      groundWater = max(groundWater, shore);

      float path = measureField(road.b, farAway).w;
      ground = mix(ground, getRoadColor(max(road.g, ${float(G.PATH_TONE_MIN)})) * pavedDetail, path);
      groundWater *= 1.0 - path;

      vec4 measured = measureField(road.r, farAway);
      float coverage = measured.w;
      float verge = clamp((measured.x + ${float(G.VERGE_WIDTH)}) / max(measured.y, 1.0) + 0.5, 0.0, 1.0)
        * ${float(G.VERGE_STRENGTH)} * (1.0 - farAway) * (1.0 - groundWater);
      // Far off, the tone blends with bare ground or water, so narrow roads count as asphalt.
      float tone = mix(min(road.g, ${float(G.ROAD_TONE_MAX)}), 0.27, farAway * max(1.0 - coverage, shore));
      ground = mix(ground, ${hex(ROAD_RAMP[3].color)}, verge);
      ground = mix(ground, getRoadColor(tone) * pavedDetail, coverage);
      groundWater *= 1.0 - coverage;
    #endif

    // Water mirrors more of the sky the flatter you look at it.
    float facing = clamp(dot(normalize(vViewPosition), (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), 0.0, 1.0);
    groundMirror = groundWater * (0.03 + ${float(G.REFLECTION)} * pow(1.0 - facing, 4.0));
    groundRipple = (fineDetail.ba + grainDetail.ba * 0.7 - 0.85) * groundWater * ${float(G.RIPPLE)};
    diffuseColor.rgb *= ground * (1.0 - groundMirror);
  #endif
`;

const groundRoughnessMain = /* glsl */ `
  roughnessFactor = mix(roughnessFactor, ${float(G.WATER_ROUGHNESS)}, groundWater);
`;

const groundNormalMain = /* glsl */ `
  normal = normalize(normal + (viewMatrix * vec4(-groundRipple.x, 0.0, -groundRipple.y, 0.0)).xyz);
`;

const groundEmissiveMain = /* glsl */ `
  #ifdef USE_MAP
    totalEmissiveRadiance += mix(${color(HORIZON_COLOR)}, ${color(ZENITH_COLOR)}, facing) * groundMirror;
  #endif
`;

/**
 * Apply GPU terrain displacement to a MeshStandardMaterial
 * Uses onBeforeCompile to inject custom vertex shader code
 */
export function applyTerrainShader(
  material: THREE.MeshStandardMaterial,
  config: TerrainShaderConfig
): void {
  // Remember the true pre-terrain callback once. Reapplying must replace the
  // terrain wrapper rather than wrapping it and injecting the shader twice.
  if (!preTerrainCompileCallbacks.has(material)) {
    preTerrainCompileCallbacks.set(material, material.onBeforeCompile);
  }
  const originalOnBeforeCompile = preTerrainCompileCallbacks.get(material)!;

  material.onBeforeCompile = (shader, renderer) => {
    originalOnBeforeCompile.call(material, shader, renderer);

    // Add uniforms
    shader.uniforms.uElevationMap = { value: config.elevationTexture };
    shader.uniforms.uVerticalExaggeration = { value: config.verticalExaggeration };
    shader.uniforms.uTileBounds = {
      value: new THREE.Vector4(
        config.bounds.west,
        config.bounds.east,
        config.bounds.north,
        config.bounds.south
      )
    };
    shader.uniforms.uTileCenter = {
      value: new THREE.Vector2(config.tileCenter.x, config.tileCenter.z)
    };
    shader.uniforms.uTileDimensions = {
      value: new THREE.Vector2(config.tileDimensions.width, config.tileDimensions.height)
    };

    shader.uniforms.uGroundDetail = { value: getDetailTexture() };
    Object.assign(shader.uniforms, getRoadUniforms(material));

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${groundPars}`)
      .replace('#include <map_fragment>', groundColorMain)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${groundRoughnessMain}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${groundNormalMain}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${groundEmissiveMain}`);

    // Inject vertex shader code
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
${vertexDisplacementPars}`
    );

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
${vertexDisplacementMain}`
    );
  };

  // Force shader recompilation
  material.needsUpdate = true;
}

/** Restore the callback from before terrain injection and drop texture closures. */
export function removeTerrainShader(material: THREE.MeshStandardMaterial): void {
  roadUniforms.delete(material);
  const originalOnBeforeCompile = preTerrainCompileCallbacks.get(material);
  if (!originalOnBeforeCompile) return;

  material.onBeforeCompile = originalOnBeforeCompile;
  preTerrainCompileCallbacks.delete(material);
  material.needsUpdate = true;
}

/**
 * Create elevation DataTexture from height data
 * Optimized for GPU shader sampling
 */
export function createElevationDataTexture(
  heights: Float32Array,
  size: number
): THREE.DataTexture {
  // Create texture directly from height data
  const texture = new THREE.DataTexture(
    heights,
    size,
    size,
    THREE.RedFormat,
    THREE.FloatType
  );

  // Configure for shader sampling
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  return texture;
}

/**
 * Update elevation texture data (e.g., when elevation tile loads)
 */
export function updateElevationTexture(
  texture: THREE.DataTexture,
  heights: Float32Array
): void {
  texture.image.data = heights;
  texture.needsUpdate = true;
}
