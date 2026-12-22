/**
 * Which neighboring tiles a tile needs for its roads and bridges.
 *
 * Tiles are large downloads, so only roads that can't be understood from the
 * tile itself are followed: those that are partly bridge or tunnel, whose
 * fractions count from the far end of the road, and bridges over the border,
 * whose height depends on where they end. The painter and the builder of 3D
 * bridges both use this, so they agree on where a bridge is.
 */

import type { ParsedFeature, TileBounds } from './types.js';
import { getRoadStyle } from './road-style.js';
import { getSpecialParts, isCut, linesOf, type SourceTile } from './segment-runs.js';

export interface PlacedTile extends SourceTile {
  /** Tiles away from the one being drawn. */
  dx: number;
  dy: number;
}

export interface TileOffset { dx: number; dy: number }

/** A road worth following, from one tile to the next. */
interface Trail { id: string; feature: ParsedFeature; isBridge: boolean; isPartial: boolean }

const placeKey = (dx: number, dy: number): string => `${dx},${dy}`;

function getTrails(tile: PlacedTile, followBridges: boolean): Trail[] {
  const trails: Trail[] = [];
  for (const feature of tile.features) {
    if (feature.layer !== 'segment' || (feature.type !== 'LineString' && feature.type !== 'MultiLineString')) continue;
    const parts = getSpecialParts(feature.properties);
    if (!parts || !(parts.isPartial || (followBridges && parts.isBridge))) continue;
    if (!getRoadStyle(feature.properties)) continue; // Never drawn, like subways
    trails.push({ id: String(feature.properties.id), feature, ...parts });
  }
  return trails;
}

const offsetOf = ([lng, lat]: number[], { west, east, north, south }: TileBounds): TileOffset => ({
  dx: lng < west ? -1 : lng > east ? 1 : 0,
  dy: lat > north ? -1 : lat < south ? 1 : 0,
});

/** Every tile a line passes through, however briefly, as distances from its own. */
function getOffsetsAlong(line: number[][], bounds: TileBounds): TileOffset[] {
  const offsets: TileOffset[] = [];
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const dx = line[i][0] - ax;
    const dy = line[i][1] - ay;
    const cuts = [0, 1, (bounds.west - ax) / dx, (bounds.east - ax) / dx, (bounds.north - ay) / dy, (bounds.south - ay) / dy]
      .filter(t => t >= 0 && t <= 1)
      .sort((a, b) => a - b);
    for (let k = 1; k < cuts.length; k++) {
      const t = (cuts[k - 1] + cuts[k]) / 2;
      offsets.push(offsetOf([ax + dx * t, ay + dy * t], bounds));
    }
  }
  return offsets;
}

/** Neighbors that the given tiles lead to, but that are not among them yet. The first tile is home. */
function findNextTiles(tiles: readonly PlacedTile[], followBridges: boolean): TileOffset[] {
  const places = new Map(tiles.map(tile =>
    [placeKey(tile.dx, tile.dy), { tile, trails: getTrails(tile, followBridges) }]));
  const missing = new Map<string, TileOffset>();
  const seen = new Set<Trail>();
  const queue = places.get(placeKey(tiles[0].dx, tiles[0].dy))!.trails.map(trail => ({ tile: tiles[0], trail }));

  while (queue.length > 0) {
    const { tile, trail } = queue.pop()!;
    if (seen.has(trail)) continue;
    seen.add(trail);
    for (const line of linesOf(trail.feature)) {
      // A road is followed to where it goes on. A bridge also needs every tile
      // it touches, because what it stands on or connects to matters.
      const offsets = followBridges && trail.isBridge
        ? getOffsetsAlong(line, tile.bounds)
        : [line[0], line[line.length - 1]].filter(end => isCut(end, tile.bounds)).map(end => offsetOf(end, tile.bounds));
      for (const offset of offsets) {
        const dx = tile.dx + offset.dx;
        const dy = tile.dy + offset.dy;
        if ((offset.dx === 0 && offset.dy === 0) || Math.abs(dx) > 1 || Math.abs(dy) > 1) continue;
        const next = places.get(placeKey(dx, dy));
        if (!next) missing.set(placeKey(dx, dy), { dx, dy });
        else {
          for (const other of next.trails) if (other.id === trail.id) queue.push({ tile: next.tile, trail: other });
        }
      }
    }
    // A long bridge can be several roads joined end to end.
    if (!followBridges || !trail.isBridge || tile === tiles[0]) continue;
    const corners = new Set(linesOf(trail.feature).flat().map(([lng, lat]) => `${lng},${lat}`));
    for (const other of places.get(placeKey(tile.dx, tile.dy))!.trails) {
      if (other.isBridge && !seen.has(other)
        && linesOf(other.feature).some(line => line.some(([lng, lat]) => corners.has(`${lng},${lat}`)))) {
        queue.push({ tile, trail: other });
      }
    }
  }
  return [...missing.values()];
}

/**
 * Load the direct neighbors that a tile's roads need, and return them after the
 * tile itself.
 * @param followBridges Also follow whole bridges over the border, to work out their heights.
 */
export async function loadRoadTiles<T extends PlacedTile>(
  home: T,
  followBridges: boolean,
  load: (offset: TileOffset) => Promise<T>
): Promise<T[]> {
  const tiles = [home];
  for (;;) {
    const next = findNextTiles(tiles, followBridges);
    if (next.length === 0) return tiles;
    tiles.push(...await Promise.all(next.map(load)));
  }
}

/**
 * Stands in for a neighbor that wasn't needed. It holds the roads near the
 * border that the home tile repeats, so junctions there still come out right.
 */
export function getBorderTile(home: PlacedTile, { dx, dy }: TileOffset, bounds: TileBounds): PlacedTile & { source: PlacedTile } {
  const isOutside = (point: number[]): boolean => {
    const offset = offsetOf(point, home.bounds);
    return offset.dx !== 0 || offset.dy !== 0;
  };
  return {
    dx,
    dy,
    bounds,
    source: home,
    features: home.features.filter(feature => feature.layer === 'segment'
      && (feature.type === 'LineString' || feature.type === 'MultiLineString')
      && linesOf(feature).some(line => line.some(isOutside))),
  };
}
