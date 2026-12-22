import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getWaterColor } from '../src/workers/ground-surfaces.js';
import {
  getMetersPerPixel,
  ROAD_FIELD_CHANNELS,
  ROAD_FIELD_OUTSIDE,
  ROAD_FIELD_SPAN,
  SHORE_CHANNEL,
} from '../src/workers/road-field.js';
import type { ParsedFeature, RenderedGround, WorkerResponse } from '../src/workers/types.js';

const tile = vi.hoisted(() => ({ base: [] as unknown[] }));
vi.mock('../src/download-meter.js', () => ({ joinDownloadMeter: () => {} }));
vi.mock('../src/workers/shared-source.js', () => ({
  joinSharedDownloads: () => {},
  openTiles: (url: string) => ({
    getHeader: async () => ({ maxZoom: 14 }),
    getZxy: async () => ({ data: url }),
  }),
}));
vi.mock('pbf', () => ({ PbfReader: class { constructor(readonly url: string) {} } }));
vi.mock('@mapbox/vector-tile', () => ({ VectorTile: class { constructor(readonly layers: unknown) {} } }));
vi.mock('../src/workers/mvt-layer-parser.js', () => ({
  parseVectorTileLayers: ({ url }: { url: string }) => (url.startsWith('base') ? tile.base : []),
}));

const [X, Y, Z] = [8192, 8191, 14]; // North of the equator, east of Greenwich
const SIZE = 64;
const DEGREES = 360 / 2 ** Z;
const METERS = getMetersPerPixel({ west: 0, east: DEGREES, south: 0, north: DEGREES }, SIZE);
/** Pixels from the northwest corner of the tile */
const at = ([x, y]: number[]): number[] => [(x / SIZE) * DEGREES, (1 - y / SIZE) * DEGREES];
const box = (x0: number, y0: number, x1: number, y1: number): number[][] =>
  [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(at);
const area = (layer: string, properties: object, ring: number[][]): ParsedFeature =>
  ({ layer, type: 'Polygon', coordinates: [ring], properties }) as unknown as ParsedFeature;
const line = (className: string, y: number): ParsedFeature => ({
  layer: 'water', type: 'LineString', coordinates: [[-5, y], [70, y]].map(at), properties: { class: className },
}) as unknown as ParsedFeature;

const css = (color: number): string => '#' + color.toString(16).padStart(6, '0');
const RIVER = css(getWaterColor({ class: 'river' }));

let painted: { type: string; style: string }[];
let nextUrl = 0;

class FakeCanvas {
  constructor(readonly width: number, readonly height: number) {}
  getContext(): object {
    const context = {
      fillStyle: '', strokeStyle: '',
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fillRect() {},
      fill() { painted.push({ type: 'fill', style: context.fillStyle }); },
      stroke() { painted.push({ type: 'stroke', style: context.strokeStyle }); },
    };
    return context;
  }
  transferToImageBitmap(): object { return {}; }
}

async function render(
  base: ParsedFeature[], roadFieldSize: number, omitBridges = false, textureSize = 512
): Promise<{ roads?: Uint8Array; waterAt: (x: number, y: number) => number }> {
  tile.base = base;
  painted = [];
  const name = nextUrl++; // Parsed tiles are kept by url.
  const { result } = await new Promise<{ result: RenderedGround }>((resolve, reject) => {
    self.postMessage = ((response: WorkerResponse) => {
      if (response.type === 'RENDER_TILE_TEXTURE_RESULT') resolve(response);
      else reject(new Error(JSON.stringify(response)));
    }) as typeof self.postMessage;
    void self.onmessage!({ data: {
      type: 'RENDER_FULL_PIPELINE', id: 'a', payload: {
        tileX: X, tileY: Y, tileZ: Z, textureSize, roadFieldSize, omitBridges,
        basePMTilesUrl: `base${name}`, transportationPMTilesUrl: `transportation${name}`,
        includeNeighbors: false, includeTransportation: true, persistTexture: false,
      },
    } } as MessageEvent);
  });
  return {
    roads: result.roads,
    waterAt: (x, y) => (result.roads![(y * roadFieldSize + x) * ROAD_FIELD_CHANNELS + SHORE_CHANNEL] / 255)
      * ROAD_FIELD_SPAN - ROAD_FIELD_OUTSIDE,
  };
}

const LAND = -ROAD_FIELD_OUTSIDE;

describe('ground worker', () => {
  beforeAll(async () => {
    vi.stubGlobal('self', { postMessage: () => {} });
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    await import('../src/workers/full-pipeline.worker.js');
  });
  beforeEach(() => { vi.spyOn(console, 'error'); });

  it('puts open water and streams in the road field, and does not paint them as well', async () => {
    const { waterAt } = await render([area('water', { class: 'river' }, box(-5, 40, 70, 70)), line('canal', 10)], SIZE);
    expect(waterAt(30, 55)).toBeGreaterThan(5);
    expect(waterAt(30, 25)).toBeCloseTo(LAND, 1);
    expect(waterAt(30, 10)).toBeGreaterThan(0);
    expect(painted.filter(({ style }) => style === RIVER)).toEqual([]);
  });

  it('paints open water and streams where there is no road field', async () => {
    const { roads } = await render([area('water', { class: 'river' }, box(-5, 40, 70, 70)), line('canal', 10)], 0);
    expect(roads).toBeUndefined();
    expect(painted).toContainEqual({ type: 'fill', style: RIVER });
    expect(painted).toContainEqual({ type: 'stroke', style: RIVER });
  });

  it('leaves the water below 3D bridges', async () => {
    const river = area('water', { class: 'river' }, box(-5, -5, 70, 70));
    const bridge = area('infrastructure', { subtype: 'bridge', class: 'bridge' }, box(20, 20, 40, 40));
    expect((await render([river, bridge], SIZE, true)).waterAt(30, 30)).toBeGreaterThan(5);
    expect((await render([river, bridge], SIZE, false)).waterAt(30, 30)).toBeCloseTo(LAND, 1);
  });

  it('leaves out streams that the painter would leave out, going by the size of the picture', async () => {
    expect(METERS).toBeGreaterThan(30);
    expect((await render([line('ditch', 10)], SIZE, false, 1024)).waterAt(30, 10)).toBeGreaterThan(0);
    expect((await render([line('ditch', 10)], SIZE, false, 256)).waterAt(30, 10)).toBeCloseTo(LAND, 1);
  });
});
