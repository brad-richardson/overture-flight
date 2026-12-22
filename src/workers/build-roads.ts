/** Everything between map tiles and a finished road mesh. Runs in a worker. */

import type { ParsedFeature, SceneOrigin, TileBounds } from './types.js';
import { shortestLongitudeDelta } from '../geo.js';
import { BridgeHintIndex } from './bridge-hints.js';
import { RoadNetwork, toRect, type NetworkTile } from './road-network.js';
import { solveRoadHeights } from './road-heights.js';
import { buildRoadMesh, type RoadMeshData } from './road-mesh.js';
import {
  hasSpecialRuns, linesOf, SegmentRuns, sliceLine, type Projection, type SourceTile,
} from './segment-runs.js';
import { TerrainSurface, type TerrainGrid } from './terrain-surface.js';

/** Meters east and south of the middle of a tile, on the scene's own scale. */
export function createProjection(origin: SceneOrigin, bounds: TileBounds): Projection {
  const centerLng = (bounds.west + bounds.east) / 2;
  const centerLat = (bounds.north + bounds.south) / 2;
  return {
    x: lng => shortestLongitudeDelta(centerLng, lng) * origin.metersPerDegLng,
    z: lat => (centerLat - lat) * origin.metersPerDegLat,
  };
}

export interface RoadTile extends NetworkTile {
  grid: TerrainGrid | null;
}

export interface BuildRoadsInput {
  origin: SceneOrigin;
  /** The tile itself first, then its neighbors. */
  tiles: readonly RoadTile[];
  baseFeatures: Iterable<ParsedFeature>;
  raiseAll: boolean;
}

export function buildRoads({ origin, tiles, baseFeatures, raiseAll }: BuildRoadsInput): RoadMeshData | null {
  const [home] = tiles;
  if (!home?.grid) return null;
  const projection = createProjection(origin, home.bounds);
  const rect = toRect(home.bounds, projection);
  // Always in the same order, so neighboring tiles build the same network.
  const ordered = [...tiles].sort((a, b) => b.bounds.north - a.bounds.north || a.dx - b.dx);
  if (!raiseAll && !ordered.some(tile => tile.features.some(feature =>
    feature.layer === 'segment' && hasSpecialRuns(feature.properties)))) return null;

  const hints = new BridgeHintIndex(projection, baseFeatures);
  const network = new RoadNetwork(
    projection, ordered, new SegmentRuns(projection, hints, ordered.filter(tile => !tile.source)), rect, raiseAll);
  if (network.links.length === 0) return null;
  const terrain = new TerrainSurface(
    home.grid, tiles.slice(1).flatMap(tile => (tile.grid ? [tile.grid] : [])));
  const heights = solveRoadHeights(network, terrain, hints, (rect.maxX - rect.minX) * 0.97);
  return buildRoadMesh(network, heights, terrain, hints, rect, { raiseAll });
}

/**
 * A copy of a tile's segments without their bridges and tunnels, for painting on
 * the ground. Neighbors help to place bridges on roads that cross the border.
 */
export function withoutBridges(
  features: readonly ParsedFeature[],
  baseFeatures: readonly ParsedFeature[],
  bounds: TileBounds,
  neighbors: readonly SourceTile[] = []
): ParsedFeature[] {
  if (!features.some(feature => hasSpecialRuns(feature.properties))) return [...features];
  const metersPerDegLat = 111_320;
  const middle = (bounds.north + bounds.south) / 2;
  const projection = createProjection({
    lng: 0, lat: 0, metersPerDegLat, metersPerDegLng: metersPerDegLat * Math.cos((middle * Math.PI) / 180),
  }, bounds);
  const tile = { bounds, features };
  const runs = new SegmentRuns(projection, new BridgeHintIndex(projection, baseFeatures), [tile, ...neighbors]);
  return features.flatMap(feature => {
    if (feature.layer !== 'segment' || !hasSpecialRuns(feature.properties)
      || (feature.type !== 'LineString' && feature.type !== 'MultiLineString')) return [feature];
    const lines = linesOf(feature).flatMap(line => runs.runsOf(feature, line, tile)
      .filter(run => run.state === 'ground')
      .map(run => sliceLine(line, run.from, run.to)));
    return lines.length > 0 ? [{ ...feature, type: 'MultiLineString' as const, coordinates: lines }] : [];
  });
}
