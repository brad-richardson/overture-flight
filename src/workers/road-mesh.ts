/**
 * Roads and bridges of one tile as a single mesh.
 *
 * Nothing here can flicker against the ground. The top of a road is cut along
 * the very triangles the ground is drawn with, and every corner of every piece
 * lies at least ROAD_CLEARANCE above its triangle. Two flat pieces that keep
 * that distance at their corners keep it everywhere between them.
 *
 * The one exception is where a raised road ends. It dips into the ground there,
 * and since the same road is painted below in the same color, nobody can tell
 * which of the two is drawn.
 *
 * Roads do not overlap each other either. Side roads stop at the edge of the
 * road they join, and decks side by side share the space between them.
 */

import type { BridgeHintIndex, Pylon } from './bridge-hints.js';
import { grow, MIN_RAISED_WIDTH, NetworkKind, type Link, type Rect, type RoadNetwork } from './road-network.js';
import type { RoadHeights } from './road-heights.js';
import { gridCrossings, splitOnGrid, type TerrainSurface } from './terrain-surface.js';

/** Least height of a road over the drawn ground, in meters. */
export const ROAD_CLEARANCE = 0.35;
/** Roads raised less than this just stay painted on the ground. */
const MIN_LIFT = 0.3;
/** Where a raised road ends, it dips this far under the painted road it becomes. */
const SINK = -0.25;
/** Roads get side walls from this height up. */
const MIN_WALL = 0.6;
/** Walls reach this far into the ground, so no gap shows below them. */
const FOOTING = 1.5;
const PIER_FOOTING = 4;

const DECK_THICKNESS: Record<NetworkKind, number> = {
  [NetworkKind.Road]: 1.3,
  [NetworkKind.Path]: 0.6,
  [NetworkKind.Rail]: 1.5,
};
const PARAPET: Record<NetworkKind, number> = {
  [NetworkKind.Road]: 0.9,
  [NetworkKind.Path]: 0.9,
  [NetworkKind.Rail]: 0.5,
};
/** Decks closer in height than this belong together, side by side. */
const SAME_DECK = 2.5;
const MIN_PIER_HEIGHT = 3;

/** What a surface is made of. The road shader draws lane lines to suit. */
export const RoadSurface = { Concrete: 0, Plain: 1, TwoWay: 2, OneWay: 3, Rail: 4 } as const;
type RoadSurface = (typeof RoadSurface)[keyof typeof RoadSurface];

/** Lane positions are stored as 16-bit fractions of these ranges, in meters. */
export const ACROSS_RANGE = 64;
export const ALONG_RANGE = 1024;
/** Lane markings repeat after this distance, so long roads can start over. */
export const MARKING_PERIOD = 12;

export interface RoadMeshData {
  positions: Float32Array<ArrayBuffer>;
  /** Direction, and an unused fourth value. */
  normals: Int8Array<ArrayBuffer>;
  /** Meters from the middle, half width, meters along, and what packSurface gives. */
  lanes: Int16Array<ArrayBuffer>;
  /** How strongly lines and kerbs show, and three unused values. */
  marks: Uint8Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** A sphere around all corners, so that the main thread need not measure them. */
  sphere: { center: Vec3; radius: number };
}

/** RoadSurface and the place on ROAD_RAMP in one number from 0 to 1. */
export const SURFACE_STEPS = 8;
export const packSurface = (surface: RoadSurface, tone: number): number =>
  (surface + 0.05 + tone * 0.9) / SURFACE_STEPS;

type Vec2 = readonly [number, number];
type Vec3 = readonly [number, number, number];

/** A sphere around points given as x, y, z after one another. Same as three's own. */
function getSphere(positions: Float32Array): RoadMeshData['sphere'] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i]);
    max[i % 3] = Math.max(max[i % 3], positions[i]);
  }
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    radius = Math.max(radius, Math.hypot(
      positions[i] - center[0], positions[i + 1] - center[1], positions[i + 2] - center[2]));
  }
  return { center, radius };
}

class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly lanes: number[] = [];
  private readonly marks: number[] = [];
  private readonly indices: number[] = [];

  /** Add a flat convex polygon. Corners are x, y, z, across, along and strength of the markings. */
  add(
    corners: ReadonlyArray<readonly [number, number, number, number, number, number?]>,
    normal: readonly [number, number, number],
    tone: number,
    surface: RoadSurface,
    halfWidth: number
  ): void {
    const first = this.positions.length / 3;
    const start = Math.floor(corners[0][4] / MARKING_PERIOD) * MARKING_PERIOD;
    const scale = 127 / Math.hypot(...normal);
    for (const [x, y, z, across, along, marks = 0] of corners) {
      this.positions.push(x, y, z);
      this.normals.push(normal[0] * scale, normal[1] * scale, normal[2] * scale, 0);
      this.lanes.push(
        (across / ACROSS_RANGE) * 32767,
        (halfWidth / ACROSS_RANGE) * 32767,
        ((along - start) / ALONG_RANGE) * 32767,
        packSurface(surface, tone) * 32767
      );
      this.marks.push(marks * 255, 0, 0, 0);
    }
    // Corners must run counterclockwise, seen from the side the normal points to.
    // Backs of faces are lit from the other side, and would come out dark.
    let facing = 0;
    for (let i = 2; i < corners.length; i++) {
      const [ax, ay, az] = corners[0];
      const [ux, uy, uz] = [corners[i - 1][0] - ax, corners[i - 1][1] - ay, corners[i - 1][2] - az];
      const [vx, vy, vz] = [corners[i][0] - ax, corners[i][1] - ay, corners[i][2] - az];
      facing += (uy * vz - uz * vy) * normal[0] + (uz * vx - ux * vz) * normal[1] + (ux * vy - uy * vx) * normal[2];
    }
    const turn = facing < 0 ? 1 : 0;
    for (let i = 2; i < corners.length; i++) this.indices.push(first, first + i - 1 + turn, first + i - turn);
  }

  finish(): RoadMeshData | null {
    if (this.indices.length === 0) return null;
    const positions = new Float32Array(this.positions);
    return {
      positions,
      normals: new Int8Array(this.normals.map(Math.round)),
      lanes: new Int16Array(this.lanes.map(Math.round)),
      marks: new Uint8Array(this.marks.map(Math.round)),
      indices: new Uint32Array(this.indices),
      sphere: getSphere(positions),
    };
  }
}

/** One end of a road piece, with its left and right edge. */
interface Section {
  left: Vec2;
  right: Vec2;
  halfLeft: number;
  halfRight: number;
  y: number;
  /** Least height over the ground. Below zero where the road dips into it. */
  clearance: number;
  /** 0 where lines and kerbs should be gone, 1 where they show. */
  marks: number;
  /** Height of the walls at the road's edges. */
  parapetLeft: number;
  parapetRight: number;
}

const GRID = 40;
/** Half of the widest road there is, with some margin. */
const MAX_HALF_WIDTH = 18;

interface RaisedLinks {
  raised: Link[];
  /** Raised links at a point. */
  raisedAt: (point: number) => Link[];
}

/**
 * Put straight stretches of road that were cut into short links back together
 * where they stay on the ground. Their first and last links stay separate where
 * a road joins, so that lane lines can fade out in front of the junction.
 */
function joinStretches(cut: readonly Link[], isOnGround: (link: Link) => boolean): RaisedLinks {
  const at = new Map<number, Link[]>();
  const connect = (links: readonly Link[]): void => {
    at.clear();
    for (const link of links) {
      for (const point of [link.a, link.b]) {
        const list = at.get(point);
        if (list) list.push(link); else at.set(point, [link]);
      }
    }
  };
  connect(cut);
  const raised: Link[] = [];
  let isOpen = false;
  for (const link of cut) {
    const last = raised[raised.length - 1];
    const isJoinable = isOnGround(link) && at.get(link.a)!.length === 2 && at.get(link.b)!.length === 2;
    if (isOpen && isJoinable && last.stretch === link.stretch && last.b === link.a) {
      raised[raised.length - 1] = { ...last, b: link.b, length: last.length + link.length };
    } else {
      raised.push(link);
    }
    isOpen = isJoinable;
  }
  connect(raised);
  return { raised, raisedAt: point => at.get(point) ?? [] };
}

/** Cables run between towers this far apart, in meters. */
const SPAN_MIN = 150;
const SPAN_MAX = 2200;
const CABLE_THICKNESS = 1.4;
const CABLE_STEPS = 24;
/** The cable dips to this height over the deck halfway between its towers. */
const CABLE_DIP = 4;

export interface RoadMeshOptions {
  /** Raise every road, not only those that lead to a bridge. */
  raiseAll: boolean;
}

export function buildRoadMesh(
  network: RoadNetwork,
  { height, lift }: RoadHeights,
  terrain: TerrainSurface,
  hints: Pick<BridgeHintIndex, 'isHung' | 'pylons'>,
  home: Rect,
  options: RoadMeshOptions
): RoadMeshData | null {
  const { xs, zs, links } = network;
  const mesh = new MeshBuilder();
  const grid = terrain.center;

  const isBridgePoint = new Uint8Array(xs.length);
  for (const link of links) if (link.isBridge) isBridgePoint[link.a] = isBridgePoint[link.b] = 1;
  const isRaised = (link: Link): boolean => link.isBridge
    || Math.max(lift[link.a], lift[link.b]) > MIN_LIFT
    || isBridgePoint[link.a] + isBridgePoint[link.b] > 0 // Leads from the bridge down to the ground
    || (options.raiseAll && link.way.kind === NetworkKind.Road && link.way.width >= MIN_RAISED_WIDTH);
  const isHome = (link: Link): boolean => {
    const x = (xs[link.a] + xs[link.b]) / 2;
    const z = (zs[link.a] + zs[link.b]) / 2;
    return x >= home.minX && x < home.maxX && z >= home.minZ && z < home.maxZ;
  };

  // Links beyond the border still decide how this tile's roads join and share space.
  const around = grow(home, 60);
  const isAround = ({ a, b }: Link): boolean =>
    Math.min(xs[a], xs[b]) < around.maxX && Math.max(xs[a], xs[b]) > around.minX
    && Math.min(zs[a], zs[b]) < around.maxZ && Math.max(zs[a], zs[b]) > around.minZ;
  const cut: Link[] = links.filter(link => isAround(link) && isRaised(link));
  if (cut.length === 0) return null;
  const { raised, raisedAt } = joinStretches(cut, link => !link.isBridge
    && Math.max(lift[link.a], lift[link.b]) < 0.01
    && isBridgePoint[link.a] + isBridgePoint[link.b] === 0);

  // Look up nearby roads, to keep side-by-side decks from overlapping.
  const cells = new Map<number, Link[]>();
  const cellKey = (x: number, z: number): number =>
    (Math.floor(x / GRID) + 4096) * 8192 + Math.floor(z / GRID) + 4096;
  for (const link of raised) {
    const steps = Math.ceil(link.length / (GRID / 2));
    const keys = new Set(Array.from({ length: steps + 1 }, (_, i) => cellKey(
      xs[link.a] + ((xs[link.b] - xs[link.a]) * i) / steps, zs[link.a] + ((zs[link.b] - zs[link.a]) * i) / steps)));
    for (const key of keys) {
      const cell = cells.get(key);
      if (cell) cell.push(link); else cells.set(key, [link]);
    }
  }
  /** Links that may come within `reach` of a place. Can hold one twice. */
  const nearby = (x: number, z: number, reach: number): Link[] => {
    const found: Link[] = [];
    for (let cx = Math.floor((x - reach) / GRID); cx <= Math.floor((x + reach) / GRID); cx++) {
      for (let cz = Math.floor((z - reach) / GRID); cz <= Math.floor((z + reach) / GRID); cz++) {
        const cell = cells.get((cx + 4096) * 8192 + cz + 4096);
        if (cell) for (const link of cell) found.push(link);
      }
    }
    return found;
  };

  const otherEnd = (link: Link, point: number): number => (link.a === point ? link.b : link.a);
  const directionFrom = (link: Link, point: number): Vec2 => {
    const to = otherEnd(link, point);
    const dx = xs[to] - xs[point];
    const dz = zs[to] - zs[point];
    const length = Math.hypot(dx, dz) || 1;
    return [dx / length, dz / length];
  };

  /** The two links that carry straight on through a point. Others join from the side. */
  const throughPairs = new Map<number, [Link, Link] | null>();
  const throughPair = (point: number): [Link, Link] | null => {
    const known = throughPairs.get(point);
    if (known !== undefined) return known;
    const list = raisedAt(point);
    let best: [Link, Link] | null = null;
    let bestScore = list.length > 2 ? 0.2 : -0.5; // Sharper turns than this are corners, not bends.
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (list[i].way.kind !== list[j].way.kind) continue;
        const [ax, az] = directionFrom(list[i], point);
        const [bx, bz] = directionFrom(list[j], point);
        const score = -(ax * bx + az * bz) - Math.abs(list[i].way.width - list[j].way.width) * 0.01;
        if (score > bestScore) { bestScore = score; best = [list[i], list[j]]; }
      }
    }
    throughPairs.set(point, best);
    return best;
  };

  /** Share the space between two decks that lie side by side. */
  const room = (
    others: readonly Link[], point: number, [dx, dz]: Vec2, half: number
  ): { half: number; isShared: boolean } => {
    const x = xs[point];
    const z = zs[point];
    let result = { half, isShared: false };
    for (const other of others) {
      if (other.a === point || other.b === point) continue;
      const ox = xs[other.a] - x;
      const oz = zs[other.a] - z;
      const ex = xs[other.b] - xs[other.a];
      const ez = zs[other.b] - zs[other.a];
      const cross = dx * ez - dz * ex;
      if (Math.abs(cross) < Math.hypot(ex, ez) * 0.6) continue; // Not side by side
      const distance = (ox * ez - oz * ex) / cross;
      const along = (ox * dz - oz * dx) / cross;
      const otherHalf = other.way.width / 2;
      if (distance <= 0.05 || distance > half + otherHalf + 0.8 || along < 0 || along > 1) continue;
      const y = height[other.a] + (height[other.b] - height[other.a]) * along;
      if (Math.abs(y - height[point]) > SAME_DECK) continue;
      const share = Math.min(half, (distance * half) / (half + otherHalf));
      if (share <= result.half) result = { half: share, isShared: true };
    }
    return result;
  };

  const sectionAt = (link: Link, point: number): Section => {
    const pair = throughPair(point);
    const partner = pair && (pair[0] === link ? pair[1] : pair[1] === link ? pair[0] : null);
    // Left and right as seen going from a to b.
    let [dx, dz] = directionFrom(link, point);
    if (point === link.b) { dx = -dx; dz = -dz; }
    let half = link.way.width / 2;
    let miter = 1;
    if (partner) {
      let [px, pz] = directionFrom(partner, point);
      if (point === link.a) { px = -px; pz = -pz; }
      const length = Math.hypot(dx + px, dz + pz);
      miter = Math.min(1.6, 2 / length);
      dx = (dx + px) / length;
      dz = (dz + pz) / length;
      half = (half + partner.way.width / 2) / 2;
    }
    const left: Vec2 = [dz, -dx];
    const right: Vec2 = [-dz, dx];
    const others = nearby(xs[point], zs[point], half + MAX_HALF_WIDTH);
    const leftRoom = room(others, point, left, half);
    const rightRoom = room(others, point, right, half);

    const list = raisedAt(point);
    const isJunction = list.length > 2;
    const above = height[point] - terrain.heightAt(xs[point], zs[point]);
    const isInner = list.length === 2 && list.every(other => other.isBridge);
    const parapet = isJunction ? 0
      : PARAPET[link.way.kind] * (isInner ? 1 : Math.max(0, Math.min(1, (above - 1) / 2)));
    // Where a raised road ends, let it run into the painted one.
    const isEnd = list.length === 1 && !link.isBridge;
    const edge = (side: Vec2, half: number): Vec2 => {
      const x = xs[point] + side[0] * half * miter;
      const z = zs[point] + side[1] * half * miter;
      if (partner || !isJunction || !pair) return [x, z];
      // A side road stops at the edge of the road it joins.
      const [ax, az] = directionFrom(pair[0], point);
      const [bx, bz] = directionFrom(pair[1], point);
      const length = Math.hypot(ax - bx, az - bz) || 1;
      let normal: Vec2 = [-(az - bz) / length, (ax - bx) / length];
      const [ox, oz] = directionFrom(link, point);
      let outward = ox * normal[0] + oz * normal[1];
      if (outward < 0) { normal = [-normal[0], -normal[1]]; outward = -outward; }
      const wanted = (pair[0].way.width + pair[1].way.width) / 4 - 0.1;
      const sideways = (side[0] * normal[0] + side[1] * normal[1]) * half;
      const back = Math.max(0, Math.min(link.length * 0.8, (wanted - sideways) / Math.max(outward, 0.05)));
      return [x + ox * back, z + oz * back];
    };
    const leftEdge = edge(left, leftRoom.half);
    const rightEdge = edge(right, rightRoom.half);
    return {
      left: leftEdge,
      right: rightEdge,
      halfLeft: leftRoom.half,
      halfRight: rightRoom.half,
      y: isEnd ? Math.min(height[point], terrain.heightAt(xs[point], zs[point]) + SINK) : height[point],
      clearance: isEnd ? SINK : ROAD_CLEARANCE,
      marks: isJunction || isEnd ? 0 : 1,
      parapetLeft: leftRoom.isShared ? 0 : parapet,
      parapetRight: rightRoom.isShared ? 0 : parapet,
    };
  };

  const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
  const topAt = (x: number, z: number, y: number, clearance: number): number =>
    Math.max(y, terrain.heightAt(x, z) + clearance);

  const addTop = (link: Link, from: Section, to: Section, surface: RoadSurface): void => {
    const half = link.way.width / 2;
    const { along, length } = link;
    const corners = [
      [...from.left, from.y, -from.halfLeft, along, from.marks, from.clearance],
      [...from.right, from.y, from.halfRight, along, from.marks, from.clearance],
      [...to.right, to.y, to.halfRight, along + length, to.marks, to.clearance],
      [...to.left, to.y, -to.halfLeft, along + length, to.marks, to.clearance],
    ];
    const slope = (to.y - from.y) / length;
    const dx = (xs[link.b] - xs[link.a]) / length;
    const dz = (zs[link.b] - zs[link.a]) / length;
    const normal = [-slope * dx, 1, -slope * dz] as const;
    // Two triangles, since the four corners need not lie in one plane.
    for (const triangle of [[corners[0], corners[1], corners[2]], [corners[0], corners[2], corners[3]]]) {
      let isLifted = false;
      const pieces = splitOnGrid(grid, triangle).map(piece =>
        piece.map(([x, z, y, across, at, marks, clearance]) => {
          const top = topAt(x, z, y, clearance);
          if (top > y + 0.001) isLifted = true;
          return [x, top, z, across, at, marks] as const;
        }));
      // If the ground is out of the way everywhere, there was no need to cut.
      const kept = isLifted ? pieces
        : [triangle.map(([x, z, y, across, at, marks]) => [x, y, z, across, at, marks] as const)];
      for (const piece of kept) mesh.add(piece, normal, link.way.tone, surface, half);
    }
  };

  const addSide = (
    link: Link, a: Vec2, b: Vec2, from: Section, to: Section, parapetA: number, parapetB: number, out: Vec2
  ): void => {
    const thickness = DECK_THICKNESS[link.way.kind];
    const cuts = [0, ...gridCrossings(grid, a[0], a[1], b[0], b[1]), 1];
    const cornerAt = (t: number): { x: number; z: number; top: number; bottom: number } => {
      const x = mix(a[0], b[0], t);
      const z = mix(a[1], b[1], t);
      const floor = terrain.heightAt(x, z);
      const y = topAt(x, z, mix(from.y, to.y, t), mix(from.clearance, to.clearance, t));
      const hangs = link.isBridge && y - thickness > floor + 0.5;
      return { x, z, top: y + mix(parapetA, parapetB, t), bottom: hangs ? y - thickness : floor - FOOTING };
    };
    let start = cornerAt(0);
    for (let i = 1; i < cuts.length; i++) {
      const end = cornerAt(cuts[i]);
      mesh.add([
        [start.x, start.top, start.z, 0, 0], [end.x, end.top, end.z, 0, 0],
        [end.x, end.bottom, end.z, 0, 0], [start.x, start.bottom, start.z, 0, 0],
      ], [out[0], 0, out[1]], 0.5, RoadSurface.Concrete, 1);
      start = end;
    }
  };

  const addUnderside = (link: Link, from: Section, to: Section): void => {
    const thickness = DECK_THICKNESS[link.way.kind];
    const corners = [[from.left, from.y], [to.left, to.y], [to.right, to.y], [from.right, from.y]] as const;
    if (corners.some(([[x, z], y]) => y - thickness < terrain.heightAt(x, z) + 0.5)) return;
    mesh.add(corners.map(([[x, z], y]) => [x, y - thickness, z, 0, 0] as const),
      [0, -1, 0], 0.5, RoadSurface.Concrete, 1);
  };

  /** Close the end of a bridge that stops in the air. */
  const addCap = (link: Link, section: Section, point: number): void => {
    const [dx, dz] = directionFrom(link, point);
    addSide(link, section.left, section.right, section, section, 0, 0, [-dx, -dz]);
  };

  const addPiers = (): void => {
    const homeBridges = raised.filter(link => link.isBridge && isHome(link));
    const used = new Set<Link>();
    for (const first of homeBridges) {
      if (used.has(first)) continue;
      // Collect the whole unbranched stretch, then space its piers evenly.
      const chain: Array<{ link: Link; isForward: boolean }> = [{ link: first, isForward: true }];
      used.add(first);
      for (const forward of [true, false]) {
        let point = forward ? first.b : first.a;
        for (;;) {
          const pair = throughPair(point);
          const previous = forward ? chain[chain.length - 1].link : chain[0].link;
          const next = pair && (pair[0] === previous ? pair[1] : pair[1] === previous ? pair[0] : null);
          if (!next || !next.isBridge || used.has(next) || !isHome(next)) break;
          used.add(next);
          const isForward = (next.a === point) === forward;
          if (forward) chain.push({ link: next, isForward }); else chain.unshift({ link: next, isForward });
          point = otherEnd(next, point);
        }
      }
      const total = chain.reduce((sum, { link }) => sum + link.length, 0);
      const highest = Math.max(...chain.map(({ link }) =>
        height[link.a] - terrain.heightAt(xs[link.a], zs[link.a])));
      const spacing = Math.max(32, Math.min(130, highest * 3.2));
      const count = Math.round(total / spacing);
      let passed = 0;
      let next = 0;
      for (const { link, isForward } of chain) {
        for (; next < count && ((next + 0.5) * total) / count <= passed + link.length; next++) {
          const t = (((next + 0.5) * total) / count - passed) / link.length;
          addPier(link, isForward ? t : 1 - t);
        }
        passed += link.length;
      }
    }
  };

  const addPier = (link: Link, t: number): void => {
    const x = mix(xs[link.a], xs[link.b], t);
    const z = mix(zs[link.a], zs[link.b], t);
    const floor = terrain.heightAt(x, z);
    const top = mix(height[link.a], height[link.b], t) - DECK_THICKNESS[link.way.kind];
    if (top - floor < MIN_PIER_HEIGHT) return;
    const tall = top - floor;
    const across = link.way.width * 0.3;
    const deep = Math.max(0.5, Math.min(2.5, tall * 0.06));
    if (hints.isHung(x, z) || isBlocked(link, x, z, top, across) || isCarried(link, x, z, top)) return;
    const [dx, dz] = directionFrom(link, link.a);
    const corner = (u: number, v: number): Vec2 =>
      [x + dx * deep * u - dz * across * v, z + dz * deep * u + dx * across * v];
    const corners = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % 4];
      mesh.add([
        [a[0], top, a[1], 0, 0], [b[0], top, b[1], 0, 0],
        [b[0], floor - PIER_FOOTING, b[1], 0, 0], [a[0], floor - PIER_FOOTING, a[1], 0, 0],
      ], [(a[0] + b[0]) / 2 - x, 0, (a[1] + b[1]) / 2 - z], 0.5, RoadSurface.Concrete, 1);
    });
  };

  /** Piers must not stand on the road below. */
  const groundCells = new Map<number, Link[]>();
  for (const link of links) {
    if (link.way.kind === NetworkKind.Path || !isAround(link)) continue;
    const key = cellKey((xs[link.a] + xs[link.b]) / 2, (zs[link.a] + zs[link.b]) / 2);
    const cell = groundCells.get(key);
    if (cell) cell.push(link); else groundCells.set(key, [link]);
  }
  const isBlocked = (own: Link, x: number, z: number, top: number, across: number): boolean => {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const link of groundCells.get(cellKey(x + dx * GRID, z + dz * GRID)) ?? []) {
          if (link === own || Math.min(height[link.a], height[link.b]) > top) continue;
          const lx = xs[link.b] - xs[link.a];
          const lz = zs[link.b] - zs[link.a];
          const t = Math.max(0, Math.min(1,
            ((x - xs[link.a]) * lx + (z - zs[link.a]) * lz) / (link.length * link.length)));
          const away = Math.hypot(x - xs[link.a] - t * lx, z - zs[link.a] - t * lz);
          if (away < link.way.width / 2 + across * 0.7) return true;
        }
      }
    }
    return false;
  };

  /** A path beside a wider deck rests on the piers of that deck. */
  const isCarried = (own: Link, x: number, z: number, top: number): boolean => {
    if (own.way.kind !== NetworkKind.Path) return false;
    for (const link of nearby(x, z, GRID)) {
      if (!link.isBridge || link.way.kind === NetworkKind.Path) continue;
      if (Math.abs((height[link.a] + height[link.b]) / 2 - top) > 2 * SAME_DECK) continue;
      if (Math.hypot((xs[link.a] + xs[link.b]) / 2 - x, (zs[link.a] + zs[link.b]) / 2 - z) < 25) return true;
    }
    return false;
  };

  /** Deck height next to a place on the axis of a big bridge, or null if there is no deck. */
  const deckNear = (x: number, z: number): number | null => {
    let best: number | null = null;
    let nearest = 30;
    for (const point of bridgePoints) {
      const away = Math.hypot(xs[point] - x, zs[point] - z);
      if (away < nearest) { nearest = away; best = height[point]; }
    }
    return best;
  };
  let bridgePoints: number[] = [];

  /** Main cables of suspension bridges, from tower to tower and down to the shore. */
  const addCables = (): void => {
    if (hints.pylons.length === 0) return;
    bridgePoints = [...new Set(links.flatMap(link =>
      (link.isBridge && link.way.kind !== NetworkKind.Path ? [link.a, link.b] : [])))];

    const spans: Array<[Pylon, Pylon]> = [];
    hints.pylons.forEach((a, i) => hints.pylons.slice(i + 1).forEach(b => {
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length < SPAN_MIN || length > SPAN_MAX) return;
      if ([0.1, 0.3, 0.5, 0.7, 0.9].some(t => deckNear(mix(a.x, b.x, t), mix(a.z, b.z, t)) === null)) return;
      // Skip pairs with a third tower between them.
      if (hints.pylons.some(c => c !== a && c !== b
        && Math.hypot(c.x - a.x, c.z - a.z) + Math.hypot(c.x - b.x, c.z - b.z) < length * 1.02)) return;
      spans.push([a, b]);
    }));

    for (const [a, b] of spans) {
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      const dir: Vec2 = [(b.x - a.x) / length, (b.z - a.z) / length];
      const side: Vec2 = [-dir[1], dir[0]];
      const reach = (pylon: Pylon): number => Math.max(...pylon.outline.map(([x, z]) =>
        Math.abs((x - pylon.x) * side[0] + (z - pylon.z) * side[1])));
      const offset = Math.min(reach(a), reach(b)) * 0.8;
      const topOf = (pylon: Pylon): number => (pylon.height !== null
        ? terrain.heightAt(pylon.x, pylon.z) + pylon.height
        : (deckNear(pylon.x, pylon.z) ?? 0) + length / 8) - 2;
      const deckAt = (at: number): number | null => deckNear(a.x + dir[0] * at, a.z + dir[1] * at);
      const middle = (deckAt(length / 2) ?? 0) + CABLE_DIP;

      const strand = (from: number, to: number, heightAt: (t: number) => number): void => {
        for (const lateral of [-offset, offset]) {
          const at = (t: number): readonly [number, number, number] => {
            const along = mix(from, to, t);
            return [a.x + dir[0] * along + side[0] * lateral, heightAt(t), a.z + dir[1] * along + side[1] * lateral];
          };
          for (let i = 0; i < CABLE_STEPS; i++) {
            const p = at(i / CABLE_STEPS);
            const q = at((i + 1) / CABLE_STEPS);
            const x = (p[0] + q[0]) / 2;
            const z = (p[2] + q[2]) / 2;
            if (x < home.minX || x >= home.maxX || z < home.minZ || z >= home.maxZ) continue;
            const h = CABLE_THICKNESS / 2;
            mesh.add([[p[0], p[1] + h, p[2], 0, 0], [q[0], q[1] + h, q[2], 0, 0],
              [q[0], q[1] - h, q[2], 0, 0], [p[0], p[1] - h, p[2], 0, 0]],
            [side[0], 0, side[1]], 0.5, RoadSurface.Concrete, 1);
            mesh.add([[p[0] + side[0] * h, p[1], p[2] + side[1] * h, 0, 0],
              [q[0] + side[0] * h, q[1], q[2] + side[1] * h, 0, 0],
              [q[0] - side[0] * h, q[1], q[2] - side[1] * h, 0, 0],
              [p[0] - side[0] * h, p[1], p[2] - side[1] * h, 0, 0]],
            [0, 1, 0], 0.5, RoadSurface.Concrete, 1);
          }
        }
      };

      const topA = topOf(a);
      const topB = topOf(b);
      strand(0, length, t => {
        const top = mix(topA, topB, t);
        return middle + (top - middle) * (2 * t - 1) ** 2;
      });
      // Towards the shore, the cable comes down to the deck where the deck allows.
      for (const [start, sign, top] of [[0, -1, topA], [length, 1, topB]] as const) {
        let end = 0;
        while (end < length * 0.42 && deckAt(start + sign * (end + 25)) !== null) end += 25;
        const deck = deckAt(start + sign * end);
        if (end < 75 || deck === null) continue;
        strand(start, start + sign * end, t => mix(deck, top, (1 - t) * (0.72 + 0.28 * (1 - t))));
      }
    }
  };

  const surfaceOf = (link: Link): RoadSurface => {
    if (link.way.kind === NetworkKind.Rail) return RoadSurface.Rail;
    if (link.way.kind === NetworkKind.Path || link.way.width < 6) return RoadSurface.Plain;
    return link.way.isOneway ? RoadSurface.OneWay : RoadSurface.TwoWay;
  };

  const above = (point: number): number => height[point] - terrain.heightAt(xs[point], zs[point]);
  for (const link of raised) {
    if (!isHome(link)) continue;
    const from = sectionAt(link, link.a);
    const to = sectionAt(link, link.b);
    addTop(link, from, to, surfaceOf(link));
    if (link.isBridge || Math.max(above(link.a), above(link.b)) > MIN_WALL) {
      const [dx, dz] = directionFrom(link, link.a);
      addSide(link, from.left, to.left, from, to, from.parapetLeft, to.parapetLeft, [dz, -dx]);
      addSide(link, from.right, to.right, from, to, from.parapetRight, to.parapetRight, [-dz, dx]);
    }
    if (!link.isBridge) continue;
    addUnderside(link, from, to);
    for (const [point, section] of [[link.a, from], [link.b, to]] as const) {
      if (raisedAt(point).length === 1) addCap(link, section, point);
    }
  }
  addPiers();
  addCables();
  return mesh.finish();
}
