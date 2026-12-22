/**
 * The one material all raised roads and bridges share.
 *
 * Asphalt gets the same color and patches as the painted roads in the terrain
 * shaders, so a road doesn't change where it leaves the ground.
 */

import * as THREE from 'three';
import type { RendererType } from '../renderer/renderer-factory.js';
import {
  ACROSS_RANGE, ALONG_RANGE, MARKING_PERIOD, RoadSurface, SURFACE_STEPS,
} from '../workers/road-mesh.js';
import { getDetailTexture, GROUND_SHADING as G, ROAD_RAMP } from './ground-shading.js';

export const ROAD_SHADING = {
  CONCRETE: 0xb4afa4,
  LINE_COLOR: 0xe9e8e2,
  RAIL_COLOR: 0xb9bcc0,
  /** Half the width of a painted line and of a steel rail, in meters. */
  LINE_HALF_WIDTH: 0.12,
  RAIL_HALF_WIDTH: 0.09,
  /** Rails lie this far from the middle of the track. */
  RAIL_OFFSET: 0.72,
  /** Pale strip at the edge of the road, and the solid line inside it. */
  KERB_WIDTH: 0.45,
  EDGE_LINE: 0.95,
  LANE_WIDTH: 3.6,
  /** Lines are blurred over this many pixels, and gone where a pixel covers LINE_GONE meters. */
  LINE_BLUR: 1.5,
  LINE_FADE: 0.35,
  LINE_GONE: 1,
  DASH_LENGTH: 3,
} as const;

/**
 * Roads really do lie above the ground. But a few kilometers away the depth
 * buffer counts in steps bigger than that, so there they also get a head start
 * of a few steps.
 */
const DEPTH_HEAD_START = { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 } as const;

const float = (value: number): string => value.toFixed(4);
const color = (hex: number): string => {
  const { r, g, b } = new THREE.Color(hex);
  return `vec3(${float(r)}, ${float(g)}, ${float(b)})`;
};

const ramp = ROAD_RAMP.slice(1).reduce(
  (previous, stop, i) => `mix(${previous}, ${color(stop.color)}, ` +
    `clamp((tone - ${float(ROAD_RAMP[i].at)}) / ${float(stop.at - ROAD_RAMP[i].at)}, 0.0, 1.0))`,
  color(ROAD_RAMP[0].color)
);

const S = ROAD_SHADING;

// Keep in step with createWebGPUMaterial below.
const roadColorMain = /* glsl */ `
  float packedSurface = vLane.w * ${float(SURFACE_STEPS)};
  float surfaceKind = floor(packedSurface);
  float tone = clamp((packedSurface - surfaceKind - 0.05) / 0.9, 0.0, 1.0);
  float across = abs(vLane.x) * ${float(ACROSS_RANGE)};
  float halfWidth = vLane.y * ${float(ACROSS_RANGE)};
  float alongRoad = vLane.z * ${float(ALONG_RANGE)};
  float pixelSize = fwidth(vLane.x * ${float(ACROSS_RANGE)});
  float blur = max(pixelSize * ${float(S.LINE_BLUR)}, 0.02);
  float lineStrength = vMarks * (1.0 - smoothstep(${float(S.LINE_FADE)}, ${float(S.LINE_GONE)}, pixelSize));

  float patches = texture2D(uGroundDetail, vGroundPosition / ${float(G.COARSE_PERIOD)}).r
    + texture2D(uGroundDetail, vGroundPosition / ${float(G.FINE_PERIOD)}).r
    + texture2D(uGroundDetail, vGroundPosition / ${float(G.GRAIN_PERIOD)}).r * 0.7 - 1.35;
  vec3 surfaceColor = surfaceKind < 0.5 ? ${color(S.CONCRETE)} : ${ramp};
  surfaceColor *= 1.0 + patches * ${float(G.PAVED_DETAIL)};

  if (surfaceKind > 0.5) {
    float isRail = step(${RoadSurface.Rail - 0.5}, surfaceKind);
    float isOneway = step(${RoadSurface.OneWay - 0.5}, surfaceKind) * (1.0 - isRail);
    float hasLines = step(${RoadSurface.TwoWay - 0.5}, surfaceKind) * (1.0 - isRail);

    // One-way roads are split into lanes from edge to edge, others down the middle.
    float inner = halfWidth - ${float(S.EDGE_LINE)};
    float lanes = max(1.0, floor(2.0 * inner / ${float(S.LANE_WIDTH)} + 0.5));
    float laneWidth = 2.0 * inner / lanes;
    float laneAt = (vLane.x * ${float(ACROSS_RANGE)} + inner) / laneWidth;
    float laneLine = abs(laneAt - clamp(floor(laneAt + 0.5), 1.0, lanes - 1.0)) * laneWidth;
    laneLine = mix(across, lanes < 1.5 ? 100.0 : laneLine, isOneway);
    float dash = step(mod(alongRoad, ${float(MARKING_PERIOD)}), ${float(S.DASH_LENGTH)});
    dash = mix(dash, ${float(S.DASH_LENGTH / MARKING_PERIOD)}, smoothstep(1.0, 4.0, fwidth(alongRoad)));

    #define LINE(d, w) (clamp(((w) + blur * 0.5 - (d)) / blur, 0.0, 1.0) * min(1.0, 2.0 * (w) / blur))
    float paint = max(LINE(laneLine, ${float(S.LINE_HALF_WIDTH)}) * dash, LINE(abs(across - inner), ${float(S.LINE_HALF_WIDTH)}));
    surfaceColor = mix(surfaceColor, ${color(S.LINE_COLOR)}, paint * hasLines * lineStrength);
    surfaceColor = mix(surfaceColor, ${color(S.RAIL_COLOR)}, LINE(abs(across - ${float(S.RAIL_OFFSET)}), ${float(S.RAIL_HALF_WIDTH)}) * isRail * lineStrength);
    float kerb = clamp((across - halfWidth + ${float(S.KERB_WIDTH)}) / blur + 0.5, 0.0, 1.0);
    surfaceColor = mix(surfaceColor, ${color(S.CONCRETE)}, kerb * vMarks);
  }
  diffuseColor.rgb *= surfaceColor;
`;

function createWebGLMaterial(): THREE.Material {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide, ...DEPTH_HEAD_START });
  material.onBeforeCompile = shader => {
    shader.uniforms.uGroundDetail = { value: getDetailTexture() };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 lane;
        attribute vec4 marks;
        varying float vMarks;
        varying vec4 vLane;
        varying vec2 vGroundPosition;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLane = lane;
        vMarks = marks.x;
        vGroundPosition = (modelMatrix * vec4(transformed, 1.0)).xz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uGroundDetail;
        varying vec4 vLane;
        varying float vMarks;
        varying vec2 vGroundPosition;`)
      .replace('#include <map_fragment>', roadColorMain);
  };
  return material;
}

async function createWebGPUMaterial(): Promise<THREE.Material> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [TSL, webgpu]: [any, any] = await Promise.all([import('three/tsl'), import('three/webgpu')]);
  const lane = TSL.varying(TSL.attribute('lane', 'vec4'));
  const marks = TSL.varying(TSL.attribute('marks', 'vec4')).x;
  const position = TSL.positionWorld.xz;
  const packedSurface = lane.w.mul(SURFACE_STEPS);
  const surfaceKind = TSL.floor(packedSurface);
  const tone = TSL.clamp(packedSurface.sub(surfaceKind).sub(0.05).div(0.9), 0, 1);
  const signedAcross = lane.x.mul(ACROSS_RANGE);
  const across = TSL.abs(signedAcross);
  const halfWidth = lane.y.mul(ACROSS_RANGE);
  const alongRoad = lane.z.mul(ALONG_RANGE);
  const pixelSize = TSL.fwidth(signedAcross);
  const blur = TSL.max(pixelSize.mul(S.LINE_BLUR), 0.02);
  const lineStrength = marks.mul(TSL.smoothstep(S.LINE_FADE, S.LINE_GONE, pixelSize).oneMinus());

  const detail = getDetailTexture();
  const patches = TSL.texture(detail, position.div(G.COARSE_PERIOD)).r
    .add(TSL.texture(detail, position.div(G.FINE_PERIOD)).r)
    .add(TSL.texture(detail, position.div(G.GRAIN_PERIOD)).r.mul(0.7)).sub(1.35);
  let roadColor = TSL.color(ROAD_RAMP[0].color);
  for (let i = 1; i < ROAD_RAMP.length; i++) {
    const from = ROAD_RAMP[i - 1].at;
    roadColor = TSL.mix(roadColor, TSL.color(ROAD_RAMP[i].color),
      TSL.clamp(tone.sub(from).div(ROAD_RAMP[i].at - from), 0, 1));
  }
  const isRoad = TSL.step(0.5, surfaceKind);
  const isRail = TSL.step(RoadSurface.Rail - 0.5, surfaceKind);
  const isOneway = TSL.step(RoadSurface.OneWay - 0.5, surfaceKind).mul(isRail.oneMinus());
  const hasLines = TSL.step(RoadSurface.TwoWay - 0.5, surfaceKind).mul(isRail.oneMinus());

  const inner = halfWidth.sub(S.EDGE_LINE);
  const lanes = TSL.max(1, TSL.floor(inner.mul(2).div(S.LANE_WIDTH).add(0.5)));
  const laneWidth = inner.mul(2).div(lanes);
  const laneAt = signedAcross.add(inner).div(laneWidth);
  const nearest = TSL.clamp(TSL.floor(laneAt.add(0.5)), 1, TSL.max(1, lanes.sub(1)));
  const between = TSL.select(lanes.lessThan(1.5), 100, TSL.abs(laneAt.sub(nearest)).mul(laneWidth));
  const laneLine = TSL.mix(across, between, isOneway);
  const dash = TSL.mix(
    TSL.step(TSL.mod(alongRoad, MARKING_PERIOD), S.DASH_LENGTH),
    S.DASH_LENGTH / MARKING_PERIOD,
    TSL.smoothstep(1, 4, TSL.fwidth(alongRoad))
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const line = (distance: any, width: number): any =>
    TSL.clamp(blur.mul(0.5).add(width).sub(distance).div(blur), 0, 1)
      .mul(TSL.min(1, TSL.float(2 * width).div(blur)));

  const paint = TSL.max(
    line(laneLine, S.LINE_HALF_WIDTH).mul(dash), line(TSL.abs(across.sub(inner)), S.LINE_HALF_WIDTH));
  const kerb = TSL.clamp(across.sub(halfWidth).add(S.KERB_WIDTH).div(blur).add(0.5), 0, 1);
  let surfaceColor = TSL.mix(TSL.color(S.CONCRETE), roadColor, isRoad)
    .mul(patches.mul(G.PAVED_DETAIL).add(1));
  surfaceColor = TSL.mix(surfaceColor, TSL.color(S.LINE_COLOR), paint.mul(hasLines).mul(lineStrength));
  surfaceColor = TSL.mix(surfaceColor, TSL.color(S.RAIL_COLOR),
    line(TSL.abs(across.sub(S.RAIL_OFFSET)), S.RAIL_HALF_WIDTH).mul(isRail).mul(lineStrength));
  surfaceColor = TSL.mix(surfaceColor, TSL.color(S.CONCRETE), kerb.mul(isRoad).mul(marks));

  const material = new webgpu.MeshStandardNodeMaterial();
  material.colorNode = surfaceColor;
  material.roughness = 0.9;
  material.metalness = 0;
  material.side = THREE.DoubleSide;
  Object.assign(material, DEPTH_HEAD_START);
  return material;
}

let shared: Promise<THREE.Material> | null = null;

/** The road material. It lives as long as the page. */
export function getRoadMaterial(renderer: RendererType): Promise<THREE.Material> {
  shared ??= renderer === 'webgpu' ? createWebGPUMaterial() : Promise.resolve(createWebGLMaterial());
  return shared;
}
