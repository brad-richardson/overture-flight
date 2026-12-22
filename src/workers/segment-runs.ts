/**
 * Which stretches of a road are bridge, tunnel or plain ground.
 *
 * Overture gives these as fractions of the whole segment ("bridge from 0.2 to
 * 0.6"), but a map tile only holds the piece of the segment inside it. So the
 * pieces from neighboring tiles are chained together first. A segment too long
 * for that is compared with the separately mapped bridges and with open water.
 */

import type { ParsedFeature, TileBounds } from './types.js';

export type RunState = 'ground' | 'bridge' | 'tunnel';

/** Stretch of a line. `from` and `to` count points, with fractions in between. */
export interface Run {
  from: number;
  to: number;
  state: RunState;
  level: number;
}

interface Range { from: number; to: number }
interface Rules {
  bridges: Range[];
  tunnels: Range[];
  levels: Array<Range & { value: number }>;
}

/** Tiles repeat this share of their neighbors' edge. */
const TILE_BUFFER = 64 / 4096;
const TILE_PIXEL = 1 / 4096;
/** Overture's fractions land on mapped points, give or take rounding, in meters. */
const SNAP = 3;

const WHOLE: Range = { from: 0, to: 1 };

function parseRules(value: unknown): Array<{ range: Range; rule: Record<string, unknown> }> {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((rule: Record<string, unknown>) => {
      const between = rule.between;
      return {
        rule,
        range: Array.isArray(between) && between.length === 2
          ? { from: Number(between[0]), to: Number(between[1]) }
          : WHOLE,
      };
    });
  } catch {
    return [];
  }
}

const covers = (ranges: readonly Range[], at: number): boolean =>
  ranges.some(range => at >= range.from && at <= range.to);

function readRules(properties: Record<string, unknown>): Rules {
  const flags = parseRules(properties.road_flags ?? properties.rail_flags);
  const flagged = (name: string): Range[] => flags
    .filter(({ rule }) => Array.isArray(rule.values) && rule.values.includes(name))
    .map(({ range }) => range);
  return {
    bridges: flagged('is_bridge'),
    tunnels: flagged('is_tunnel'),
    levels: parseRules(properties.level_rules)
      .filter(({ rule }) => typeof rule.value === 'number')
      .map(({ range, rule }) => ({ ...range, value: rule.value as number })),
  };
}

/** True if the feature may be a bridge or tunnel somewhere. Cheap to ask. */
export function hasSpecialRuns(properties: Record<string, unknown>): boolean {
  const flags = properties.road_flags ?? properties.rail_flags;
  return (typeof flags === 'string' && (flags.includes('is_bridge') || flags.includes('is_tunnel')))
    || (typeof properties.level_rules === 'string' && properties.level_rules.includes('value'));
}

/** Neighboring tiles into which roads continue that are partly bridge or tunnel. */
export function getNeededNeighbors({ features, bounds }: SourceTile): Array<{ dx: number; dy: number }> {
  const needed = new Map<string, { dx: number; dy: number }>();
  for (const feature of features) {
    if (feature.layer !== 'segment' || !hasSpecialRuns(feature.properties)
      || (feature.type !== 'LineString' && feature.type !== 'MultiLineString')) continue;
    const { bridges, tunnels } = readRules(feature.properties);
    if (![...bridges, ...tunnels].some(range => range.from > 0 || range.to < 1)) continue;
    for (const line of linesOf(feature)) {
      for (const end of [line[0], line[line.length - 1]]) {
        if (!isCut(end, bounds)) continue;
        const dx = end[0] < bounds.west ? -1 : end[0] > bounds.east ? 1 : 0;
        const dy = end[1] > bounds.north ? -1 : end[1] < bounds.south ? 1 : 0;
        needed.set(`${dx},${dy}`, { dx, dy });
      }
    }
  }
  return [...needed.values()];
}

/** Flat map projection in meters. */
export interface Projection {
  x: (lng: number) => number;
  z: (lat: number) => number;
}

export function linesOf(feature: ParsedFeature): number[][][] {
  return feature.type === 'LineString'
    ? [feature.coordinates as number[][]]
    : feature.coordinates as number[][][];
}

/** Bridges mapped on their own, and water, to recognize a bridge by its place. */
export interface BridgeHints {
  /** Level of the bridge mapped along this line, or null if there is none. */
  bridgeAlong(ax: number, az: number, bx: number, bz: number): number | null;
  isWater(x: number, z: number): boolean;
}

export interface SourceTile {
  bounds: TileBounds;
  features: readonly ParsedFeature[];
}

interface Piece {
  tile: SourceTile;
  /** Points in meters. */
  points: Array<[number, number]>;
  lengths: number[];
  startsHere: boolean;
  endsHere: boolean;
}

/** Position of a piece on its whole segment. */
interface Placement { offset: number; total: number }

function isCut([lng, lat]: number[], bounds: TileBounds): boolean {
  const bufferX = (bounds.east - bounds.west) * (TILE_BUFFER - 1.5 * TILE_PIXEL);
  const bufferY = (bounds.north - bounds.south) * (TILE_BUFFER - 1.5 * TILE_PIXEL);
  return lng <= bounds.west - bufferX || lng >= bounds.east + bufferX
    || lat <= bounds.south - bufferY || lat >= bounds.north + bufferY;
}

/** Distance along the line, and from it, of the point on the line nearest to a given one. */
function locate(piece: Piece, [x, z]: [number, number]): { along: number; away: number } {
  let best = { along: 0, away: Infinity };
  for (let i = 1; i < piece.points.length; i++) {
    const [ax, az] = piece.points[i - 1];
    const dx = piece.points[i][0] - ax;
    const dz = piece.points[i][1] - az;
    const squared = dx * dx + dz * dz;
    const t = squared > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / squared)) : 0;
    const away = Math.hypot(x - ax - t * dx, z - az - t * dz);
    if (away < best.away) best = { along: piece.lengths[i - 1] + t * Math.sqrt(squared), away };
  }
  return best;
}

export class SegmentRuns {
  private readonly pieces = new Map<string, Piece[]>();

  constructor(
    private readonly projection: Projection,
    private readonly hints: BridgeHints,
    tiles: readonly SourceTile[]
  ) {
    for (const tile of tiles) {
      for (const feature of tile.features) {
        const { id } = feature.properties;
        if (feature.layer !== 'segment' || typeof id !== 'string') continue;
        if (feature.type !== 'LineString' && feature.type !== 'MultiLineString') continue;
        const flags = feature.properties.road_flags ?? feature.properties.rail_flags
          ?? feature.properties.level_rules;
        if (typeof flags !== 'string' || !hasSpecialRuns(feature.properties)) continue;
        const pieces = this.pieces.get(id) ?? [];
        for (const line of linesOf(feature)) pieces.push(this.toPiece(line, tile));
        this.pieces.set(id, pieces);
      }
    }
  }

  private toPiece(line: number[][], tile: SourceTile): Piece {
    const points = line.map(([lng, lat]): [number, number] =>
      [this.projection.x(lng), this.projection.z(lat)]);
    const lengths = [0];
    for (let i = 1; i < points.length; i++) {
      lengths.push(lengths[i - 1]
        + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    return {
      tile,
      points,
      lengths,
      startsHere: !isCut(line[0], tile.bounds),
      endsHere: !isCut(line[line.length - 1], tile.bounds),
    };
  }

  /** Follow the segment from tile to tile, from its start to its end. */
  private place(piece: Piece, id: string): Placement | null {
    if (piece.startsHere && piece.endsHere) {
      return { offset: 0, total: piece.lengths[piece.lengths.length - 1] };
    }
    const pieces = this.pieces.get(id) ?? [];
    let current = pieces.find(candidate => candidate.startsHere);
    let offset = 0;
    let found: number | null = null;
    const visited = new Set<Piece>();
    while (current && !visited.has(current)) {
      visited.add(current);
      if (current === piece
        || (current.tile === piece.tile && current.points[0][0] === piece.points[0][0]
          && current.points[0][1] === piece.points[0][1])) found = offset;
      const length = current.lengths[current.lengths.length - 1];
      if (current.endsHere) return found === null ? null : { offset: found, total: offset + length };

      // The next tile's piece starts a little before this one ends.
      const end = current.points[current.points.length - 1];
      let next: { piece: Piece; along: number } | null = null;
      for (const candidate of pieces) {
        if (visited.has(candidate) || candidate.tile === current.tile) continue;
        const spot = locate(candidate, end);
        if (spot.away < SNAP && spot.along < candidate.lengths[candidate.lengths.length - 1] - 0.5
          && (!next || spot.along < next.along)) next = { piece: candidate, along: spot.along };
      }
      if (!next) return null;
      offset += length - next.along;
      current = next.piece;
    }
    return null;
  }

  /** Split one line of a feature into runs. */
  runsOf(feature: ParsedFeature, line: number[][], tile: SourceTile): Run[] {
    const last = line.length - 1;
    if (last < 1) return [];
    const { properties } = feature;
    if (!hasSpecialRuns(properties)) return [{ from: 0, to: last, state: 'ground', level: 0 }];

    const rules = readRules(properties);
    const piece = this.toPiece(line, tile);
    const isPartial = [...rules.bridges, ...rules.tunnels, ...rules.levels]
      .some(range => range.from > 0 || range.to < 1);
    const placement = isPartial ? this.place(piece, String(properties.id)) : { offset: 0, total: 1 };
    return placement
      ? this.runsFromRules(piece, rules, placement, isPartial)
      : this.runsFromPlace(piece, rules);
  }

  private runsFromRules(piece: Piece, rules: Rules, { offset, total }: Placement, isPartial: boolean): Run[] {
    const { lengths } = piece;
    const last = lengths.length - 1;
    const cuts = new Set<number>([0, last]);
    if (isPartial) {
      for (const range of [...rules.bridges, ...rules.tunnels, ...rules.levels]) {
        for (const at of [range.from, range.to]) {
          const target = at * total - offset;
          if (target <= SNAP || target >= lengths[last] - SNAP) continue;
          let i = 1;
          while (lengths[i] < target) i++;
          if (target - lengths[i - 1] < SNAP) cuts.add(i - 1);
          else if (lengths[i] - target < SNAP) cuts.add(i);
          else cuts.add(i - 1 + (target - lengths[i - 1]) / (lengths[i] - lengths[i - 1]));
        }
      }
    }
    const ordered = [...cuts].sort((a, b) => a - b);
    const lengthAt = (point: number): number => {
      const i = Math.min(last - 1, Math.floor(point));
      return lengths[i] + (lengths[i + 1] - lengths[i]) * (point - i);
    };
    const runs: Run[] = [];
    for (let i = 1; i < ordered.length; i++) {
      const from = ordered[i - 1];
      const to = ordered[i];
      const at = isPartial ? (offset + (lengthAt(from) + lengthAt(to)) / 2) / total : 0.5;
      const isBridge = covers(rules.bridges, at);
      const level = rules.levels.find(range => covers([range], at))?.value ?? 0;
      runs.push({
        from,
        to,
        state: isBridge ? 'bridge' : covers(rules.tunnels, at) || level < 0 ? 'tunnel' : 'ground',
        level: isBridge ? Math.max(1, level) : level,
      });
    }
    return runs;
  }

  private runsFromPlace(piece: Piece, rules: Rules): Run[] {
    const usual = Math.max(1, ...rules.levels.map(({ value }) => value));
    const runs: Run[] = [];
    for (let i = 1; i < piece.points.length; i++) {
      const [ax, az] = piece.points[i - 1];
      const [bx, bz] = piece.points[i];
      let state: RunState = 'ground';
      let level = 0;
      if (rules.bridges.length > 0) {
        const mapped = this.hints.bridgeAlong(ax, az, bx, bz);
        if (mapped !== null || this.hints.isWater((ax + bx) / 2, (az + bz) / 2)) {
          state = 'bridge';
          level = Math.max(1, mapped ?? usual);
        }
      } else if (rules.tunnels.length > 0 && this.hints.isWater((ax + bx) / 2, (az + bz) / 2)) {
        state = 'tunnel';
        level = -1;
      }
      const previous = runs[runs.length - 1];
      if (previous && previous.state === state && previous.level === level) previous.to = i;
      else runs.push({ from: i - 1, to: i, state, level });
    }
    return runs;
  }
}

/** The points of a line between two fractional positions. */
export function sliceLine<T extends number[]>(line: readonly T[], from: number, to: number): T[] {
  const at = (position: number): T => {
    const i = Math.min(line.length - 2, Math.floor(position));
    const t = position - i;
    if (t <= 0) return line[i];
    if (t >= 1) return line[i + 1];
    return line[i].map((value, k) => value + (line[i + 1][k] - value) * t) as T;
  };
  const points = [at(from)];
  for (let i = Math.floor(from) + 1; i < to; i++) points.push(line[i]);
  points.push(at(to));
  return points;
}
