import type { ParsedFeature } from './types.js';
import { ParsedSourceTileCache, type ParsedSourceTileIdentity } from './parsed-source-tile.js';

/** Where trees may grow, and where they must not. */
export interface TreeBaseFeatures {
  landCover: ParsedFeature[];
  water: ParsedFeature[];
}

const LAYERS = ['land_cover', 'water'] as const;

/**
 * Loads the base map tile that trees are placed on.
 *
 * The base map stops one zoom level above game tiles, so neighbors share a tile.
 * Keeping the last few avoids downloading and parsing the same megabytes again.
 */
export class TreeBaseTileLoader {
  private readonly tiles: ParsedSourceTileCache;

  constructor(maxEntries = 8) {
    this.tiles = new ParsedSourceTileCache(maxEntries);
  }

  async load(
    tile: Pick<ParsedSourceTileIdentity, 'sourceIdentity' | 'z' | 'x' | 'y'>,
    fetchData: () => Promise<ArrayBuffer | null>,
    parse: (data: ArrayBuffer, layers: readonly string[]) => ParsedFeature[]
  ): Promise<TreeBaseFeatures> {
    const features = await this.tiles.load(
      { sourceKind: 'base', ...tile, selectedLayers: LAYERS },
      fetchData,
      data => parse(data, LAYERS),
      error => console.warn(`[TreeProcessingWorker] Failed to load base tile ${tile.z}/${tile.x}/${tile.y}:`, error)
    );
    return {
      landCover: features.filter(feature => feature.layer === 'land_cover'),
      water: features.filter(feature => feature.layer === 'water'),
    };
  }
}
