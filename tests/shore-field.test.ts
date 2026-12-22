import { describe, expect, it } from 'vitest';
import {
  buildRoadField,
  getMetersPerPixel,
  LAKE_TONE,
  ROAD_FIELD_CHANNELS,
  ROAD_FIELD_OUTSIDE,
  ROAD_FIELD_SPAN,
  SHORE_CHANNEL,
} from '../src/workers/road-field.js';
import { addShores } from '../src/workers/shore-field.js';
import type { ParsedFeature, TileBounds } from '../src/workers/types.js';

const SIZE = 64;
// At the equator, so a pixel is the same size both ways.
const BOUNDS: TileBounds = { west: 0, east: 0.002, south: -0.001, north: 0.001 };
const METERS = getMetersPerPixel(BOUNDS, SIZE);

const toLngLat = ([x, y]: number[]): number[] => [
  BOUNDS.west + ((x + 0.5) / SIZE) * 0.002,
  BOUNDS.north - ((y + 0.5) / SIZE) * 0.002,
];
const box = (x0: number, y0: number, x1: number, y1: number): number[][] =>
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(toLngLat);
const area = (layer: string, className: string, ...rings: number[][][]): ParsedFeature =>
  ({ layer, type: 'Polygon', coordinates: rings, properties: { class: className } }) as unknown as ParsedFeature;
const river = (...rings: number[][][]): ParsedFeature => area('water', 'river', ...rings);

function build(features: ParsedFeature[], thinnest = 0): (x: number, y: number) => number {
  const field = buildRoadField([], BOUNDS, SIZE);
  addShores(field, features, BOUNDS, SIZE, thinnest);
  return (x, y) =>
    (field[(y * SIZE + x) * ROAD_FIELD_CHANNELS + SHORE_CHANNEL] / 255) * ROAD_FIELD_SPAN - ROAD_FIELD_OUTSIDE;
}

const DEEP = ROAD_FIELD_SPAN - ROAD_FIELD_OUTSIDE;

describe('shore field', () => {
  it('stores the distance to the shore in pixels, on both sides', () => {
    const at = build([river(box(-20, 30, 90, 90))]);
    for (const x of [0, 31, 63]) {
      expect(at(x, 32)).toBeCloseTo(2, 1);
      expect(at(x, 31)).toBeCloseTo(1, 1);
      expect(at(x, 29)).toBeCloseTo(-1, 1);
      expect(at(x, 28)).toBeCloseTo(-2, 1);
      expect(at(x, 10)).toBeCloseTo(-ROAD_FIELD_OUTSIDE, 1);
      expect(at(x, 50)).toBeCloseTo(DEEP, 1);
    }
  });

  it('has no shore where pieces of water meet or overlap, whichever way they run', () => {
    const left = box(-20, -20, 30.3, 90);
    const right = box(30.3, -20, 90, 90);
    for (const pieces of [
      [river(left), river(right)],
      [river(left), river([...right].reverse())],
      [river(left), area('water', 'lake', right)],
      [river(left), river(box(20, -20, 90, 90))],
    ]) {
      const at = build(pieces);
      for (let x = 0; x < SIZE; x++) expect(at(x, 40)).toBeCloseTo(DEEP, 1);
    }
  });

  it('keeps islands dry, also with other water around', () => {
    const at = build([river(box(-20, -20, 90, 90), box(20, 20, 40, 40)), river(box(-20, -20, 10, 90))]);
    expect(at(30, 30)).toBeCloseTo(-ROAD_FIELD_OUTSIDE, 1);
    expect(at(21, 30)).toBeCloseTo(-1, 1);
    expect(at(18, 30)).toBeCloseTo(2, 1);
  });

  it('leaves piers dry, and pools and pipes to the painter', () => {
    const at = build([
      river(box(-20, 20, 90, 90)),
      area('infrastructure', 'pier', box(28, 10, 36, 50)),
      area('water', 'swimming_pool', box(5, 5, 15, 15)),
    ]);
    expect(at(32, 40)).toBeCloseTo(-ROAD_FIELD_OUTSIDE, 1);
    expect(at(29, 40)).toBeCloseTo(-1, 1);
    expect(at(26, 40)).toBeCloseTo(2, 1);
    expect(at(10, 10)).toBeCloseTo(-ROAD_FIELD_OUTSIDE, 1);
  });

  it('adds streams, except ones that are too thin', () => {
    const wide = {
      layer: 'water', type: 'LineString', properties: { class: 'river' }, coordinates: [[-5, 32], [70, 32]].map(toLngLat),
    } as unknown as ParsedFeature;
    const at = build([wide]);
    expect(at(30, 32)).toBeGreaterThan(1.5);
    expect(at(30, 34)).toBeCloseTo(6 / METERS - 2, 1);
    expect(build([wide], 13)(30, 32)).toBeCloseTo(-ROAD_FIELD_OUTSIDE, 1);
  });

  it('leaves out streams in pipes', () => {
    const pipe = {
      layer: 'water', type: 'LineString', properties: { class: 'river', level: -1 },
      coordinates: [[-5, 32], [70, 32]].map(toLngLat),
    } as unknown as ParsedFeature;
    expect(build([pipe])(30, 32)).toBeCloseTo(-ROAD_FIELD_OUTSIDE, 1);
  });

  it('finds the part of a long edge that is a shore', () => {
    // The basin takes up only the first part of the river's bank.
    const at = build([river(box(-20, 30, 90, 90)), river(box(-20, -20, 30, 30))]);
    expect(at(15, 30)).toBeCloseTo(DEEP, 1);
    expect(at(45, 32)).toBeCloseTo(2, 1);
    expect(at(45, 28)).toBeCloseTo(-2, 1);
  });

  // Somewhere along a slanted line, every way that it can fall between the pixels comes up.
  const strip = (width: number, slope: number, from = -10, to = 74): number[][] =>
    [[from, 0], [to, 0], [to, width], [from, width], [from, 0]]
      .map(([x, y]) => toLngLat([x, y - width / 2 + 25.3 + slope * (x - 20)]));
  const between = (at: (x: number, y: number) => number, x: number, y: number): number => {
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [a, b] = [x - i, y - j];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
  /** Lowest and highest value between pixels along the middle of a strip */
  const along = (at: (x: number, y: number) => number, slope: number): [number, number] => {
    const values: number[] = [];
    for (let x = 6; x < 58; x += 0.25) {
      values.push(between(at, x, 25.3 + slope * (x - 20)));
    }
    return [Math.min(...values), Math.max(...values)];
  };

  it('draws narrow ditches without gaps, and not much wider than they need to be', () => {
    for (const width of [0.02, 0.2, 0.5, 0.9, 1.3]) {
      for (const slope of [0, 0.13, 0.5, -0.31]) {
        const at = build([river(strip(width, slope))]);
        const [low, high] = along(at, slope);
        expect(low).toBeGreaterThan(0);
        expect(high).toBeLessThan(1);
        for (let x = 6; x < 58; x++) {
          const y = 25.3 + slope * (x - 20);
          expect(at(x, Math.ceil(y + 1.5))).toBeLessThan(0);
          expect(at(x, Math.floor(y - 1.5))).toBeLessThan(0);
        }
      }
    }
  });

  it('draws narrow piers and breakwaters without gaps', () => {
    const sea = river(box(-20, -20, 90, 90));
    for (const width of [0.2, 0.5, 0.9, 1.3]) {
      for (const slope of [0, 0.13, 0.5, -0.31]) {
        const at = build([sea, area('infrastructure', 'breakwater', strip(width, slope))]);
        expect(along(at, slope)[1]).toBeLessThan(0);
        for (let x = 6; x < 58; x++) expect(at(x, Math.ceil(25.3 + slope * (x - 20) + 1.5))).toBeGreaterThan(0);
      }
    }
  });

  it('closes a gap between two pieces of water, and one between a pier and the bank', () => {
    const gap = (slope: number, half: number): ParsedFeature[] => [
      river([[-20, -40], [90, -40], [90, 25.3 - half + slope * 70], [-20, 25.3 - half - slope * 40]].map(toLngLat)),
      river([[-20, 100], [90, 100], [90, 25.3 + half + slope * 70], [-20, 25.3 + half - slope * 40]].map(toLngLat)),
    ];
    for (const slope of [0, 0.13, 0.5]) {
      const at = build(gap(slope, 0.15));
      for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) expect(at(x, y)).toBeCloseTo(DEEP, 1);
      expect(along(build(gap(slope, 0.3)), slope)[1]).toBeLessThan(0);
    }
    const beside = build([river(box(-20, 20, 90, 90)), area('infrastructure', 'pier', box(-20, 20.3, 90, 26))]);
    for (let x = 0; x < SIZE; x++) expect(beside(x, 20)).toBeLessThan(0);
  });

  it('keeps a strip of land between two ditches, however narrow they are', () => {
    // Both the ditches and the strip are widened, and the strip wins.
    for (const slope of [0, 0.13, 0.5]) {
      const ditch = (shift: number): ParsedFeature =>
        river(strip(0.5, slope).map(([lng, lat]) => [lng, lat - (shift / SIZE) * 0.002]));
      expect(along(build([ditch(-0.55), ditch(0.55)]), slope)[1]).toBeLessThan(0);
    }
  });

  it('leaves out piers that are hardly there, also at the tip of a needle', () => {
    const sea = river(box(-20, -20, 90, 90));
    for (const slope of [0, 0.13]) {
      const at = build([sea, area('infrastructure', 'breakwater', strip(0.05, slope))]);
      for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) expect(at(x, y)).toBeCloseTo(DEEP, 1);
    }
    // A pixel is just inside the tip, where it is wider than in the middle of its last piece.
    const needle = [[34.5, 31.98], [33, 29.98], [29.75, 32.23], [32.75, 29.73], [31, 27.48], [34.5, 31.98]];
    const at = build([sea, area('infrastructure', 'pier', needle.map(toLngLat))]);
    expect(at(30, 32)).toBeGreaterThan(0);
  });

  /** A strip along a line, with sharp corners */
  const bent = (line: number[][], width: number): number[][] => {
    const ways = line.slice(1).map(([x, y], i) => {
      const [dx, dy] = [x - line[i][0], y - line[i][1]];
      return [dx / Math.hypot(dx, dy), dy / Math.hypot(dx, dy)];
    });
    const side = (shift: number): number[][] => line.map(([x, y], i) => {
      const [before, after] = [ways[Math.max(0, i - 1)], ways[Math.min(ways.length - 1, i)]];
      const [nx, ny] = [-before[1] - after[1], before[0] + after[0]];
      const scale = shift / (before[0] * ny - before[1] * nx);
      return [x + nx * scale, y + ny * scale];
    });
    const ring = [...side(width / 2), ...side(-width / 2).reverse()];
    return [...ring, ring[0]].map(toLngLat);
  };
  const angles = Array.from({ length: 24 }, (_, i) => (i + 0.3) * (Math.PI / 12));

  it('keeps narrow water and land apart from what is past their ends', () => {
    const sea = river(box(-20, -20, 90, 90));
    for (const isWater of [true, false]) {
      for (const angle of angles) {
        const point = (distance: number): [number, number] =>
          [32.3 + distance * Math.cos(angle), 31.8 + distance * Math.sin(angle)];
        const strips = [[-14, -0.7], [0.7, 14]].map(([from, to]) => bent([point(from), point(to)], 0.9));
        const at = build(isWater
          ? strips.map(ring => river(ring))
          : [sea, ...strips.map(ring => area('infrastructure', 'pier', ring))]);
        const sign = isWater ? 1 : -1;
        const gap = Array.from({ length: 15 }, (_, i) => sign * between(at, ...point(i / 10 - 0.7)));
        expect(Math.min(...gap)).toBeLessThan(0);
        // It still comes close to its end.
        for (const distance of [-1.3, 1.3]) expect(sign * between(at, ...point(distance))).toBeGreaterThan(0);
      }
    }
  });

  it('draws bends in narrow water and land without gaps', () => {
    const sea = river(box(-20, -20, 90, 90));
    const everyWay = Array.from({ length: 24 }, (_, i) => i * 15);
    // At the listed angles, a sharp bend falls apart if the ends that meet there are flat.
    for (const [isWater, width, turn, ways] of [
      [true, 0.6, 35, everyWay], [true, 0.6, -70, everyWay], [true, 0.2, 90, everyWay],
      [true, 0.4, 120, [50, 60, 70, 80, 110, 250, 290, 310]],
      [false, 0.6, 35, everyWay], [false, 0.6, -70, everyWay], [false, 0.5, 90, everyWay],
      [false, 0.5, 120, [60, 80, 110, 130, 240, 290, 310, 320]],
    ] as const) {
      for (const way of ways) {
        const [x, y] = [32.3, 31.8];
        const [from, to] = [way, way + turn].map(degrees => (degrees * Math.PI) / 180);
        const line = [
          [x - 14 * Math.cos(from), y - 14 * Math.sin(from)], [x, y], [x + 14 * Math.cos(to), y + 14 * Math.sin(to)],
        ];
        const ring = bent(line, width);
        const at = build(isWater ? [river(ring)] : [sea, area('infrastructure', 'pier', ring)]);
        const values: number[] = [];
        for (const end of [line[0], line[2]]) {
          for (let t = 0; t < 0.4; t += 0.01) values.push(between(at, x + (end[0] - x) * t, y + (end[1] - y) * t));
        }
        const lowest = Math.min(...values.map(value => (isWater ? value : -value)));
        expect(lowest, `${isWater ? 'water' : 'land'}, ${width} wide, ${turn} degrees at ${way}`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps a canal open where its banks jump a little', () => {
    // From Amsterdam: 52.3443, 4.9243
    const canal = [
      [-9.25, 6.98], [-0.5, -0.77], [-1, -1.02], [18.75, -20.27], [19, -17.02], [0.75, 0.73],
      [0.5, 0.23], [-3, 3.48], [-2.5, 3.98], [-4.5, 5.98], [-9.25, 6.98],
    ].map(([x, y]) => toLngLat([x + 32, y + 32]));
    const at = build([river(canal)]);
    for (const [ax, ay, bx, by] of [[-3.5, 3, 0, -0.3], [0, -0.3, 6, -6.2]]) {
      for (let t = 0; t <= 1; t += 0.02) {
        expect(between(at, 32 + ax + (bx - ax) * t, 32 + ay + (by - ay) * t)).toBeGreaterThan(0);
      }
    }
  });

  it('gives a narrow lake the color of a lake all along', () => {
    const field = buildRoadField([], BOUNDS, SIZE);
    addShores(field, [area('water', 'pond', strip(0.3, 0.13))], BOUNDS, SIZE, 0);
    for (let i = 0; i < field.length; i += ROAD_FIELD_CHANNELS) {
      if (field[i + SHORE_CHANNEL] >= (ROAD_FIELD_OUTSIDE / ROAD_FIELD_SPAN) * 255) expect(field[i + 1] / 255).toBeCloseTo(LAKE_TONE, 1);
    }
  });

  it('does not take seconds for an outline with very many points', () => {
    const count = 30_000;
    const ring = Array.from({ length: count + 1 }, (_, i) => {
      const angle = ((i % count) / count) * 2 * Math.PI;
      const radius = 20 + 8 * Math.sin((angle * count) / 6);
      return toLngLat([32 + radius * Math.cos(angle), 32 + radius * Math.sin(angle)]);
    });
    const start = performance.now();
    const at = build([river(ring)]);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(at(32, 32)).toBeCloseTo(DEEP, 1);
  });

  it('stops a river line at a pier', () => {
    const line = {
      layer: 'water', type: 'LineString', properties: { class: 'river' }, coordinates: [[-5, 32], [70, 32]].map(toLngLat),
    } as unknown as ParsedFeature;
    const at = build([line, river(box(-20, 20, 90, 44)), area('infrastructure', 'pier', box(28, 10, 36, 50))]);
    expect(at(32, 32)).toBeCloseTo(-ROAD_FIELD_OUTSIDE, 1);
    expect(at(10, 32)).toBeCloseTo(DEEP, 1);
  });

  it('tells lakes from other water, but not where there is a road', () => {
    const road = { width: 4 * METERS, tone: 0.5, priority: 1, lines: [[[-5, 32], [70, 32]].map(toLngLat)] };
    const field = buildRoadField([road], BOUNDS, SIZE);
    addShores(field, [area('water', 'lake', box(-20, -20, 32, 90)), river(box(32, -20, 90, 90))], BOUNDS, SIZE, 0);
    const toneAt = (x: number, y: number): number => field[(y * SIZE + x) * ROAD_FIELD_CHANNELS + 1] / 255;
    expect(toneAt(10, 10)).toBeCloseTo(LAKE_TONE, 1);
    expect(toneAt(50, 10)).toBe(0);
    expect(toneAt(10, 32)).toBeCloseTo(0.5, 1);
  });

  it('gives neighboring tiles the same shore at their border', () => {
    const east: TileBounds = { ...BOUNDS, west: 0.002, east: 0.004 };
    const water = river(([[-20, 10], [140, 50], [140, 90], [-20, 90], [-20, 10]]).map(toLngLat));
    const rows = [BOUNDS, east].map(bounds => {
      const field = buildRoadField([], bounds, SIZE);
      addShores(field, [water], bounds, SIZE, 0);
      const x = bounds === east ? 0 : SIZE - 1;
      return Array.from({ length: SIZE }, (_, y) => field[(y * SIZE + x) * ROAD_FIELD_CHANNELS + SHORE_CHANNEL]);
    });
    // One pixel further along, the shore is a quarter of a pixel further down.
    rows[0].forEach((value, y) => expect(Math.abs(value - rows[1][y])).toBeLessThan(0.3 * 255 / ROAD_FIELD_SPAN));
  });
});
