/**
 * The roads and railways around a tile as a network of points and links.
 *
 * Heights are worked out per point of this network. Everything that meets at a
 * point therefore meets at one height, and neighboring tiles, which build the
 * same network from the same data, agree along their shared border.
 */

import type { ParsedFeature, TileBounds } from './types.js';
import { getRoadStyle } from './road-style.js';
import {
  hasSpecialRuns,
  linesOf,
  sliceLine,
  type Projection,
  type SegmentRuns,
  type SourceTile,
} from './segment-runs.js';

/** Roads only join roads, paths join paths, and rails join rails. */
export const NetworkKind = { Road: 0, Path: 1, Rail: 2 } as const;
export type NetworkKind = (typeof NetworkKind)[keyof typeof NetworkKind];

export interface Way {
  kind: NetworkKind;
  width: number;
  tone: number;
  priority: number;
  isOneway: boolean;
  /** Small streets may climb more steeply than main roads. */
  isMinor: boolean;
}

export interface Link {
  a: number;
  b: number;
  length: number;
  way: Way;
  isBridge: boolean;
  level: number;
  /** Distance along the road at `a`, for lane markings. */
  along: number;
  /** Number of the straight stretch this was cut from. */
  stretch: number;
}

export interface Rect { minX: number; maxX: number; minZ: number; maxZ: number }

export interface NetworkTile {
  /** Tiles away from the one being built. */
  dx: number;
  dy: number;
  bounds: TileBounds;
  features: readonly ParsedFeature[];
  /** The tile that the features were taken from, if not this one. */
  source?: SourceTile;
}

const PATHS = new Set(['footway', 'steps', 'path', 'cycleway', 'pedestrian', 'bridleway']);
const MINOR = new Set(['residential', 'unclassified', 'living_street', 'service', 'track', 'unknown']);
const ONE_WAY = /"access_type"\s*:\s*"denied"\s*,\s*"when"\s*:\s*\{\s*"heading"\s*:\s*"backward"\s*\}/;

/** Links are cut to about this length, so slopes come out smooth. */
export const LINK_LENGTH = 24;
/** Roads farther than this from any bridge stay on the ground. */
export const APPROACH_REACH = 330;
/**
 * Ordinary roads are only kept this close to the tile being built. Ramps reach
 * APPROACH_REACH at most, and may themselves be raised by the next bridge over.
 */
const ROAD_MARGIN = 500;
/** Narrower streets than this are never raised for their own sake. */
export const MIN_RAISED_WIDTH = 6;
/** The two sides of a border are rounded separately. Join ends this close. */
const BORDER_SNAP = 3;

export function getWay(properties: Record<string, unknown>): Way | null {
  const style = getRoadStyle(properties);
  if (!style) return null;
  const roadClass = String(properties.class ?? 'unknown').toLowerCase();
  return {
    kind: properties.subtype === 'rail' ? NetworkKind.Rail
      : PATHS.has(roadClass) ? NetworkKind.Path : NetworkKind.Road,
    width: style.width,
    tone: style.tone,
    priority: style.priority,
    isOneway: typeof properties.access_restrictions === 'string'
      && ONE_WAY.test(properties.access_restrictions),
    isMinor: MINOR.has(roadClass),
  };
}

export function toRect(bounds: TileBounds, projection: Projection): Rect {
  return {
    minX: projection.x(bounds.west),
    maxX: projection.x(bounds.east),
    minZ: projection.z(bounds.north),
    maxZ: projection.z(bounds.south),
  };
}

export const grow = (rect: Rect, by: number): Rect => ({
  minX: rect.minX - by, maxX: rect.maxX + by, minZ: rect.minZ - by, maxZ: rect.maxZ + by,
});

const isSegment = (feature: ParsedFeature): boolean => feature.layer === 'segment'
  && (feature.type === 'LineString' || feature.type === 'MultiLineString');

/** The same for points within a few centimeters of each other. */
const pointKey = (x: number, z: number): number =>
  (Math.round(x * 20) + 2 ** 25) * 2 ** 26 + Math.round(z * 20) + 2 ** 25;

/** The parts of a link inside a rectangle, as fractions, or null if it stays outside. */
function clipToRect(rect: Rect, ax: number, az: number, bx: number, bz: number): [number, number] | null {
  let from = 0;
  let to = 1;
  for (const [p, d, low, high] of [[ax, bx - ax, rect.minX, rect.maxX], [az, bz - az, rect.minZ, rect.maxZ]]) {
    if (Math.abs(d) < 1e-9) {
      if (p < low || p > high) return null;
      continue;
    }
    const t0 = (low - p) / d;
    const t1 = (high - p) / d;
    from = Math.max(from, Math.min(t0, t1));
    to = Math.min(to, Math.max(t0, t1));
  }
  return to - from > 1e-9 ? [from, to] : null;
}

export class RoadNetwork {
  readonly xs: number[] = [];
  readonly zs: number[] = [];
  readonly links: Link[] = [];
  /** Links at each point. */
  readonly at: number[][] = [];

  private readonly points = new Map<number, number>();
  private readonly borderEnds = new Map<string, Array<{ point: number; tile: NetworkTile }>>();
  private readonly nearBridge = new Set<number>();
  private readonly nearFootbridge = new Set<number>();

  /** Points where a road that was left out meets a bridge. */
  readonly meetsGround = new Set<number>();
  private readonly reachRect: Rect;
  private stretches = 0;

  /**
   * @param includeAll Keep the wider roads inside `home`, not just those near bridges.
   */
  constructor(
    private readonly projection: Projection,
    tiles: readonly NetworkTile[],
    runs: SegmentRuns,
    private readonly home: Rect,
    private readonly includeAll: boolean
  ) {
    this.reachRect = grow(home, ROAD_MARGIN);

    // Bridges first, because they decide which other roads matter.
    const later: Array<() => void> = [];
    for (const tile of tiles) {
      const rect = toRect(tile.bounds, projection);
      for (const feature of tile.features) {
        if (!isSegment(feature)) continue;
        if (!hasSpecialRuns(feature.properties)) {
          later.push(() => this.addOrdinary(feature, tile, rect));
          continue;
        }
        const way = getWay(feature.properties);
        if (!way) continue;
        for (const line of linesOf(feature)) {
          const points = this.project(line);
          for (const run of runs.runsOf(feature, line, tile.source ?? tile)) {
            if (run.state === 'tunnel') continue;
            const add = (): void => this.addLine(
              sliceLine(points, run.from, run.to), way, run.state === 'bridge', run.level, tile, rect,
              String(feature.properties.id));
            if (run.state === 'bridge') add(); else later.push(add);
          }
        }
      }
    }
    if (!includeAll && this.links.length === 0) return;
    for (const add of later) add();
  }

  private addOrdinary(feature: ParsedFeature, tile: NetworkTile, rect: Rect): void {
    const { minX, maxX, minZ, maxZ } = this.reachRect;
    // Footpaths are most of the network, and only matter to footbridges.
    const isPath = PATHS.has(String(feature.properties.class ?? '').toLowerCase());
    if (isPath && this.nearFootbridge.size === 0) return;
    let way: Way | null = null;
    for (const line of linesOf(feature)) {
      const points = this.project(line);
      if (points.some(([x, z]) => x >= minX && x <= maxX && z >= minZ && z <= maxZ)) {
        way ??= getWay(feature.properties);
        if (!way) return;
        this.addLine(points, way, false, 0, tile, rect, String(feature.properties.id));
        continue;
      }
      this.noteGround(points[0]);
      this.noteGround(points[points.length - 1]);
    }
  }

  /** A road that is left out reaches this place. If a bridge ends here, it is not in mid-air. */
  private noteGround([x, z]: [number, number]): void {
    const point = this.points.get(pointKey(x, z));
    if (point !== undefined) this.meetsGround.add(point);
  }

  private project(line: number[][]): Array<[number, number]> {
    return line.map(([lng, lat]) => [this.projection.x(lng), this.projection.z(lat)]);
  }

  private areaKey(x: number, z: number): number {
    return (Math.floor(x / APPROACH_REACH) + 512) * 1024 + Math.floor(z / APPROACH_REACH) + 512;
  }

  private markNearBridge(x: number, z: number, kind: NetworkKind): void {
    const near = kind === NetworkKind.Path ? [this.nearBridge, this.nearFootbridge] : [this.nearBridge];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const key = this.areaKey(x + dx * APPROACH_REACH, z + dz * APPROACH_REACH);
        for (const areas of near) areas.add(key);
      }
    }
  }

  private addLine(
    line: ReadonlyArray<[number, number]>,
    way: Way,
    isBridge: boolean,
    level: number,
    tile: NetworkTile,
    rect: Rect,
    id: string
  ): void {
    const { home, includeAll, reachRect } = this;
    let along = 0;
    for (let i = 1; i < line.length; i++) {
      const [ax, az] = line[i - 1];
      const [bx, bz] = line[i];
      const length = Math.hypot(bx - ax, bz - az);
      const start = along;
      along += length;
      if (length < 1e-6) continue;
      // Each tile only answers for what lies inside it.
      const part = clipToRect(rect, ax, az, bx, bz);
      if (!part) continue;
      if (!isBridge) {
        if (Math.min(ax, bx) > reachRect.maxX || Math.max(ax, bx) < reachRect.minX
          || Math.min(az, bz) > reachRect.maxZ || Math.max(az, bz) < reachRect.minZ) {
          this.noteGround(line[i - 1]);
          this.noteGround(line[i]);
          continue;
        }
        const isHome = includeAll && way.kind === NetworkKind.Road && way.width >= MIN_RAISED_WIDTH
          && Math.min(ax, bx) <= home.maxX && Math.max(ax, bx) >= home.minX
          && Math.min(az, bz) <= home.maxZ && Math.max(az, bz) >= home.minZ;
        const near = way.kind === NetworkKind.Path ? this.nearFootbridge : this.nearBridge;
        if (!isHome && !near.has(this.areaKey(ax, az)) && !near.has(this.areaKey(bx, bz))
          && !near.has(this.areaKey((ax + bx) / 2, (az + bz) / 2))) continue;
      }
      const at = (t: number): [number, number] => [ax + (bx - ax) * t, az + (bz - az) * t];
      const a = this.pointFor(at(part[0]), part[0] > 0, id, tile);
      const b = this.pointFor(at(part[1]), part[1] < 1, id, tile);
      if (a !== b) this.addLinks(a, b, way, isBridge, level, start + part[0] * length);
    }
  }

  private pointFor([x, z]: [number, number], isBorder: boolean, id: string, tile: NetworkTile): number {
    const key = pointKey(x, z);
    let point = this.points.get(key);
    if (point === undefined) {
      if (isBorder) {
        // The same road arrives from the other side, a fraction of a meter off.
        const other = this.borderEnds.get(id)?.find(end => end.tile !== tile
          && Math.hypot(this.xs[end.point] - x, this.zs[end.point] - z) < BORDER_SNAP);
        if (other) {
          this.xs[other.point] = (this.xs[other.point] + x) / 2;
          this.zs[other.point] = (this.zs[other.point] + z) / 2;
          this.points.set(key, other.point);
          return other.point;
        }
      }
      point = this.addPoint(x, z);
      this.points.set(key, point);
    }
    if (isBorder) {
      const ends = this.borderEnds.get(id);
      if (ends) ends.push({ point, tile }); else this.borderEnds.set(id, [{ point, tile }]);
    }
    return point;
  }

  private addPoint(x: number, z: number): number {
    this.xs.push(x);
    this.zs.push(z);
    this.at.push([]);
    return this.xs.length - 1;
  }

  private addLinks(a: number, b: number, way: Way, isBridge: boolean, level: number, along: number): void {
    const dx = this.xs[b] - this.xs[a];
    const dz = this.zs[b] - this.zs[a];
    const total = Math.hypot(dx, dz);
    const count = Math.max(1, Math.ceil(total / LINK_LENGTH - 0.05));
    const stretch = this.stretches++;
    let previous = a;
    for (let i = 1; i <= count; i++) {
      const next = i === count
        ? b
        : this.addPoint(this.xs[a] + (dx * i) / count, this.zs[a] + (dz * i) / count);
      const link: Link = {
        a: previous, b: next, length: total / count, way, isBridge, level,
        along: along + (total * (i - 1)) / count,
        stretch,
      };
      this.at[previous].push(this.links.length);
      this.at[next].push(this.links.length);
      this.links.push(link);
      if (isBridge) this.markNearBridge(this.xs[next], this.zs[next], way.kind);
      previous = next;
    }
    if (isBridge) this.markNearBridge(this.xs[a], this.zs[a], way.kind);
  }
}
