import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildBuildingGeometry, getBuildingTransferables } from '../src/workers/building-geometry-builder.js';
import type {
  BuildingFeatureInput,
  CreateBuildingGeometryPayload,
  SceneOrigin,
} from '../src/workers/types.js';

const ORIGIN: SceneOrigin = {
  lng: 11.25,
  lat: 43.77,
  metersPerDegLng: 80_000,
  metersPerDegLat: 111_000,
};

// ~32m square footprint centred on (cx, cy).
function square(cx = ORIGIN.lng, cy = ORIGIN.lat, halfDeg = 0.0002): number[][][] {
  return [[
    [cx - halfDeg, cy - halfDeg],
    [cx + halfDeg, cy - halfDeg],
    [cx + halfDeg, cy + halfDeg],
    [cx - halfDeg, cy + halfDeg],
    [cx - halfDeg, cy - halfDeg],
  ]];
}

function building(
  layer: 'building' | 'building_part',
  properties: BuildingFeatureInput['properties'],
  coordinates: number[][][] = square()
): BuildingFeatureInput {
  return { type: 'Polygon', layer, coordinates, properties };
}

function build(features: BuildingFeatureInput[], defaultHeight = 10, options: Partial<CreateBuildingGeometryPayload> = {}) {
  const payload: CreateBuildingGeometryPayload = {
    features,
    origin: ORIGIN,
    tileX: 0,
    tileY: 0,
    tileZ: 14,
    lodLevel: 0, // LOD_HIGH
    defaultHeight,
    verticalExaggeration: 1,
    ...options,
  };
  return buildBuildingGeometry(payload);
}

// baseY = terrainHeight(0) * exaggeration + BUILDING_TERRAIN_OFFSET(0.5) + slope(0) = 0.5
const BASE_Y = 0.5;

function yRange(positions: Float32Array): { minY: number; maxY: number } {
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 1; i < positions.length; i += 3) {
    minY = Math.min(minY, positions[i]);
    maxY = Math.max(maxY, positions[i]);
  }
  return { minY, maxY };
}

describe('buildBuildingGeometry — has_parts landmark handling', () => {
  it('fills the shaft of a tower whose only part floats (Giotto Campanile regression)', async () => {
    // building outline (has_parts) + a single belfry part floating at 80m.
    const result = await build([
      building('building', { has_parts: true, height: 85 }),
      building('building_part', { height: 84.75, min_height: 80 }),
    ]);

    expect(result.geometry).not.toBeNull();
    const { minY, maxY } = yRange(result.geometry!.positions);
    // The shaft is now grounded rather than a slab floating at 80m.
    expect(minY).toBeLessThan(BASE_Y + 1);
    // The belfry still caps the tower near its true top.
    expect(maxY).toBeGreaterThan(84);
    expect(maxY).toBeLessThan(86);
    // Both the shaft outline and the belfry part produce geometry.
    expect(result.stats.buildingsProcessed).toBe(2);
  });

  it('keeps skipping a has_parts building whose parts reach the ground (Empire State Building)', async () => {
    const result = await build([
      building('building', { has_parts: true, height: 443 }),
      building('building_part', { height: 330 }), // grounded main mass, no min_height
      building('building_part', { height: 390, min_height: 330 }, square(ORIGIN.lng, ORIGIN.lat, 0.0001)), // setback
    ]);

    expect(result.geometry).not.toBeNull();
    const { minY, maxY } = yRange(result.geometry!.positions);
    expect(minY).toBeLessThan(BASE_Y + 1); // grounded part reaches the ground
    // The 443m outline must NOT be extruded as a solid box; tallest geometry is the 390m part.
    expect(maxY).toBeLessThan(395);
    expect(maxY).toBeGreaterThan(389);
    // Only the two parts render; the outline stays skipped.
    expect(result.stats.buildingsProcessed).toBe(2);
    expect(result.stats.buildingsSkipped).toBeGreaterThanOrEqual(1);
  });

  it('skips a has_parts building with no associated parts (conservative, unchanged)', async () => {
    const result = await build([
      building('building', { has_parts: true, height: 100 }),
    ]);
    expect(result.geometry).toBeNull();
    expect(result.stats.buildingsProcessed).toBe(0);
    expect(result.stats.buildingsSkipped).toBe(1);
  });
});

describe('buildBuildingGeometry — extrusion robustness', () => {
  it('gives a floating part with missing height a positive extent instead of inverting', async () => {
    const result = await build([
      building('building_part', { min_height: 50 }), // no height -> would invert to a slab at 50m
    ], 10);

    expect(result.geometry).not.toBeNull();
    const { minY, maxY } = yRange(result.geometry!.positions);
    // Renders from its base (50m) up to base + defaultHeight (60m), never inverted.
    expect(minY).toBeGreaterThan(BASE_Y + 49);
    expect(minY).toBeLessThan(BASE_Y + 51);
    expect(maxY).toBeGreaterThan(minY);
    expect(maxY).toBeLessThan(BASE_Y + 62);
  });

  it('leaves a normal ground-level building unchanged', async () => {
    const result = await build([
      building('building', { height: 20 }),
    ]);
    expect(result.geometry).not.toBeNull();
    const { minY, maxY } = yRange(result.geometry!.positions);
    expect(minY).toBeLessThan(BASE_Y + 0.5);
    expect(maxY).toBeGreaterThan(19.5);
    expect(maxY).toBeLessThan(21);
  });

  it('renders a legitimately floating part above its base (belfry in isolation)', async () => {
    const result = await build([
      building('building_part', { height: 84.75, min_height: 80 }),
    ]);
    expect(result.geometry).not.toBeNull();
    const { minY, maxY } = yRange(result.geometry!.positions);
    expect(minY).toBeGreaterThan(BASE_Y + 79);
    expect(maxY).toBeGreaterThan(84);
    expect(maxY).toBeLessThan(86);
  });
});

describe('buildBuildingGeometry — roofs and facades', () => {
  const SHAPES = [
    'flat', 'gabled', 'hipped', 'half_hipped', 'pyramidal', 'skillion', 'saltbox',
    'gambrel', 'mansard', 'round', 'dome', 'onion',
  ];
  // 32 x 22 m, so the ridge direction is clear
  const rectangle = [[
    [11.2498, 43.7699], [11.2502, 43.7699], [11.2502, 43.7701], [11.2498, 43.7701], [11.2498, 43.7699],
  ]];

  it.each(SHAPES)('%s closes over the footprint and keeps the mapped height', async roof_shape => {
    const { geometry } = await build([
      building('building', { height: 20, roof_shape, roof_height: 6 }, rectangle),
    ]);
    const { positions, normals, indices } = geometry!;
    const at = (i: number): [number, number, number] =>
      [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];

    // Outward faces of a closed shape cancel out; without its underside, exactly
    // the footprint's area is left over, pointing up.
    const total = [0, 0, 0];
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])];
      const p = b.map((v, k) => v - a[k]);
      const q = c.map((v, k) => v - a[k]);
      const face = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
      const n = indices[i] * 4;
      expect(face[0] * normals[n] + face[1] * normals[n + 1] + face[2] * normals[n + 2]).toBeGreaterThan(0);
      face.forEach((v, k) => { total[k] += v / 2; });
    }
    expect(total[0]).toBeCloseTo(0, 1);
    expect(total[2]).toBeCloseTo(0, 1);
    expect(total[1]).toBeCloseTo(32 * 22.2, 0);
    expect(yRange(positions).maxY).toBeCloseTo(BASE_Y + 20, 3);
  });

  it('puts whole window bays on every wall', async () => {
    const { geometry } = await build([
      building('building', { height: 20, roof_shape: 'flat' }, rectangle),
    ]);
    const { uvs, normals, indices } = geometry!;
    for (let i = 0; i < indices.length; i += 3) {
      const corners = [indices[i], indices[i + 1], indices[i + 2]];
      if (normals[corners[0] * 4 + 1] !== 0) continue;
      const bays = corners.map(v => uvs![v * 2] * 32);
      const across = Math.max(...bays) - Math.min(...bays);
      expect(across).toBeCloseTo(Math.round(across), 3);
    }
  });

  it('gives unmapped heights a varied, repeatable estimate', async () => {
    const topOf = async (id: string): Promise<number> =>
      yRange((await build([building('building', { id })])).geometry!.positions).maxY;
    expect(await topOf('one')).toBe(await topOf('one'));
    expect(await topOf('one')).not.toBe(await topOf('two'));
  });

  it('lets parts inherit the look of their building', async () => {
    const parent = building('building', { id: 'p', has_parts: true, facade_color: '#204060' });
    const own = await build([building('building', { id: 'x', height: 20, facade_color: '#204060', roof_shape: 'flat' })]);
    const part = await build([parent, building('building_part', { id: 'x', building_id: 'p', height: 20, roof_shape: 'flat' })]);
    const topWallColor = (r: typeof own): number[] => {
      const { colors, normals } = r.geometry!;
      let brightest = [0, 0, 0];
      for (let i = 0; i < normals.length; i += 4) {
        if (normals[i + 1] === 0 && colors[i + 2] > brightest[2]) brightest = [...colors.slice(i, i + 3)];
      }
      return brightest;
    };
    expect(topWallColor(part)).toEqual(topWallColor(own));
  });
});

describe('buildBuildingGeometry — what the main thread gets', () => {
  const town = [
    building('building', { id: 'a', height: 30 }, square()),
    building('building', { id: 'b', height: 80 }, square(ORIGIN.lng + 0.004, ORIGIN.lat, 0.0005)),
  ];

  it('measures the shape like three does', async () => {
    const { geometry } = await build(town);
    const expected = new THREE.BufferGeometry();
    expected.setAttribute('position', new THREE.BufferAttribute(geometry!.positions, 3));
    expected.computeBoundingBox();
    expected.computeBoundingSphere();
    const { min, max, center, radius } = geometry!.bounds;
    expect(radius).toBeGreaterThan(100);
    expect(radius).toBe(expected.boundingSphere!.radius);
    expect(center).toEqual(expected.boundingSphere!.center.toArray());
    expect(min).toEqual(expected.boundingBox!.min.toArray());
    expect(max).toEqual(expected.boundingBox!.max.toArray());
  });

  it('hands over every array without a copy', async () => {
    const result = await build(town);
    const arrays = [result.geometry!, result.colliders!]
      .flatMap(part => Object.values(part)).filter(value => ArrayBuffer.isView(value));
    expect(arrays).toHaveLength(11);
    expect(new Set(getBuildingTransferables(result))).toEqual(new Set(arrays.map(array => array.buffer)));
  });

  it('leaves out collision outlines when they are not wanted', async () => {
    const result = await build(town, 10, { skipColliders: true });
    expect(result.geometry).not.toBeNull();
    expect(result.colliders).toBeNull();
  });
});
