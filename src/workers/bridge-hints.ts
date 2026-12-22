/** Separately mapped bridges and water, looked up by position in meters. */

import type { ParsedFeature } from './types.js';
import { linesOf, type BridgeHints, type Projection } from './segment-runs.js';

const CELL = 60;
/** Shorelines have thousands of corners, so only look at the ones level with a point. */
const ROW = 50;
/** The two maps are rounded to different grids, so allow this many meters. */
const TOLERANCE = 2.5;
/** Decks whose water clearance is not mapped, but whose type says they are high. */
const HIGH_STRUCTURES = /suspension|cable-stayed|cantilever/;
/** Decks that hang from cables, and so stand on few piers. */
const HUNG_STRUCTURES = /suspension|cable-stayed/;
const IS_PYLON = /"bridge:support"\s*:\s*"pylon"/;
const HIGH_CLEARANCE = 40;
/** A tower at least this tall means the bridge hangs from it. */
const PYLON_HEIGHT = 50;

interface BridgeLine { ax: number; az: number; bx: number; bz: number; level: number }
interface Area {
  outline: ReadonlyArray<readonly [number, number]>;
  /** Edges (x and z of both ends) by the strips of ROW meters they pass through. */
  rows: number[][];
  minX: number; maxX: number; minZ: number; maxZ: number;
}
interface HighArea extends Area { clearance: number; isHung: boolean }

/** Tower of a suspension bridge. */
export interface Pylon {
  x: number;
  z: number;
  /** Height over the ground, if mapped. */
  height: number | null;
  /** Corners of its base. */
  outline: ReadonlyArray<readonly [number, number]>;
}

const cellKey = (x: number, z: number): number => (x + 4096) * 8192 + z + 4096;

function distanceTo(line: BridgeLine, x: number, z: number): number {
  const dx = line.bx - line.ax;
  const dz = line.bz - line.az;
  const squared = dx * dx + dz * dz;
  const t = squared > 0
    ? Math.max(0, Math.min(1, ((x - line.ax) * dx + (z - line.az) * dz) / squared))
    : 0;
  return Math.hypot(x - line.ax - t * dx, z - line.az - t * dz);
}

function contains(area: Area, x: number, z: number): boolean {
  if (x < area.minX || x > area.maxX || z < area.minZ || z > area.maxZ) return false;
  const edges = area.rows[Math.floor((z - area.minZ) / ROW)] ?? [];
  let inside = false;
  for (let i = 0; i < edges.length; i += 4) {
    const zi = edges[i + 1];
    const zj = edges[i + 3];
    if ((zi > z) !== (zj > z) && x < ((edges[i + 2] - edges[i]) * (z - zi)) / (zj - zi) + edges[i]) inside = !inside;
  }
  return inside;
}

function numberTag(properties: Record<string, unknown>, name: string): number | null {
  const value = Number(properties[name]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export class BridgeHintIndex implements BridgeHints {
  private readonly cells = new Map<number, BridgeLine[]>();
  private readonly water: Area[] = [];
  private readonly high: HighArea[] = [];
  readonly pylons: Pylon[] = [];

  constructor(projection: Projection, baseFeatures: Iterable<ParsedFeature>) {
    const toArea = (polygon: number[][][]): Area => {
      const rings = polygon.map(ring => ring.map(([lng, lat]): [number, number] =>
        [projection.x(lng), projection.z(lat)]));
      let [minX, maxX, minZ, maxZ] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const [x, z] of rings[0]) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      const rows: number[][] = Array.from({ length: Math.floor((maxZ - minZ) / ROW) + 1 }, () => []);
      for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const from = Math.max(0, Math.floor((Math.min(ring[i][1], ring[j][1]) - minZ) / ROW));
          const to = Math.min(rows.length - 1, Math.floor((Math.max(ring[i][1], ring[j][1]) - minZ) / ROW));
          for (let row = from; row <= to; row++) rows[row].push(ring[i][0], ring[i][1], ring[j][0], ring[j][1]);
        }
      }
      return { outline: rings[0], rows, minX, maxX, minZ, maxZ };
    };

    for (const feature of baseFeatures) {
      const { properties } = feature;
      const polygons = feature.type === 'Polygon' ? [feature.coordinates as number[][][]]
        : feature.type === 'MultiPolygon' ? feature.coordinates as number[][][][] : [];

      if (feature.layer === 'water') {
        if (typeof properties.level === 'number' && properties.level < 0) continue;
        for (const polygon of polygons) this.water.push(toArea(polygon));
        continue;
      }
      if (feature.layer !== 'infrastructure' || properties.subtype !== 'bridge') continue;
      const height = numberTag(properties, 'height');

      const tags = typeof properties.source_tags === 'string' ? properties.source_tags : '';
      if (properties.class === 'bridge_support') {
        const isTall = height !== null && height >= PYLON_HEIGHT;
        if (!isTall && !IS_PYLON.test(tags)) continue;
        for (const polygon of polygons) {
          const area = toArea(polygon);
          const x = (area.minX + area.maxX) / 2;
          const z = (area.minZ + area.maxZ) / 2;
          // Neighboring tiles can both hold a tower.
          if (this.pylons.some(pylon => Math.hypot(pylon.x - x, pylon.z - z) < 10)) continue;
          this.pylons.push({ x, z, height: isTall ? height : null, outline: area.outline });
          // The bridge is high for a good way either side of its tower.
          this.high.push({
            outline: [], rows: [], clearance: HIGH_CLEARANCE, isHung: true,
            minX: area.minX - 250, maxX: area.maxX + 250, minZ: area.minZ - 250, maxZ: area.maxZ + 250,
          });
        }
        continue;
      }

      const isHigh = HIGH_STRUCTURES.test(tags);
      const clearance = height !== null && height < 90 ? height : isHigh ? HIGH_CLEARANCE : null;
      if (clearance !== null) {
        const isHung = HUNG_STRUCTURES.test(tags);
        for (const polygon of polygons) this.high.push({ ...toArea(polygon), clearance, isHung });
      }
      if (feature.type !== 'LineString' && feature.type !== 'MultiLineString') continue;
      const level = typeof properties.level === 'number' ? properties.level : 1;
      for (const line of linesOf(feature)) {
        for (let i = 1; i < line.length; i++) {
          this.add({
            ax: projection.x(line[i - 1][0]), az: projection.z(line[i - 1][1]),
            bx: projection.x(line[i][0]), bz: projection.z(line[i][1]), level,
          });
        }
      }
    }
  }

  private add(line: BridgeLine): void {
    const steps = Math.max(1, Math.ceil(Math.hypot(line.bx - line.ax, line.bz - line.az) / (CELL / 2)));
    let previous = NaN;
    for (let i = 0; i <= steps; i++) {
      const key = cellKey(
        Math.floor((line.ax + ((line.bx - line.ax) * i) / steps) / CELL),
        Math.floor((line.az + ((line.bz - line.az) * i) / steps) / CELL)
      );
      if (key === previous) continue;
      previous = key;
      const cell = this.cells.get(key);
      if (cell) cell.push(line); else this.cells.set(key, [line]);
    }
  }

  private bridgeAt(x: number, z: number): number | null {
    const column = Math.floor(x / CELL);
    const row = Math.floor(z / CELL);
    let level: number | null = null;
    for (let c = column - 1; c <= column + 1; c++) {
      for (let r = row - 1; r <= row + 1; r++) {
        for (const line of this.cells.get(cellKey(c, r)) ?? []) {
          if (distanceTo(line, x, z) < TOLERANCE) level = Math.max(level ?? -Infinity, line.level);
        }
      }
    }
    return level;
  }

  bridgeAlong(ax: number, az: number, bx: number, bz: number): number | null {
    let level = Infinity;
    // Checking several points keeps a road that merely passes under from matching.
    for (const t of [0.05, 0.35, 0.65, 0.95]) {
      const found = this.bridgeAt(ax + (bx - ax) * t, az + (bz - az) * t);
      if (found === null) return null;
      level = Math.min(level, found);
    }
    return level;
  }

  isWater(x: number, z: number): boolean {
    return this.water.some(area => contains(area, x, z));
  }

  private highAreasAt(x: number, z: number): HighArea[] {
    return this.high.filter(area => (area.rows.length > 0
      ? contains(area, x, z)
      : x >= area.minX && x <= area.maxX && z >= area.minZ && z <= area.maxZ));
  }

  /** Mapped or likely height of a bridge above the water, or null if it is nothing special. */
  clearanceAt(x: number, z: number): number | null {
    const areas = this.highAreasAt(x, z);
    return areas.length > 0 ? Math.max(...areas.map(area => area.clearance)) : null;
  }

  /** True where a bridge hangs over open water, with nothing standing below it. */
  isHung(x: number, z: number): boolean {
    return this.highAreasAt(x, z).some(area => area.isHung) && this.isWater(x, z);
  }
}
