/**
 * How high every point of the road network lies.
 *
 * A bridge spans between its ends, rises towards the middle, and clears what it
 * crosses. Where it needs more height than its own length allows, the roads
 * leading up to it are raised into ramps.
 *
 * Every rule fades out within a fixed distance. A tile that knows its neighbors
 * therefore knows everything that affects its own border, and the tile on the
 * other side comes to the same heights.
 */

import type { BridgeHintIndex } from './bridge-hints.js';
import { NetworkKind, type Link, type RoadNetwork } from './road-network.js';
import type { TerrainSurface } from './terrain-surface.js';

/** Height of one level over the next, from road surface to road surface. */
const LEVEL_HEIGHT = 5.5;
const MAX_LEVEL = 5;
/** How steeply a deck goes from one level to another. */
const LEVEL_GRADE = 0.06;
/** Room needed over each kind of way below. */
const HEADROOM: Record<NetworkKind, number> = {
  [NetworkKind.Road]: 5.5,
  [NetworkKind.Path]: 3.2,
  [NetworkKind.Rail]: 6.5,
};
/** Long bridges over water are higher, so boats can pass. */
const WATER_CLEARANCE = 11;
/** How steeply bridges rise from their ends. */
const BRIDGE_GRADE: Record<NetworkKind, number> = {
  [NetworkKind.Road]: 0.045,
  [NetworkKind.Path]: 0.06,
  [NetworkKind.Rail]: 0.025,
};
/** Average slope of the ramps up to a bridge. */
const RAMP_GRADE: Record<NetworkKind, number> = {
  [NetworkKind.Road]: 0.045,
  [NetworkKind.Path]: 0.12,
  [NetworkKind.Rail]: 0.03,
};
const MINOR_RAMP_FACTOR = 1.8;
const RAMP_MIN = 40;
const RAMP_MAX = 320;
const LIFT_ROUNDS = 3;

const GRID = 50;

/** Shortest distances from chosen points, over the links that pass a filter. */
class Reach {
  readonly distance: Float64Array;
  private readonly touched: number[] = [];
  private readonly heap: Array<[number, number]> = [];

  constructor(private readonly network: RoadNetwork) {
    this.distance = new Float64Array(network.xs.length).fill(Infinity);
  }

  private push(distance: number, point: number): void {
    const { heap } = this;
    let i = heap.length;
    heap.push([distance, point]);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent][0] <= distance) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = [distance, point];
  }

  private pop(): [number, number] {
    const { heap } = this;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= heap.length) break;
        if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
        if (heap[child][0] >= last[0]) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    return top;
  }

  /** Visit every point within `limit`, nearest first. */
  run(
    sources: ReadonlyArray<readonly [point: number, distance: number]>,
    limit: number,
    cost: (link: Link) => number,
    visit: (point: number, distance: number) => void
  ): void {
    for (const point of this.touched) this.distance[point] = Infinity;
    this.touched.length = 0;
    const reach = (point: number, distance: number): void => {
      if (distance >= limit || distance >= this.distance[point]) return;
      if (this.distance[point] === Infinity) this.touched.push(point);
      this.distance[point] = distance;
      this.push(distance, point);
    };
    for (const [point, distance] of sources) reach(point, distance);
    while (this.heap.length > 0) {
      const [distance, point] = this.pop();
      if (distance > this.distance[point]) continue;
      visit(point, distance);
      for (const index of this.network.at[point]) {
        const link = this.network.links[index];
        reach(link.a === point ? link.b : link.a, distance + cost(link));
      }
    }
  }
}

const onBridge = (link: Link): number => (link.isBridge ? link.length : Infinity);

interface Crossing {
  upper: Link;
  /** Position on the upper link, from `a` to `b`. */
  upperAt: number;
  lower: Link;
  lowerAt: number;
}

/** Bridges passing over other ways. */
function findCrossings(network: RoadNetwork): Crossing[] {
  const { xs, zs, links } = network;
  const key = (column: number, row: number): number => (column + 4096) * 8192 + row + 4096;
  const cells = (link: Link, visit: (key: number) => void): void => {
    const c0 = Math.floor(Math.min(xs[link.a], xs[link.b]) / GRID);
    const c1 = Math.floor(Math.max(xs[link.a], xs[link.b]) / GRID);
    const r0 = Math.floor(Math.min(zs[link.a], zs[link.b]) / GRID);
    const r1 = Math.floor(Math.max(zs[link.a], zs[link.b]) / GRID);
    for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) visit(key(c, r));
  };

  const bridges = new Map<number, Link[]>();
  for (const link of links) {
    if (!link.isBridge) continue;
    cells(link, k => { const list = bridges.get(k); if (list) list.push(link); else bridges.set(k, [link]); });
  }

  const crossings: Crossing[] = [];
  for (const lower of links) {
    const tried = new Set<Link>();
    cells(lower, k => {
      for (const upper of bridges.get(k) ?? []) {
        if (upper.level <= lower.level || tried.has(upper)) continue;
        tried.add(upper);
        if (upper.a === lower.a || upper.a === lower.b || upper.b === lower.a || upper.b === lower.b) continue;
        const ux = xs[upper.b] - xs[upper.a];
        const uz = zs[upper.b] - zs[upper.a];
        const lx = xs[lower.b] - xs[lower.a];
        const lz = zs[lower.b] - zs[lower.a];
        const cross = ux * lz - uz * lx;
        if (Math.abs(cross) < 1e-9) continue;
        const ox = xs[lower.a] - xs[upper.a];
        const oz = zs[lower.a] - zs[upper.a];
        const upperAt = (ox * lz - oz * lx) / cross;
        const lowerAt = (ox * uz - oz * ux) / cross;
        if (upperAt < 0 || upperAt > 1 || lowerAt < 0 || lowerAt > 1) continue;
        crossings.push({ upper, upperAt, lower, lowerAt });
      }
    });
  }
  return crossings;
}

export interface RoadHeights {
  /** Height of the road at each point, in world meters. */
  height: Float64Array;
  /** How far each point was raised off the ground to reach a bridge. */
  lift: Float64Array;
}

/**
 * @param reach How far the heights of a bridge's ends are felt, in meters. At
 *   most the width of the neighboring tiles that were loaded.
 */
export function solveRoadHeights(
  network: RoadNetwork,
  terrain: TerrainSurface,
  hints: Pick<BridgeHintIndex, 'isWater' | 'clearanceAt'>,
  reach: number
): RoadHeights {
  const { xs, zs, links, at } = network;
  const count = xs.length;
  const ground = new Float64Array(count);
  for (let i = 0; i < count; i++) ground[i] = terrain.heightAt(xs[i], zs[i]);

  const isBridgePoint = new Uint8Array(count);
  const kinds = new Uint8Array(count);
  const levels = new Float64Array(count);
  const ends: number[] = [];
  for (let i = 0; i < count; i++) {
    let bridges = 0;
    let others = 0;
    for (const index of at[i]) {
      const link = links[index];
      if (!link.isBridge) { others++; continue; }
      bridges++;
      kinds[i] = link.way.kind;
      levels[i] = Math.max(levels[i], link.level);
    }
    if (bridges === 0) continue;
    isBridgePoint[i] = 1;
    if (others > 0 || bridges === 1 || network.meetsGround.has(i)) ends.push(i);
  }

  const search = new Reach(network);
  const height = Float64Array.from(ground);
  const lift = new Float64Array(count);
  if (ends.length === 0 && !isBridgePoint.includes(1)) return { height, lift };

  // Span between the ends. For a plain bridge this is a straight line; where
  // several ends are near it is a smooth blend of all of them.
  const weights = new Float64Array(count).fill(1e-5);
  const spans = Float64Array.from(ground, value => value * 1e-5);
  const endDistance = new Float64Array(count).fill(reach);
  for (const end of ends) {
    search.run([[end, 0]], reach, onBridge, (point, distance) => {
      const fade = 1 - (distance / reach) ** 2;
      const weight = (fade * fade) / (distance + 0.01);
      weights[point] += weight;
      spans[point] += weight * ground[end];
      endDistance[point] = Math.min(endDistance[point], distance);
    });
  }

  // Water asks for more height, and the land around it eases towards that.
  const waterRise = new Float64Array(count);
  const shores = new Map<number, Array<[number, number]>>();
  for (let i = 0; i < count; i++) {
    if (!isBridgePoint[i] || !hints.isWater(xs[i], zs[i])) continue;
    const mapped = hints.clearanceAt(xs[i], zs[i]);
    const wanted = mapped ?? (kinds[i] === NetworkKind.Path ? LEVEL_HEIGHT : WATER_CLEARANCE);
    const list = shores.get(wanted);
    if (list) list.push([i, 0]); else shores.set(wanted, [[i, 0]]);
  }
  for (const [wanted, points] of shores) {
    search.run(points, Math.min(reach, wanted / 0.03), onBridge, (point, distance) => {
      waterRise[point] = Math.max(waterRise[point], wanted - distance * 0.03);
    });
  }

  // Decks on a higher level ease down towards the levels they connect to.
  const levelRise = new Float64Array(count).fill(LEVEL_HEIGHT);
  for (let level = 2; level <= MAX_LEVEL; level++) {
    const points: Array<[number, number]> = [];
    for (let i = 0; i < count; i++) if (Math.min(MAX_LEVEL, levels[i]) === level) points.push([i, 0]);
    const wanted = level * LEVEL_HEIGHT;
    search.run(points, (wanted - LEVEL_HEIGHT) / LEVEL_GRADE, onBridge, (point, distance) => {
      levelRise[point] = Math.max(levelRise[point], wanted - distance * LEVEL_GRADE);
    });
  }

  const base = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    if (!isBridgePoint[i]) continue;
    const span = Math.max(ground[i], spans[i] / weights[i]);
    const most = Math.max(levelRise[i], waterRise[i]);
    // A high bank already gives some of the height a bridge over water needs.
    const wanted = Math.max(0, most - (waterRise[i] > 0 ? span - ground[i] : 0));
    const grade = BRIDGE_GRADE[kinds[i] as NetworkKind];
    base[i] = span + (wanted > 0 ? wanted * Math.tanh((grade * endDistance[i]) / wanted) : 0);
  }

  const update = (): void => {
    for (let i = 0; i < count; i++) height[i] = (isBridgePoint[i] ? base[i] : ground[i]) + lift[i];
  };
  update();

  const crossings = findCrossings(network);
  const between = (link: Link, t: number): number =>
    height[link.a] + (height[link.b] - height[link.a]) * t;
  for (let round = 0; round < LIFT_ROUNDS; round++) {
    const bump = new Float64Array(count);
    for (const { upper, upperAt, lower, lowerAt } of crossings) {
      const missing = between(lower, lowerAt) + HEADROOM[lower.way.kind] - between(upper, upperAt);
      if (missing < 0.1) continue;
      const { kind } = upper.way;
      const far = Math.max(RAMP_MIN, Math.min(RAMP_MAX, missing / RAMP_GRADE[kind]));
      search.run(
        [[upper.a, upperAt * upper.length], [upper.b, (1 - upperAt) * upper.length]],
        far,
        link => (link.way.kind !== kind ? Infinity
          : link.length * (link.way.isMinor && !link.isBridge ? MINOR_RAMP_FACTOR : 1)),
        (point, distance) => {
          const t = Math.min(1, (1 - distance / far) * 1.2);
          bump[point] = Math.max(bump[point], missing * t * t * (3 - 2 * t));
        }
      );
    }
    for (let i = 0; i < count; i++) lift[i] += bump[i];
    update();
  }
  return { height, lift };
}
