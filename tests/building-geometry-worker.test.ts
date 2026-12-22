import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readBuildingTile: vi.fn(() => ['a house']),
  buildBuildingGeometry: vi.fn(async (_options: object) => ({ geometry: null, colliders: null })),
}));

vi.mock('../src/workers/building-tile.js', () => ({ readBuildingTile: mocks.readBuildingTile }));
vi.mock('../src/workers/building-geometry-builder.js', () => ({
  buildBuildingGeometry: mocks.buildBuildingGeometry,
  getBuildingTransferables: () => [],
}));

import { BuildingGeometryWorkerPool } from '../src/workers/index.js';
import type { BuildBuildingTilePayload } from '../src/workers/types.js';

/** The worker's code, reached the way a browser would */
class InlineWorker {
  static scope = { name: '', onmessage: (_event: { data: unknown }) => {}, postMessage: (_message: unknown) => {} };
  onmessage = (_event: { data: unknown }): void => {};

  constructor() {
    InlineWorker.scope.postMessage = message => this.onmessage({ data: message });
  }

  postMessage(message: unknown, options?: StructuredSerializeOptions): void {
    InlineWorker.scope.onmessage({ data: structuredClone(message, options) });
  }

  terminate(): void {}
}

const payload = (extra: Partial<BuildBuildingTilePayload> = {}) => ({
  source: { x: 1, y: 2, z: 14, data: new ArrayBuffer(8) },
  tileX: 1, tileY: 2, tileZ: 14,
  ...extra,
}) as BuildBuildingTilePayload;

describe('building worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gets the tile and every option, and leaves the download to others', async () => {
    vi.stubGlobal('Worker', InlineWorker);
    vi.stubGlobal('self', InlineWorker.scope);
    await import('../src/workers/building-geometry.worker.js');
    const pool = new BuildingGeometryWorkerPool(1);

    const near = payload();
    await pool.createBuildingGeometry(near);
    expect(mocks.readBuildingTile).toHaveBeenLastCalledWith(near.source, 1, 2, 14, false, undefined);
    expect(mocks.buildBuildingGeometry).toHaveBeenLastCalledWith(expect.objectContaining({ features: ['a house'] }));
    expect(near.source.data.byteLength).toBe(8);

    const far = payload({ skylineOnly: true, skipColliders: true, omitBridgeMasonry: true });
    await pool.createBuildingGeometry(far);
    expect(mocks.readBuildingTile).toHaveBeenLastCalledWith(far.source, 1, 2, 14, true, true);
    expect(mocks.buildBuildingGeometry).toHaveBeenLastCalledWith(expect.objectContaining({ skipColliders: true }));
    pool.terminate();
  });
});
