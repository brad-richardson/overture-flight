import { describe, expect, it } from 'vitest';
import { renderTileTextureToCanvas } from '../src/workers/offscreen-renderer.js';
import { collectRoadLines } from '../src/workers/road-style.js';
import { BASE_LAND_COLOR, getSurface, getWaterColor } from '../src/workers/ground-surfaces.js';
import type { ParsedFeature, TileBounds } from '../src/workers/types.js';

interface DrawOp {
  type: 'fill' | 'stroke' | 'rect';
  style: string;
  lineWidth: number;
  alpha: number;
  /** Number of separate outlines in the path */
  outlines: number;
  /** Which way round each outline goes */
  turns: number[];
  rule?: string;
}

function recordingCanvas(size = 1024) {
  const ops: DrawOp[] = [];
  let outlines = 0;
  let turns: number[] = [];
  let ring: [number, number][] = [];
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '', globalAlpha: 1,
    beginPath() { outlines = 0; turns = []; },
    moveTo(x: number, y: number) { outlines++; ring = [[x, y]]; },
    lineTo(x: number, y: number) { ring.push([x, y]); },
    closePath() {
      turns.push(Math.sign(ring.reduce((sum, [x, y], i) => {
        const [px, py] = ring.at(i - 1)!;
        return sum + px * y - x * py;
      }, 0)));
    },
    record(type: DrawOp['type'], style: string, rule?: string) {
      ops.push({ type, style, lineWidth: this.lineWidth, alpha: this.globalAlpha, outlines, turns, rule });
    },
    fillRect() { this.record('rect', this.fillStyle); },
    fill(rule?: string) { this.record('fill', this.fillStyle, rule); },
    stroke() { this.record('stroke', this.strokeStyle); },
  };
  const canvas = { width: size, height: size, getContext: () => ctx } as unknown as OffscreenCanvas;
  return { canvas, ops };
}

const BOUNDS: TileBounds = { west: -71.02, south: 42.36, east: -71.0, north: 42.38 };
const css = (color: number): string => '#' + color.toString(16).padStart(6, '0');

function square(west: number, south: number, size = 0.002): number[][][] {
  return [[
    [west, south], [west + size, south], [west + size, south + size], [west, south + size], [west, south],
  ]];
}

function poly(layer: string, properties: Record<string, unknown>, coordinates = square(-71.013, 42.366)): ParsedFeature {
  return { type: 'Polygon', layer, properties, coordinates };
}

function line(layer: string, properties: Record<string, unknown>): ParsedFeature {
  return { type: 'LineString', layer, properties, coordinates: [[-71.015, 42.365], [-71.005, 42.372]] };
}

function fillsOf(features: ParsedFeature[]): string[] {
  const { canvas, ops } = recordingCanvas();
  renderTileTextureToCanvas(canvas, features, BOUNDS);
  return ops.filter(op => op.type === 'fill').map(op => op.style);
}

describe('ground painter', () => {
  it('paints mapped features over satellite land cover, whatever the input order', () => {
    const park = poly('land_use', { subtype: 'park', class: 'park' });
    const pitch = poly('land_use', { subtype: 'recreation', class: 'pitch' });
    const cover = poly('land_cover', { subtype: 'urban' });
    const expected = [cover, park, pitch].map(f => css(getSurface(f.layer, f.properties)!.color));
    expect(fillsOf([pitch, park, cover])).toEqual(expected);
    expect(fillsOf([cover, pitch, park])).toEqual(expected);
  });

  it('draws land cover in its recommended order, lowest sort key on top', () => {
    const cover = (subtype: string, key: number): ParsedFeature =>
      poly('land_cover', { subtype, cartography: `{"min_zoom":8,"max_zoom":15,"sort_key":${key}}` });
    expect(fillsOf([cover('forest', 1), cover('grass', 5), cover('shrub', 4)])).toEqual(
      ['grass', 'shrub', 'forest'].map(subtype => css(getSurface('land_cover', { subtype })!.color))
    );
  });

  it('fills every part of a multipolygon', () => {
    const { canvas, ops } = recordingCanvas();
    renderTileTextureToCanvas(canvas, [{
      type: 'MultiPolygon',
      layer: 'land_use',
      properties: { class: 'park' },
      coordinates: [square(-71.013, 42.366), square(-71.008, 42.37)],
    }], BOUNDS);
    const fills = ops.filter(op => op.type === 'fill');
    expect(fills).toHaveLength(1);
    expect(fills[0].outlines).toBe(2);
  });

  it('skips polygons outside the tile', () => {
    expect(fillsOf([poly('land_use', { class: 'park' }, square(-70.9, 42.366))])).toEqual([]);
  });

  it('leaves the ground alone for areas that do not describe it', () => {
    const { canvas, ops } = recordingCanvas();
    renderTileTextureToCanvas(canvas, [
      poly('land_use', { subtype: 'protected', class: 'nature_reserve' }),
      poly('land', { subtype: 'land', class: 'island' }),
    ], BOUNDS);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: 'rect', style: css(BASE_LAND_COLOR) });
  });

  it('draws all shores before any water, so pieces of one sea show no cuts', () => {
    const { canvas, ops } = recordingCanvas();
    const sea = (west: number): ParsedFeature =>
      poly('water', { subtype: 'ocean', class: 'ocean' }, square(west, 42.366));
    renderTileTextureToCanvas(canvas, [sea(-71.013), sea(-71.011)], BOUNDS);
    expect(ops.slice(1).map(op => op.type)).toEqual(['stroke', 'stroke', 'fill']);
    expect(ops.at(-1)!.style).toBe(css(getWaterColor({ class: 'ocean' })));
    expect(ops.at(-1)).toMatchObject({ outlines: 2, rule: 'nonzero' });
  });

  it('puts one kind of water below the next, so no shore shows where they meet', () => {
    const { canvas, ops } = recordingCanvas();
    renderTileTextureToCanvas(canvas, [
      poly('water', { subtype: 'lake', class: 'lake' }, square(-71.013, 42.366)),
      poly('water', { subtype: 'river', class: 'river' }, square(-71.011, 42.366)),
      poly('water', { subtype: 'human_made', class: 'swimming_pool' }, square(-71.005, 42.366, 0.0002)),
    ], BOUNDS);
    expect(ops.filter(op => op.type === 'fill').map(op => [op.style, op.outlines])).toEqual([
      [css(getWaterColor({ class: 'river' })), 2],
      [css(getWaterColor({ class: 'lake' })), 1],
      [css(getWaterColor({ class: 'swimming_pool' })), 1],
    ]);
  });

  it('counts treatment basins as open water, so none of their neighbors shows a seam', () => {
    const { canvas, ops } = recordingCanvas();
    renderTileTextureToCanvas(canvas, [
      poly('water', { subtype: 'wastewater', class: 'wastewater' }, square(-71.013, 42.366)),
      poly('water', { subtype: 'lake', class: 'lake' }, square(-71.011, 42.366)),
    ], BOUNDS);
    expect(ops.filter(op => op.type === 'fill').map(op => [op.style, op.outlines])).toEqual([
      [css(getWaterColor({ class: 'lake' })), 2],
      [css(getWaterColor({ class: 'wastewater' })), 1],
    ]);
  });

  it('keeps islands dry, whichever way round their outline comes', () => {
    const [island] = square(-71.0125, 42.3665, 0.0005);
    for (const hole of [island, [...island].reverse()]) {
      const { canvas, ops } = recordingCanvas();
      renderTileTextureToCanvas(canvas, [
        poly('water', { class: 'lake' }, [...square(-71.013, 42.366), hole]),
        poly('water', { class: 'lake' }, square(-71.011, 42.366)),
      ], BOUNDS);
      const [outer, inner, next] = ops.at(-1)!.turns;
      expect(inner).toBe(-outer);
      expect(next).toBe(outer);
    }
  });

  it('paints piers over water', () => {
    const pier = poly('infrastructure', { subtype: 'pier', class: 'pier' });
    const fills = fillsOf([pier, poly('water', { subtype: 'ocean', class: 'ocean' })]);
    expect(fills.at(-1)).toBe(css(getSurface('infrastructure', pier.properties)!.color));
  });

  it('leaves out streams that run underground', () => {
    const { canvas, ops } = recordingCanvas();
    renderTileTextureToCanvas(canvas, [
      line('water', { subtype: 'stream', class: 'stream', level: -1 }),
    ], BOUNDS);
    expect(ops.some(op => op.type === 'stroke')).toBe(false);
  });

  it('paints roads only when asked, small ones first', () => {
    const roads = collectRoadLines([], [
      line('segment', { subtype: 'road', class: 'motorway' }),
      line('segment', { subtype: 'road', class: 'residential' }),
    ]);
    const without = recordingCanvas();
    renderTileTextureToCanvas(without.canvas, [], BOUNDS);
    expect(without.ops.some(op => op.type === 'stroke')).toBe(false);

    const painted = recordingCanvas();
    renderTileTextureToCanvas(painted.canvas, [], BOUNDS, roads);
    const widths = painted.ops.filter(op => op.type === 'stroke').map(op => op.lineWidth);
    expect(widths).toHaveLength(2);
    expect(widths[1]).toBeGreaterThan(widths[0]);
  });

  it('fades roads thinner than a pixel instead of thickening them', () => {
    const roads = collectRoadLines([], [
      line('segment', { subtype: 'road', class: 'residential' }),
      line('segment', { subtype: 'road', class: 'path' }),
    ]);
    const { canvas, ops } = recordingCanvas(192);
    renderTileTextureToCanvas(canvas, [], BOUNDS, roads);
    const strokes = ops.filter(op => op.type === 'stroke');
    expect(strokes).toHaveLength(1); // The path would be too faint to see
    expect(strokes[0].lineWidth).toBe(1);
    expect(strokes[0].alpha).toBeLessThan(1);
  });
});
