import earcut from 'earcut';
import type { BuildingGeometryBuffers, ShapeBounds } from './types.js';
import type { BuildingStyle } from '../building-style.js';
import {
  FACADES,
  facadeU,
  facadeV,
  wallBays,
  wallFloors,
  type FacadeStyle,
} from '../facade-layout.js';
import {
  buildPitchedRoof,
  radialProfile,
  turnBox,
  type FootprintBox,
  type PitchedRoof,
  type Point,
} from '../roof-shapes.js';

/** Everything needed to turn one footprint into walls and a roof. Heights are scene Y. */
export interface BuildingExtrusion {
  /** Outer ring with positive area, so walls face outward. */
  outer: Point[];
  /** Courtyards with negative area, so their walls face into the courtyard. */
  holes: Point[][];
  area: number;
  box: FootprintBox;
  style: BuildingStyle;
  /** Where walls start, below ground for anything that stands on it. */
  bottomY: number;
  /** Where the first floor starts. */
  baseY: number;
  topY: number;
  /** Raised off the ground, so its underside can be seen. */
  floating: boolean;
  seed: number;
  /** Far away: the least geometry that keeps the outline. */
  simple: boolean;
  fullDetail: boolean;
}

/** A horizontal slice of a wall, no taller than its facade style. */
interface WallBand {
  bottom: number;
  top: number;
  facade: FacadeStyle;
  floors: number;
}

/** Edges that meet at less than about 25 degrees read as one curved wall. */
const CORNER_COSINE = 0.9;
/** Walls are darker at street level, where neighbours block the sky. */
const BASE_SHADE = 0.72;
const UNDERSIDE_SHADE = 0.6;
/** Below this, the roof would be invisible or the shape too rough to follow. */
const MIN_ROOF_HEIGHT = 0.4;
const MIN_ROOF_FILL = 0.55;

const LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LINEAR[i] = (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * 255;
}

type Rgb = readonly [number, number, number];

/** Vertex colors are multiplied in linear light, so sRGB colors are converted first. */
function toLinear(hex: number): Rgb {
  return [LINEAR[(hex >> 16) & 255], LINEAR[(hex >> 8) & 255], LINEAR[hex & 255]];
}

function shade(color: Rgb, amount: number): Rgb {
  return [color[0] * amount, color[1] * amount, color[2] * amount];
}

function isInside(p: Point, ring: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function centroid(points: readonly Point[]): Point {
  let doubled = 0, x = 0, z = 0;
  const o = points[0];
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const ax = points[j].x - o.x, az = points[j].z - o.z, bx = points[i].x - o.x, bz = points[i].z - o.z;
    const cross = ax * bz - bx * az;
    doubled += cross;
    x += (ax + bx) * cross;
    z += (az + bz) * cross;
  }
  return { x: o.x + x / (3 * doubled), z: o.z + z / (3 * doubled) };
}

export interface BuildingGeometryWriter {
  /** Returns false when the building has no volume to draw. */
  addBuilding(building: BuildingExtrusion): boolean;
  finish(): BuildingGeometryBuffers | null;
}

/** The same as three works out, so the main thread does not have to go through every vertex. */
function measureShape(positions: Float32Array): ShapeBounds {
  const min: ShapeBounds['min'] = [Infinity, Infinity, Infinity];
  const max: ShapeBounds['max'] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    if (positions[i] < min[axis]) min[axis] = positions[i];
    if (positions[i] > max[axis]) max[axis] = positions[i];
  }
  const center: ShapeBounds['center'] = [
    (min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5,
  ];
  let radiusSquared = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const dx = center[0] - positions[i];
    const dy = center[1] - positions[i + 1];
    const dz = center[2] - positions[i + 2];
    radiusSquared = Math.max(radiusSquared, dx * dx + dy * dy + dz * dz);
  }
  return { min, max, center, radius: Math.sqrt(radiusSquared) };
}

/** Collects many buildings into one set of buffers. */
export function createBuildingGeometryWriter(): BuildingGeometryWriter {
  let positions = new Float32Array(3 * 16384);
  let normals = new Int8Array(4 * 16384);
  let colors = new Uint8Array(4 * 16384);
  let uvs = new Float32Array(2 * 16384);
  let indices = new Uint32Array(3 * 16384);
  let vertexCount = 0;
  let indexCount = 0;

  function vertex(
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    color: Rgb, u: number, v: number
  ): number {
    if ((vertexCount + 1) * 3 > positions.length) {
      const grow = <T extends Float32Array | Int8Array | Uint8Array>(from: T, to: T): T => {
        to.set(from as never);
        return to;
      };
      positions = grow(positions, new Float32Array(positions.length * 2));
      normals = grow(normals, new Int8Array(normals.length * 2));
      colors = grow(colors, new Uint8Array(colors.length * 2));
      uvs = grow(uvs, new Float32Array(uvs.length * 2));
    }
    const i = vertexCount++;
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    normals[i * 4] = Math.round(nx * 127);
    normals[i * 4 + 1] = Math.round(ny * 127);
    normals[i * 4 + 2] = Math.round(nz * 127);
    colors[i * 4] = color[0] + 0.5;
    colors[i * 4 + 1] = color[1] + 0.5;
    colors[i * 4 + 2] = color[2] + 0.5;
    colors[i * 4 + 3] = 255;
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
    return i;
  }

  function triangle(a: number, b: number, c: number): void {
    if (indexCount + 3 > indices.length) {
      const next = new Uint32Array(indices.length * 2);
      next.set(indices);
      indices = next;
    }
    indices[indexCount++] = a;
    indices[indexCount++] = b;
    indices[indexCount++] = c;
  }

  /** Add a triangle seen from above, or from below, whatever order it comes in. */
  function levelTriangle(a: number, b: number, c: number, up: boolean): void {
    const ax = positions[a * 3], az = positions[a * 3 + 2];
    const turn =
      (positions[b * 3 + 2] - az) * (positions[c * 3] - ax) -
      (positions[b * 3] - ax) * (positions[c * 3 + 2] - az);
    if (turn > 0 === up) triangle(a, b, c);
    else triangle(a, c, b);
  }

  /**
   * An upright quad from p0 to p1, facing right of that direction. Where a gable
   * end comes down to a point, only the triangle that is left gets added.
   */
  function wallQuad(
    p0: Point, p1: Point,
    bottom: number, top0: number, top1: number,
    lower: Rgb, upper: Rgb,
    u0: number, u1: number, v0: number, v1: number
  ): void {
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const length = Math.hypot(dx, dz);
    if (length < 0.01) return;
    const nx = dz / length;
    const nz = -dx / length;
    const a = vertex(p0.x, bottom, p0.z, nx, 0, nz, lower, u0, v0);
    const b = vertex(p1.x, bottom, p1.z, nx, 0, nz, lower, u1, v0);
    const has0 = top0 - bottom > 0.02;
    const has1 = top1 - bottom > 0.02;
    const c = has1 ? vertex(p1.x, top1, p1.z, nx, 0, nz, upper, u1, v1) : b;
    const d = has0 ? vertex(p0.x, top0, p0.z, nx, 0, nz, upper, u0, v1) : a;
    if (has0) triangle(a, d, c);
    if (has1) triangle(a, c, b);
  }

  const plainU = facadeU(0.5);
  const plainV = facadeV(FACADES.plain, 1);

  /** `box` stretches the roof texture over the surface; without it the surface is plain. */
  function flatSurface(
    outer: Point[], holes: Point[][], y: number, color: Rgb, up: boolean,
    box: FootprintBox | null, texture: FacadeStyle = FACADES.flatRoof, bayOffset = 0
  ): boolean {
    const flat: number[] = [];
    const holeStarts: number[] = [];
    for (const p of outer) flat.push(p.x, p.z);
    for (const hole of holes) {
      holeStarts.push(flat.length / 2);
      for (const p of hole) flat.push(p.x, p.z);
    }
    const triangles = earcut(flat, holeStarts, 2);
    if (triangles.length === 0) return false;
    const start = vertexCount;
    const bay = box ? Math.min(12, Math.max(3, (box.halfV * 2) / texture.floors)) : 1;
    for (let i = 0; i < flat.length; i += 2) {
      let u = plainU;
      let v = plainV;
      if (box) {
        const dx = flat[i] - box.cx;
        const dz = flat[i + 1] - box.cz;
        const across = (dz * box.ux - dx * box.uz) / (box.halfV * 2) + 0.5;
        u = facadeU(bayOffset + (dx * box.ux + dz * box.uz) / bay);
        v = facadeV(texture, across * texture.floors);
      }
      vertex(flat[i], y, flat[i + 1], 0, up ? 1 : -1, 0, color, u, v);
    }
    for (let i = 0; i < triangles.length; i += 3) {
      levelTriangle(start + triangles[i], start + triangles[i + 1], start + triangles[i + 2], up);
    }
    return true;
  }

  /** Split a wall into bands that each fit their facade style. */
  function planWall(building: BuildingExtrusion, eaveY: number): WallBand[] {
    const { style, bottomY, baseY, floating, simple } = building;
    const facade = FACADES[style.facade];
    const bands: WallBand[] = [];
    let y = baseY;

    if (simple) {
      const floors = Math.min(facade.floors, wallFloors(eaveY - y, facade));
      return [{ bottom: bottomY, top: eaveY, facade, floors }];
    }
    if (!floating && y - bottomY > 2.5) {
      // Steep ground: a plain foundation rather than a stretched ground floor
      bands.push({ bottom: bottomY, top: y, facade: FACADES.plain, floors: 1 });
    }
    if (style.storefront && !floating && eaveY - y > FACADES.storefront.floor + 2) {
      bands.push({ bottom: y, top: y + FACADES.storefront.floor, facade: FACADES.storefront, floors: 1 });
      y += FACADES.storefront.floor;
    }
    const total = wallFloors(eaveY - y, facade);
    const floorHeight = (eaveY - y) / total;
    for (let done = 0; done < total; done += facade.floors) {
      const floors = Math.min(facade.floors, total - done);
      bands.push({ bottom: y + done * floorHeight, top: y + (done + floors) * floorHeight, facade, floors });
    }
    bands[0].bottom = bottomY;
    return bands;
  }

  function walls(
    ring: Point[],
    building: BuildingExtrusion,
    bands: WallBand[],
    eaveY: number,
    color: Rgb,
    roof: PitchedRoof | null
  ): void {
    const n = ring.length;
    const base = shade(color, building.floating ? 1 : BASE_SHADE);
    const bayOffset = building.seed % 29;

    const lengths: number[] = [];
    for (let i = 0; i < n; i++) {
      const q = ring[(i + 1) % n];
      lengths.push(Math.hypot(q.x - ring[i].x, q.z - ring[i].z));
    }
    const isCorner = (i: number): boolean => {
      const before = (i + n - 1) % n;
      const p = ring[before], q = ring[i], r = ring[(i + 1) % n];
      const dot = (q.x - p.x) * (r.x - q.x) + (q.z - p.z) * (r.z - q.z);
      return dot < CORNER_COSINE * lengths[before] * lengths[i];
    };
    let first = 0;
    while (first < n && !isCorner(first)) first++;
    if (first === n) first = 0;

    // Walk runs of edges between corners, so windows are spaced over the whole wall
    for (let done = 0; done < n; ) {
      const start = first + done;
      let count = 1;
      let total = lengths[start % n];
      while (done + count < n && !isCorner((start + count) % n)) {
        total += lengths[(start + count) % n];
        count++;
      }

      for (const band of bands) {
        const narrow = total < band.facade.bay * 0.55;
        const facade: FacadeStyle = narrow ? FACADES.plain : band.facade;
        const bays = wallBays(total, facade);
        const v0 = facadeV(facade, 0);
        const v1 = facadeV(facade, band.floors);
        const lower = band === bands[0] ? base : color;
        let along = 0;
        for (let k = 0; k < count; k++) {
          const i = (start + k) % n;
          const u0 = facadeU(bayOffset + (bays * along) / total);
          along += lengths[i];
          const u1 = facadeU(bayOffset + (bays * along) / total);
          wallQuad(ring[i], ring[(i + 1) % n], band.bottom, band.top, band.top, lower, color, u0, u1, v0, v1);
        }
      }

      if (roof) {
        for (let k = 0; k < count; k++) {
          const p0 = ring[(start + k) % n];
          const p1 = ring[(start + k + 1) % n];
          let from = p0;
          let fromHeight = roof.heightAt(p0);
          for (const t of [...roof.breaksAlong(p0, p1), 1]) {
            const to = t === 1 ? p1 : { x: p0.x + (p1.x - p0.x) * t, z: p0.z + (p1.z - p0.z) * t };
            const toHeight = roof.heightAt(to);
            if (Math.max(fromHeight, toHeight) > 0.02) {
              wallQuad(from, to, eaveY, eaveY + fromHeight, eaveY + toHeight, color, color, plainU, plainU, plainV, plainV);
            }
            from = to;
            fromHeight = toHeight;
          }
        }
      }
      done += count;
    }
  }

  function pitchedRoof(roof: PitchedRoof, eaveY: number, color: Rgb): void {
    const tile = FACADES.roofTile;
    for (const patch of roof.patches) {
      const { points, heights, normal, upslope } = patch;
      const triangles = earcut(points.flatMap(p => [p.x, p.z]), [], 2);
      let lowest = Infinity;
      if (upslope) for (const p of points) lowest = Math.min(lowest, p.x * upslope.x + p.z * upslope.z);
      const start = vertexCount;
      points.forEach((p, i) => {
        let u = plainU;
        let v = plainV;
        if (upslope) {
          u = facadeU((p.x * upslope.z - p.z * upslope.x) / tile.bay);
          v = facadeV(tile, (p.x * upslope.x + p.z * upslope.z - lowest) / tile.floor);
        }
        vertex(p.x, eaveY + heights[i], p.z, normal[0], normal[1], normal[2], color, u, v);
      });
      for (let i = 0; i < triangles.length; i += 3) {
        levelTriangle(start + triangles[i], start + triangles[i + 1], start + triangles[i + 2], true);
      }
    }
  }

  function radialRoof(
    ring: Point[],
    profile: ReadonlyArray<readonly [number, number]>,
    eaveY: number,
    roofHeight: number,
    color: Rgb
  ): void {
    const n = ring.length;
    const center = centroid(ring);
    const smooth = profile.length > 2;
    const radius = ring.reduce((sum, p) => sum + Math.hypot(p.x - center.x, p.z - center.z), 0) / n;
    const at = (p: Point, scale: number): Point => ({
      x: center.x + (p.x - center.x) * scale,
      z: center.z + (p.z - center.z) * scale,
    });

    for (let s = 0; s < profile.length - 1; s++) {
      const [scale0, rise0] = profile[s];
      const [scale1, rise1] = profile[s + 1];
      const y0 = eaveY + rise0 * roofHeight;
      const y1 = eaveY + rise1 * roofHeight;
      for (let i = 0; i < n; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % n];
        const normalAt = (point: Point, step: number): [number, number, number] => {
          let outX: number, outZ: number;
          if (smooth) {
            outX = point.x - center.x;
            outZ = point.z - center.z;
          } else {
            outX = q.z - p.z;
            outZ = -(q.x - p.x);
          }
          const out = Math.hypot(outX, outZ) || 1;
          const before = profile[smooth ? Math.max(0, step - 1) : s];
          const after = profile[smooth ? Math.min(profile.length - 1, step + 1) : s + 1];
          const outward = (after[1] - before[1]) * roofHeight;
          const upward = (before[0] - after[0]) * radius;
          const size = Math.hypot(outward, upward) || 1;
          return [(outX / out) * (outward / size), upward / size, (outZ / out) * (outward / size)];
        };
        const corners: [Point, number, [number, number, number]][] = [
          [at(p, scale0), y0, normalAt(p, s)],
          [at(q, scale0), y0, normalAt(q, s)],
          [at(q, scale1), y1, normalAt(q, s + 1)],
          [at(p, scale1), y1, normalAt(p, s + 1)],
        ];
        const start = vertexCount;
        for (const [point, y, [nx, ny, nz]] of corners) {
          vertex(point.x, y, point.z, nx, ny, nz, color, plainU, plainV);
        }
        if (scale1 > 0) triangle(start, start + 3, start + 2);
        triangle(start, start + 2, start + 1);
      }
    }
  }

  /** A plant room and a vent or two, so big flat roofs aren't blank. */
  function rooftopUnits(building: BuildingExtrusion, color: Rgb): void {
    const { box, outer, topY, seed } = building;
    const units: [number, number, number, number, number][] = [
      [((seed % 7) - 3) * 0.05, ((seed % 5) - 2) * 0.06, 0.22, 0.26, 2.6 + (seed % 4) * 0.5],
      [seed % 2 ? 0.55 : -0.55, 0.4, 0.09, 0.14, 1.6],
    ];
    for (const [atU, atV, sizeU, sizeV, height] of units) {
      const halfU = Math.min(9, box.halfU * sizeU);
      const halfV = Math.min(7, box.halfV * sizeV);
      if (halfU < 0.8 || halfV < 0.8) continue;
      const corner = (du: number, dv: number): Point => {
        const u = atU * box.halfU + du * halfU;
        const v = atV * box.halfV + dv * halfV;
        return { x: box.cx + u * box.ux - v * box.uz, z: box.cz + u * box.uz + v * box.ux };
      };
      const ring = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      if (!ring.every(p => isInside(p, outer))) continue;
      const side = shade(color, 0.82);
      for (let i = 0; i < 4; i++) {
        wallQuad(ring[i], ring[(i + 1) % 4], topY, topY + height, topY + height, side, side, plainU, plainU, plainV, plainV);
      }
      flatSurface(ring, [], topY + height, shade(color, 0.94), true, null);
    }
  }

  /** How much of the building's height is roof. */
  function roofHeightFor(building: BuildingExtrusion, box: FootprintBox): number {
    const { style, baseY, topY } = building;
    const available = topY - baseY;
    if (style.roofHeight !== null) return Math.min(style.roofHeight, available);
    switch (style.roofShape) {
      case 'flat':
        return 0;
      case 'dome':
      case 'round':
        return Math.min(box.halfV, available);
      case 'onion':
        return Math.min(box.halfV * 2, available);
      case 'mansard':
        return Math.min(3.5, available * 0.35);
      case 'skillion':
        return Math.min(box.halfV * 0.35, available * 0.4);
      case 'gambrel':
        return Math.min(box.halfV * 0.9, available * 0.55);
      default:
        return Math.min(box.halfV * style.roofPitch, available * 0.5);
    }
  }

  return {
    addBuilding(building) {
      const { outer, holes, style, baseY, topY, bottomY } = building;
      if (topY - baseY < 0.1) return false;

      let { box } = building;
      let reversed = style.reversed;
      if (style.roofShape === 'skillion' && style.roofDirection !== null) {
        // The roof falls towards this compass direction; put `v` along it
        const rad = (style.roofDirection * Math.PI) / 180;
        const fallX = Math.sin(rad);
        const fallZ = -Math.cos(rad);
        const alongV = -fallX * box.uz + fallZ * box.ux;
        const alongU = fallX * box.ux + fallZ * box.uz;
        if (Math.abs(alongU) > Math.abs(alongV)) box = turnBox(box);
        reversed = -fallX * box.uz + fallZ * box.ux > 0;
      } else if (style.ridgeAcross) {
        box = turnBox(box);
      }

      let roofHeight = 0;
      const canShape = holes.length === 0 && box.fill >= MIN_ROOF_FILL && !building.simple;
      const canPoint = holes.length === 0 && box.fill >= MIN_ROOF_FILL && radialProfile(style.roofShape) !== null;
      if (style.roofShape !== 'flat' && (canShape || canPoint)) roofHeight = roofHeightFor(building, box);
      if (roofHeight < MIN_ROOF_HEIGHT) roofHeight = 0;
      const eaveY = topY - roofHeight;

      const profile = roofHeight > 0 ? radialProfile(style.roofShape) : null;
      const roof = roofHeight > 0 && !profile
        ? buildPitchedRoof(outer, box, style.roofShape, roofHeight, reversed)
        : null;
      const flatTop = !profile && !roof;

      const wallColor = toLinear(style.wallColor);
      const roofColor = toLinear(style.roofColor);
      if (flatTop) {
        const texture = style.tiledRoof ? FACADES.roofTile : FACADES.flatRoof;
        if (!flatSurface(outer, holes, topY, roofColor, true, building.box, texture, building.seed % 31)) return false;
      }
      if (profile) radialRoof(outer, profile, eaveY, roofHeight, roofColor);
      if (roof) pitchedRoof(roof, eaveY, roofColor);

      const wallTop = flatTop ? topY : eaveY;
      if (wallTop - bottomY > 0.05) {
        const bands = planWall(building, Math.max(wallTop, bottomY + 0.05));
        walls(outer, building, bands, wallTop, wallColor, roof);
        for (const hole of holes) walls(hole, building, bands, wallTop, wallColor, null);
      }
      if (building.floating && !building.simple) {
        flatSurface(outer, holes, bottomY, shade(wallColor, UNDERSIDE_SHADE), false, null);
      }
      if (flatTop && building.fullDetail && building.area > 260 && topY - baseY > 13 && holes.length === 0) {
        rooftopUnits(building, roofColor);
      }
      return true;
    },

    finish() {
      if (vertexCount === 0) return null;
      const usedPositions = positions.slice(0, vertexCount * 3);
      return {
        positions: usedPositions,
        normals: normals.slice(0, vertexCount * 4),
        colors: colors.slice(0, vertexCount * 4),
        uvs: uvs.slice(0, vertexCount * 2),
        indices: indices.slice(0, indexCount),
        bounds: measureShape(usedPositions),
      };
    },
  };
}
