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

  it('stops a river line at a pier or weir', () => {
    const line = {
      layer: 'water', type: 'LineString', properties: { class: 'river' }, coordinates: [[-5, 32], [70, 32]].map(toLngLat),
    } as unknown as ParsedFeature;
    const at = build([line, river(box(-20, 20, 90, 44)), area('infrastructure', 'weir', box(28, 10, 36, 50))]);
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
