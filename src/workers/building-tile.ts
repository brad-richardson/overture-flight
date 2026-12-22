import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { isBridgeMasonry } from '../building-style.js';
import { lngLatToTile } from '../geo.js';
import { isSkylineBuilding } from '../skyline-filter.js';
import { parseVectorTileLayers } from './mvt-layer-parser.js';
import type { BuildingFeatureInput, BuildingTileSource } from './types.js';

/** Assign a parent-source feature to exactly one requested child tile. */
export function buildingFeatureBelongsToTile(
  feature: { type: string; coordinates: unknown },
  tileX: number,
  tileY: number,
  zoom: number
): boolean {
  const representative = feature.type === 'Polygon'
    ? (feature.coordinates as number[][][])[0]?.[0]
    : feature.type === 'MultiPolygon'
      ? (feature.coordinates as number[][][][])[0]?.[0]?.[0]
      : undefined;
  if (!representative) return false;
  const [ownerX, ownerY] = lngLatToTile(representative[0], representative[1], zoom);
  return ownerX === tileX && ownerY === tileY;
}

/** Read the buildings to draw in one tile from a downloaded source tile. */
export function readBuildingTile(
  source: BuildingTileSource,
  tileX: number,
  tileY: number,
  tileZ: number,
  skylineOnly: boolean,
  omitBridgeMasonry = false
): BuildingFeatureInput[] {
  const { layers } = new VectorTile(new PbfReader(source.data));
  const isVisible = (_layer: string, properties: Record<string, unknown>) => properties.is_underground !== true
    && !(omitBridgeMasonry && isBridgeMasonry(properties));

  const buildings: BuildingFeatureInput[] = [];
  for (const feature of parseVectorTileLayers(layers, source.x, source.y, source.z, null, isVisible)) {
    if (feature.type !== 'Polygon' && feature.type !== 'MultiPolygon') continue;
    if (source.z !== tileZ && !buildingFeatureBelongsToTile(feature, tileX, tileY, tileZ)) continue;
    const building = feature as BuildingFeatureInput;
    if (skylineOnly && !isSkylineBuilding(building)) continue;
    buildings.push(building);
  }
  return buildings;
}
