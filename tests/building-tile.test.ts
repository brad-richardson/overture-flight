import { describe, expect, it } from 'vitest';
import { PbfWriter } from 'pbf';
import { tileToBounds } from '../src/tile-manager.js';
import { readBuildingTile } from '../src/workers/building-tile.js';

interface TestBuilding {
  layer?: string;
  /** Left edge and size of a square footprint, in tile units (4096 per tile). */
  x?: number;
  y?: number;
  size?: number;
  line?: boolean;
  properties?: Record<string, string | number | boolean>;
}

const zigzag = (n: number): number => (n << 1) ^ (n >> 31);

/** A real vector tile with square buildings in it. */
function encodeTile(buildings: TestBuilding[]): ArrayBuffer {
  const tile = new PbfWriter();
  for (const name of new Set(buildings.map(b => b.layer ?? 'building'))) {
    tile.writeMessage(3, (_: unknown, layer: PbfWriter) => {
      const keys: string[] = [];
      const values: Array<string | number | boolean> = [];
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, name);
      for (const { x = 0, y = 0, size = 100, line, properties = {} } of buildings.filter(b => (b.layer ?? 'building') === name)) {
        const tags = Object.entries(properties).flatMap(([key, value]) => {
          keys.push(key);
          values.push(value);
          return [keys.length - 1, values.length - 1];
        });
        layer.writeMessage(2, (_2: unknown, feature: PbfWriter) => {
          feature.writePackedVarint(2, tags);
          feature.writeVarintField(3, line ? 2 : 3);
          const ring = [9, zigzag(x), zigzag(y), 26, zigzag(size), 0, 0, zigzag(size), zigzag(-size), 0];
          feature.writePackedVarint(4, line ? ring : [...ring, 15]);
        }, null);
      }
      for (const key of keys) layer.writeStringField(3, key);
      for (const value of values) {
        layer.writeMessage(4, (_2: unknown, out: PbfWriter) => {
          if (typeof value === 'string') out.writeStringField(1, value);
          else if (typeof value === 'number') out.writeDoubleField(3, value);
          else out.writeBooleanField(7, value);
        }, null);
      }
    }, null);
  }
  return new Uint8Array(tile.finish()).buffer as ArrayBuffer;
}

const TILE = { x: 4824, y: 6158, z: 14 };
const read = (buildings: TestBuilding[], skylineOnly = false) =>
  readBuildingTile({ ...TILE, data: encodeTile(buildings) }, TILE.x, TILE.y, TILE.z, skylineOnly);
const names = (features: Array<{ properties: Record<string, unknown> }>) => features.map(f => f.properties.id);

describe('reading buildings from a downloaded tile', () => {
  it('keeps shape, layer and properties', () => {
    const [building, part] = read([
      { x: 0, y: 0, size: 4096, properties: { id: 'a', height: 20.5, facade_color: '#aabbcc' } },
      { layer: 'building_part', properties: { id: 'b', building_id: 'a', min_height: 3 } },
    ]);
    const { west, east, north, south } = tileToBounds(TILE.x, TILE.y, TILE.z);
    expect(building.type).toBe('Polygon');
    expect(building.layer).toBe('building');
    expect(building.properties).toEqual({ id: 'a', height: 20.5, facade_color: '#aabbcc' });
    const ring = building.coordinates[0] as number[][];
    expect(Math.min(...ring.map(p => p[0]))).toBeCloseTo(west, 9);
    expect(Math.max(...ring.map(p => p[0]))).toBeCloseTo(east, 9);
    expect(Math.min(...ring.map(p => p[1]))).toBeCloseTo(south, 9);
    expect(Math.max(...ring.map(p => p[1]))).toBeCloseTo(north, 9);
    expect(part.layer).toBe('building_part');
    expect(part.properties.building_id).toBe('a');
  });

  it('leaves out what is underground or has no area', () => {
    expect(names(read([
      { properties: { id: 'station', is_underground: true } },
      { properties: { id: 'house', is_underground: false } },
      { line: true, properties: { id: 'wall' } },
    ]))).toEqual(['house']);
  });

  it('keeps only tall or large buildings for the skyline', () => {
    const buildings: TestBuilding[] = [
      { size: 10, properties: { id: 'shed', height: 3 } },
      { size: 10, properties: { id: 'tower', height: 90 } },
      { size: 200, properties: { id: 'warehouse', height: 6 } },
    ];
    expect(names(read(buildings, true))).toEqual(['tower', 'warehouse']);
    expect(read(buildings)).toHaveLength(3);
  });

  it('takes only its own quarter of a source tile from one zoom lower', () => {
    const data = encodeTile([
      { x: 100, y: 100, properties: { id: 'north-west' } },
      { x: 3000, y: 100, properties: { id: 'north-east' } },
      { x: 3000, y: 3000, properties: { id: 'south-east' } },
    ]);
    const source = { x: TILE.x, y: TILE.y, z: TILE.z, data };
    expect(names(readBuildingTile(source, TILE.x * 2 + 1, TILE.y * 2, TILE.z + 1, false))).toEqual(['north-east']);
  });

  it('leaves out bridge masonry only where bridges are 3D', () => {
    const data = encodeTile([
      { properties: { id: 'pier', class: 'bridge_structure' } },
      { properties: { id: 'house' } },
    ]);
    const read = (omit: boolean) => names(readBuildingTile({ ...TILE, data }, TILE.x, TILE.y, TILE.z, false, omit));
    expect(read(true)).toEqual(['house']);
    expect(read(false)).toEqual(['pier', 'house']);
  });

  it('leaves the download intact for other callers', () => {
    const data = encodeTile([{ properties: { id: 'a' } }]);
    const read = () => names(readBuildingTile({ ...TILE, data }, TILE.x, TILE.y, TILE.z, false));
    expect(read()).toEqual(read());
    expect(data.byteLength).toBeGreaterThan(0);
  });
});
