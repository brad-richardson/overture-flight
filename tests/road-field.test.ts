import { describe, expect, it, vi } from 'vitest';
import {
  buildRoadField,
  getMetersPerPixel,
  ROAD_FIELD_CHANNELS,
  ROAD_FIELD_OUTSIDE,
  ROAD_FIELD_SPAN,
} from '../src/workers/road-field.js';
import {
  collectRoadLines,
  getAirportLineStyle,
  getRoadColor,
  getRoadStyle,
  ROAD_RAMP,
  type RoadLine,
} from '../src/workers/road-style.js';
import type { TileBounds } from '../src/workers/types.js';

const SIZE = 64;
// At the equator, so a pixel is the same size both ways.
const BOUNDS: TileBounds = { west: 0, east: 0.002, south: -0.001, north: 0.001 };
const METERS = getMetersPerPixel(BOUNDS, SIZE);

const toLngLat = (x: number, y: number): number[] => [
  BOUNDS.west + ((x + 0.5) / SIZE) * 0.002,
  BOUNDS.north - ((y + 0.5) / SIZE) * 0.002,
];
const road = (points: number[][], widthPixels: number, extra: Partial<RoadLine> = {}): RoadLine => ({
  width: widthPixels * METERS,
  tone: 0.25,
  priority: 1,
  lines: [points.map(([x, y]) => toLngLat(x, y))],
  ...extra,
});
const distanceAt = (field: Uint8Array, x: number, y: number): number =>
  (field[(y * SIZE + x) * ROAD_FIELD_CHANNELS] / 255) * ROAD_FIELD_SPAN - ROAD_FIELD_OUTSIDE;
const pathAt = (field: Uint8Array, x: number, y: number): number =>
  (field[(y * SIZE + x) * ROAD_FIELD_CHANNELS + 2] / 255) * ROAD_FIELD_SPAN - ROAD_FIELD_OUTSIDE;
const toneAt = (field: Uint8Array, x: number, y: number): number =>
  field[(y * SIZE + x) * ROAD_FIELD_CHANNELS + 1] / 255;

describe('road field', () => {
  it('stores the distance to the road edge in pixels', () => {
    const field = buildRoadField([road([[0, 32], [63, 32]], 4)], BOUNDS, SIZE);
    expect(distanceAt(field, 30, 32)).toBeCloseTo(2, 1);
    expect(distanceAt(field, 30, 33)).toBeCloseTo(1, 1);
    expect(distanceAt(field, 30, 34)).toBeCloseTo(0, 1);
    expect(distanceAt(field, 30, 30)).toBeCloseTo(0, 1);
    expect(distanceAt(field, 30, 36)).toBeCloseTo(-2, 1);
    expect(field[(50 * SIZE + 30) * ROAD_FIELD_CHANNELS]).toBe(0);
  });

  it('does not depend on the tiles before it', async () => {
    const paths = (gap: number): RoadLine[] =>
      [40, 40 + gap].map(y => road([[3, y], [60, y + 9]], 1, { tone: 0.9 }));
    const across = [10, 12].map(x => road([[x, 0], [x, 63]], 1, { tone: 0.9 }));
    /** What a worker makes that has made nothing before */
    const buildFirst = async (gap: number, size: number): Promise<Uint8Array> => {
      vi.resetModules();
      return (await import('../src/workers/road-field.js')).buildRoadField(paths(gap), BOUNDS, size);
    };
    const [expected, large] = [await buildFirst(2.2, SIZE), await buildFirst(1.6, SIZE * 2)];
    expect(expected).not.toEqual(buildRoadField([paths(2.2)[0]], BOUNDS, SIZE));

    for (const [lines, size] of [[paths(3), SIZE / 2], [across, SIZE], [paths(3), SIZE], [paths(3), SIZE * 2]] as const) {
      buildRoadField(lines, BOUNDS, size);
      expect(buildRoadField(paths(2.2), BOUNDS, SIZE)).toEqual(expected);
      expect(buildRoadField(paths(1.6), BOUNDS, SIZE * 2)).toEqual(large);
    }
  });

  it('measures diagonal roads square to the road', () => {
    const field = buildRoadField([road([[0, 0], [63, 63]], 4)], BOUNDS, SIZE);
    for (let i = 5; i < 58; i++) {
      expect(distanceAt(field, i, i)).toBeCloseTo(2, 1);
      expect(distanceAt(field, i + 1, i)).toBeCloseTo(2 - Math.SQRT1_2, 1);
      expect(distanceAt(field, i, i + 4)).toBeCloseTo(2 - 4 * Math.SQRT1_2, 1);
    }
  });

  it('keeps very narrow paths unbroken between pixels', () => {
    const field = buildRoadField([road([[3, 2], [60, 17]], 0.1)], BOUNDS, SIZE);
    // Sample the way the GPU does, along the middle of the path.
    for (let t = 0.05; t < 0.95; t += 0.01) {
      const x = 3 + 57 * t;
      const y = 2 + 15 * t;
      const [x0, y0] = [Math.floor(x), Math.floor(y)];
      const [fx, fy] = [x - x0, y - y0];
      const value = (distanceAt(field, x0, y0) * (1 - fx) + distanceAt(field, x0 + 1, y0) * fx) * (1 - fy)
        + (distanceAt(field, x0, y0 + 1) * (1 - fx) + distanceAt(field, x0 + 1, y0 + 1) * fx) * fy;
      expect(value).toBeGreaterThan(0);
    }
  });

  it('keeps the more important road on top at a crossing, in any order', () => {
    const big = road([[0, 32], [63, 32]], 8, { priority: 9, tone: 0.3 });
    const small = road([[32, 0], [32, 63]], 4, { priority: 1, tone: 0.2 });
    for (const roads of [[big, small], [small, big]]) {
      const field = buildRoadField(roads, BOUNDS, SIZE);
      for (let y = 29; y <= 35; y++) expect(toneAt(field, 32, y)).toBeCloseTo(0.3, 1);
      expect(toneAt(field, 32, 10)).toBeCloseTo(0.2, 1);
    }
  });

  it('stops a pale path just short of asphalt, so the road edge stays clean', () => {
    const street = road([[0, 32], [63, 32]], 8, { priority: 9 });
    const path = road([[32, 0], [32, 63]], 3, { priority: 1, tone: 0.75 });
    const alone = buildRoadField([street], BOUNDS, SIZE);
    const field = buildRoadField([street, path], BOUNDS, SIZE);
    for (let y = 27; y <= 37; y++) {
      if (Math.abs(y - 32) > 4) continue;
      expect(distanceAt(field, 32, y)).toBeCloseTo(distanceAt(alone, 32, y), 1);
      expect(toneAt(field, 32, y)).toBeCloseTo(0.25, 1);
    }
    expect(toneAt(field, 32, 10)).toBeCloseTo(0.75, 1);
  });

  it('keeps paths apart from roads, in a channel of their own', () => {
    const path = road([[0, 32], [63, 32]], 4, { tone: 0.75 });
    const field = buildRoadField([path], BOUNDS, SIZE);
    expect(field[(32 * SIZE + 30) * ROAD_FIELD_CHANNELS]).toBe(0);
    expect(pathAt(field, 30, 32)).toBeCloseTo(2, 1);
    expect(pathAt(field, 30, 34)).toBeCloseTo(0, 1);
  });

  it('joins lines that cross or meet, whatever their color', () => {
    for (const [tone, other] of [[0.5, 0.33], [0.75, 1]]) {
      const field = buildRoadField([
        road([[0, 32], [63, 32]], 8, { priority: 9, tone }), road([[32, 0], [32, 32]], 4, { tone: other }),
      ], BOUNDS, SIZE);
      for (let y = 10; y <= 32; y++) {
        expect(Math.max(distanceAt(field, 32, y), pathAt(field, 32, y))).toBeGreaterThan(0.5);
      }
    }
  });

  it('keeps paths side by side apart all along, or joins them if they almost touch', () => {
    /** The lowest point between two paths, all along them. */
    const readGap = (gap: number): number[] => {
      const field = buildRoadField([
        road([[0, 20], [63, 27]], 4, { tone: 0.75, priority: 2 }),
        road([[0, 24 + gap], [63, 31 + gap]], 4, { tone: 0.75 }),
      ], BOUNDS, SIZE);
      return Array.from({ length: 58 }, (_, i) => {
        const from = Math.ceil(20 + (7 * (i + 3)) / 63);
        return Math.min(...Array.from({ length: 4 }, (__, k) => pathAt(field, i + 3, from + k)));
      });
    };
    expect(Math.max(...readGap(1.1))).toBeLessThan(0);
    expect(Math.max(...readGap(3))).toBeLessThan(-0.9);
    expect(Math.min(...readGap(0.3))).toBeGreaterThan(0.1);
  });

  it('leaves the edge of a path alone where the next one is far or continues it', () => {
    const bent = [[0, 20], [20, 22], [40, 26], [63, 32]];
    const whole = buildRoadField([road(bent, 4, { tone: 0.75 })], BOUNDS, SIZE);
    const pieces = buildRoadField([
      ...bent.slice(1).map((point, i) => road([bent[i], point], 4, { tone: 0.75 })),
      road([[0, 50], [63, 60]], 4, { tone: 0.75 }),
    ], BOUNDS, SIZE);
    for (let y = 0; y < 34; y++) {
      for (let x = 0; x < SIZE; x++) expect(pathAt(pieces, x, y)).toBe(pathAt(whole, x, y));
    }
  });

  it('accepts roads that leave the tile or have repeated points', () => {
    const field = buildRoadField([
      road([[-500, 20], [500, 20]], 4),
      road([[10, 50], [10, 50], [12, 50]], 4),
      road([[-40, -40], [-20, -20]], 4),
    ], BOUNDS, SIZE);
    expect(distanceAt(field, 0, 20)).toBeCloseTo(2, 1);
    expect(distanceAt(field, 63, 20)).toBeCloseTo(2, 1);
    expect(distanceAt(field, 10, 50)).toBeCloseTo(2, 1);
  });
});

describe('road styles', () => {
  const width = (properties: Record<string, unknown>): number =>
    getRoadStyle({ subtype: 'road', ...properties })!.width;

  it('makes bigger classes wider and puts them on top', () => {
    const classes = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'service', 'footway'];
    const styles = classes.map(name => getRoadStyle({ subtype: 'road', class: name })!);
    for (let i = 1; i < styles.length; i++) {
      expect(styles[i].width).toBeLessThan(styles[i - 1].width);
      expect(styles[i].priority).toBeLessThan(styles[i - 1].priority);
    }
  });

  it('uses a mapped width for the whole road, but not one for part of it', () => {
    expect(width({ class: 'residential', width_rules: '[{"value":9.86}]' })).toBeCloseTo(9.86);
    expect(width({ class: 'residential', width_rules: '[{"value":20,"between":[0,0.5]}]' }))
      .toBe(width({ class: 'residential' }));
    expect(width({ class: 'residential', width_rules: '[{"value":900}]' }))
      .toBe(width({ class: 'residential' }));
  });

  it('narrows ramps and recognizes unpaved surfaces', () => {
    expect(width({ class: 'motorway', subclass: 'link' })).toBeLessThan(width({ class: 'motorway' }));
    const dirt = getRoadStyle({ subtype: 'road', class: 'service', road_surface: '[{"value":"gravel"}]' })!;
    expect(dirt.tone).toBe(1);
    expect(getRoadStyle({ subtype: 'road', class: 'service', road_surface: '[{"value":"paved"}]' })!.tone)
      .toBeLessThan(0.5);
  });

  it('hides tunnels and anything that is not a road or railway', () => {
    const hidden = [
      { subtype: 'road', class: 'motorway', road_flags: '[{"values":["is_tunnel"]}]' },
      { subtype: 'rail', class: 'subway', rail_flags: '[{"values":["is_tunnel"]}]' },
      { subtype: 'road', class: 'primary', level_rules: '[{"value":-1}]' },
      { subtype: 'water' },
    ];
    for (const properties of hidden) expect(getRoadStyle(properties)).toBeNull();
    expect(getRoadStyle({ subtype: 'road', class: 'primary', level_rules: '[{"value":1}]' })).not.toBeNull();
    expect(getRoadStyle({ subtype: 'road', class: 'primary', level_rules: 'not json' })).not.toBeNull();
  });

  it('collects runways along with roads, but not other infrastructure', () => {
    const coordinates = [[0, 0], [1, 1]];
    const lines = collectRoadLines(
      [
        { type: 'LineString', layer: 'infrastructure', properties: { subtype: 'airport', class: 'runway' }, coordinates },
        { type: 'LineString', layer: 'infrastructure', properties: { subtype: 'pier', class: 'pier' }, coordinates },
      ],
      [
        { type: 'MultiLineString', layer: 'segment', properties: { subtype: 'road', class: 'primary' }, coordinates: [coordinates, coordinates] },
        { type: 'Point', layer: 'connector', properties: {}, coordinates: [0, 0] },
      ]
    );
    expect(lines.map(l => l.lines.length)).toEqual([2, 1]);
  });

  it('draws runways wider and lighter than taxiways', () => {
    const runway = getAirportLineStyle('runway')!;
    const taxiway = getAirportLineStyle('taxiway')!;
    expect(runway.width).toBeGreaterThan(taxiway.width);
    expect(getRoadColor(runway.tone) & 255).toBeGreaterThan(getRoadColor(taxiway.tone) & 255);
    expect(getAirportLineStyle('apron')).toBeNull();
  });

  it('reads the color ramp at and between its stops', () => {
    for (const stop of ROAD_RAMP) expect(getRoadColor(stop.at)).toBe(stop.color);
    const between = getRoadColor((ROAD_RAMP[1].at + ROAD_RAMP[2].at) / 2) & 255;
    expect(between).toBeGreaterThan(ROAD_RAMP[1].color & 255);
    expect(between).toBeLessThan(ROAD_RAMP[2].color & 255);
  });
});
