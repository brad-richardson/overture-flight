import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const state = vi.hoisted(() => ({
  quads: [] as Array<{
    disposeCalls: Array<{ disposeColorTexture?: boolean }>;
    elevationDisposals: number;
    albedoDisposals: number;
    albedoDisposalsByQuad: number;
  }>,
  failElevation: false,
  roads: async (): Promise<unknown> => null,
  semaphore: null as unknown,
  /** For each painted tile, whether its bridges were left out. */
  omitted: [] as boolean[],
}));

vi.mock('../src/scene.js', async () => {
  const THREE = await import('three');
  const scene = new THREE.Scene();
  return {
    getScene: () => scene,
    getRendererType: () => 'webgl',
    getOrigin: () => ({ lng: 0, lat: 0 }),
    getSceneOriginForWorker: () => ({ lng: 0, lat: 0, metersPerDegLng: 111320, metersPerDegLat: 111320 }),
    refreshSunShadow: () => {},
    geoToWorld: (lng: number, lat: number, alt: number) => ({ x: lng, y: alt, z: -lat }),
  };
});

vi.mock('../src/ground-texture/terrain-quad.js', async () => {
  const THREE = await import('three');

  class FakeTerrainQuad {
    readonly disposeCalls: Array<{ disposeColorTexture?: boolean }> = [];
    elevationDisposals = 0;
    albedoDisposals = 0;
    albedoDisposalsByQuad = 0;
    private readonly mesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial()
    );
    private elevationOwned = false;
    private disposed = false;
    private albedo: InstanceType<typeof THREE.Texture> | null = null;

    constructor() {
      state.quads.push(this);
    }

    applyGPUDisplacement(): void {
      this.elevationOwned = true;
      if (state.failElevation) throw new Error('elevation setup failed');
    }

    async applyGPUDisplacementWebGPU(): Promise<void> {
      this.applyGPUDisplacement();
    }

    setTexture(texture: InstanceType<typeof THREE.Texture>): void {
      this.albedo = texture;
      texture.addEventListener('dispose', () => {
        this.albedoDisposals++;
      });
    }

    getMesh(): InstanceType<typeof THREE.Mesh> {
      return this.mesh;
    }

    dispose(options: { disposeColorTexture?: boolean } = {}): void {
      this.disposeCalls.push(options);
      if (this.disposed) return;
      this.disposed = true;
      if (this.elevationOwned) this.elevationDisposals++;
      if (options.disposeColorTexture !== false && this.albedo) {
        this.albedoDisposalsByQuad++;
        this.albedo.dispose();
      }
    }
  }

  return { TerrainQuad: FakeTerrainQuad };
});

vi.mock('../src/workers/index.js', () => ({
  getFullPipelineWorkerPool: () => ({
    renderTile: async (...args: unknown[]) => {
      state.omitted.push(args[args.length - 1] === true);
      return { bitmap: { close: vi.fn() } };
    },
    buildRoads: () => state.roads(),
  }),
}));

vi.mock('../src/overture-sources.js', () => ({
  getOvertureCacheNamespace: () => 'test-sources',
  getOvertureSources: () => ({ base: 'base', transportation: 'transportation' }),
}));

vi.mock('../src/elevation.js', () => ({
  getElevationDataForTile: async () => ({
    heights: new Float32Array([1, 2, 3, 4]),
    bounds: { west: 0, east: 1, north: 1, south: 0 },
  }),
}));

vi.mock('../src/cache/indexed-db-texture-cache.js', () => ({
  getCachedTexture: vi.fn(),
  cacheTexture: vi.fn(),
  blobToImageBitmap: vi.fn(),
  isTextureCacheEnabled: () => false,
}));

vi.mock('../src/feature-picker.js', () => ({
  registerTileForLazyPicking: vi.fn(),
  unregisterTileForLazyPicking: vi.fn(),
}));

vi.mock('../src/semaphore.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/semaphore.js')>(),
  getTileSemaphore: () => state.semaphore,
  TilePriority: { Z14_GROUND: 0, BRIDGES: 1, EXPANDED_TERRAIN: 2 },
}));

vi.mock('../src/profiling/tile-profiler.js', () => ({
  startTile: vi.fn(),
  endTile: vi.fn(),
  startPhase: vi.fn(),
  endPhase: vi.fn(),
  recordCacheHit: vi.fn(),
  recordCacheMiss: vi.fn(),
}));

import { setRoadDetail } from '../src/road-detail.js';
import { getScene } from '../src/scene.js';
import { PrioritySemaphore } from '../src/semaphore.js';
import {
  clearAllGroundTiles,
  createGroundForTile,
  removeGroundGroup,
} from '../src/ground-texture/ground-layer.js';
import {
  clearAllExpandedTiles,
  createExpandedGroundForTile,
  hasExpandedTile,
  removeExpandedTile,
} from '../src/ground-texture/expanded-ground-layer.js';

beforeEach(() => {
  clearAllGroundTiles();
  clearAllExpandedTiles();
  state.quads.length = 0;
  state.failElevation = false;
  state.roads = async () => null;
  state.semaphore = null;
  state.omitted.length = 0;
  setRoadDetail('raised');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('terrain layer disposal paths', () => {
  it('removes a core tile without disposing its cache-owned albedo', async () => {
    const group = await createGroundForTile(10, 11, 14);
    const quad = state.quads[0];

    expect(group).not.toBeNull();
    removeGroundGroup(group!);
    removeGroundGroup(group!);

    expect(quad.disposeCalls).toEqual([{ disposeColorTexture: false }]);
    expect(quad.elevationDisposals).toBe(1);
    expect(quad.albedoDisposals).toBe(0);
    expect(quad.albedoDisposalsByQuad).toBe(0);
  });

  it('clears core tiles through the quad and lets the cache dispose albedo once', async () => {
    await createGroundForTile(20, 21, 14);
    await createGroundForTile(21, 21, 14);
    const quads = [...state.quads];

    clearAllGroundTiles();
    clearAllGroundTiles();

    for (const quad of quads) {
      expect(quad.disposeCalls).toEqual([{ disposeColorTexture: false }]);
      expect(quad.elevationDisposals).toBe(1);
      expect(quad.albedoDisposalsByQuad).toBe(0);
      expect(quad.albedoDisposals).toBe(1);
    }
  });

  it('preserves explicit uncached expanded albedo disposal on remove and clear', async () => {
    const first = await createExpandedGroundForTile(30, 31, 14);
    const firstQuad = state.quads[0];
    expect(first).not.toBeNull();

    removeExpandedTile(first!.name);
    removeExpandedTile(first!.name);
    expect(firstQuad.disposeCalls).toEqual([{ disposeColorTexture: false }]);
    expect(firstQuad.elevationDisposals).toBe(1);
    expect(firstQuad.albedoDisposalsByQuad).toBe(0);
    expect(firstQuad.albedoDisposals).toBe(1);

    await createExpandedGroundForTile(31, 31, 14);
    const secondQuad = state.quads[1];
    clearAllExpandedTiles();
    clearAllExpandedTiles();
    expect(secondQuad.disposeCalls).toEqual([{ disposeColorTexture: false }]);
    expect(secondQuad.elevationDisposals).toBe(1);
    expect(secondQuad.albedoDisposalsByQuad).toBe(0);
    expect(secondQuad.albedoDisposals).toBe(1);
  });

  it('releases quad and uncached albedo ownership when elevation setup fails', async () => {
    state.failElevation = true;
    const textureDispose = vi.spyOn(THREE.Texture.prototype, 'dispose');

    await expect(createExpandedGroundForTile(40, 41, 14)).rejects.toThrow(
      'elevation setup failed'
    );
    const quad = state.quads[0];

    expect(quad.disposeCalls).toEqual([{ disposeColorTexture: false }]);
    expect(quad.elevationDisposals).toBe(1);
    expect(quad.albedoDisposalsByQuad).toBe(0);
    expect(textureDispose).toHaveBeenCalledTimes(1);
    textureDispose.mockRestore();
  });

  it('releases a failed core quad while leaving its albedo cache-owned', async () => {
    state.failElevation = true;
    const textureDispose = vi.spyOn(THREE.Texture.prototype, 'dispose');

    await expect(createGroundForTile(50, 51, 14)).rejects.toThrow(
      'elevation setup failed'
    );
    const quad = state.quads[0];

    expect(quad.disposeCalls).toEqual([{ disposeColorTexture: false }]);
    expect(quad.elevationDisposals).toBe(1);
    expect(quad.albedoDisposalsByQuad).toBe(0);
    expect(textureDispose).not.toHaveBeenCalled();

    clearAllGroundTiles();
    expect(textureDispose).toHaveBeenCalledTimes(1);
    textureDispose.mockRestore();
  });
});

describe('3D roads of a core tile', () => {
  const roads = {
    positions: new Float32Array(9),
    normals: new Int8Array(12),
    lanes: new Int16Array(12),
    marks: new Uint8Array(12),
    indices: new Uint32Array([0, 1, 2]),
    sphere: { center: [0, 0, 0], radius: 1 },
  };
  const roadsOf = (group: THREE.Group): THREE.Mesh | undefined =>
    group.children.find(child => child.name === 'roads-3d') as THREE.Mesh | undefined;

  it('are ready before the far tile with its painted bridges goes away', async () => {
    await createExpandedGroundForTile(30, 31, 14);
    let finish: (data: unknown) => void = () => {};
    state.roads = () => new Promise(resolve => { finish = resolve; });
    const loading = createGroundForTile(30, 31, 14);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(hasExpandedTile(30, 31, 14)).toBe(true);

    finish(roads);
    const group = await loading;
    expect(hasExpandedTile(30, 31, 14)).toBe(false);
    expect(roadsOf(group!)).toBeDefined();
  });

  it('hold back the far tile for 3 seconds at most, then arrive late', async () => {
    await createExpandedGroundForTile(30, 31, 14);
    vi.useFakeTimers();
    let finish: (data: unknown) => void = () => {};
    state.roads = () => new Promise(resolve => { finish = resolve; });
    const loading = createGroundForTile(30, 31, 14);
    await vi.advanceTimersByTimeAsync(2990);
    expect(hasExpandedTile(30, 31, 14)).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(hasExpandedTile(30, 31, 14)).toBe(false);
    const group = await loading;
    expect(group!.parent).not.toBeNull();
    expect(roadsOf(group!)).toBeUndefined();

    finish(roads);
    await vi.advanceTimersByTimeAsync(0);
    expect(roadsOf(group!)).toBeDefined();
  });

  it('are given up with a tile that goes away during the wait', async () => {
    await createExpandedGroundForTile(30, 31, 14);
    let finish: (data: unknown) => void = () => {};
    state.roads = () => new Promise(resolve => { finish = resolve; });
    const loading = createGroundForTile(30, 31, 14);
    await new Promise(resolve => setTimeout(resolve, 20));

    clearAllGroundTiles();
    finish(roads);
    expect(await loading).toBeNull();
    expect(getScene()!.children.some(child => child.name === 'ground-14/30/31')).toBe(false);
    expect(hasExpandedTile(30, 31, 14)).toBe(true);

    // The place is free to load again.
    state.roads = async () => roads;
    expect(roadsOf((await createGroundForTile(30, 31, 14))!)).toBeDefined();
  });

  it('are dropped when they arrive after their tile was removed', async () => {
    let finish: (data: unknown) => void = () => {};
    state.roads = () => new Promise(resolve => { finish = resolve; });
    const group = await createGroundForTile(40, 41, 14);
    await new Promise(resolve => setTimeout(resolve, 20));
    removeGroundGroup(group!);
    finish(roads);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(roadsOf(group!)).toBeUndefined();
  });

  it('are tried again after a failure', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const attempts = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(roads);
    state.roads = attempts;
    const group = await createGroundForTile(40, 41, 14);
    await vi.advanceTimersByTimeAsync(1000);
    expect(roadsOf(group!)).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1500);
    expect(roadsOf(group!)).toBeDefined();
    expect(attempts).toHaveBeenCalledTimes(2);
  });

  it('are given up after four failures, and never tried for a removed tile', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const attempts = vi.fn().mockRejectedValue(new Error('offline'));
    state.roads = attempts;
    await createGroundForTile(40, 41, 14);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(attempts).toHaveBeenCalledTimes(4);
    expect(error).toHaveBeenCalledOnce();

    const other = await createGroundForTile(50, 51, 14);
    await vi.advanceTimersByTimeAsync(100);
    removeGroundGroup(other!);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(attempts).toHaveBeenCalledTimes(5);
  });

  it('do not keep other tiles from loading while they are awaited', async () => {
    let free = true;
    state.semaphore = {
      run: async (create: () => Promise<unknown>) => {
        expect(free).toBe(true); // Room for one tile at a time
        free = false;
        try { return await create(); } finally { free = true; }
      },
    };
    await createExpandedGroundForTile(30, 31, 14);
    state.roads = () => new Promise(() => {});
    void createGroundForTile(30, 31, 14);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(hasExpandedTile(30, 31, 14)).toBe(true);
    expect(await createGroundForTile(60, 61, 14)).not.toBeNull();
    clearAllGroundTiles();
  });

  it('wait for their turn, unless a far tile is kept for them', async () => {
    const priorities: number[] = [];
    state.semaphore = {
      run: (create: () => Promise<unknown>, priority: number) => { priorities.push(priority); return create(); },
    };
    state.roads = async () => roads;
    await createGroundForTile(70, 71, 14);
    await vi.waitFor(() => expect(priorities).toEqual([0, 1]));

    await createExpandedGroundForTile(80, 81, 14);
    const awaited = await createGroundForTile(80, 81, 14);
    expect(roadsOf(awaited!)).toBeDefined();
    expect(priorities).toEqual([0, 1, 2, 0]);
  });

  it('leave their place to ground and buildings while a build gets no answer', async () => {
    vi.useFakeTimers();
    const places = new PrioritySemaphore(2);
    state.semaphore = places;
    const finish: Array<(data: unknown) => void> = [];
    state.roads = () => new Promise(resolve => { finish.push(resolve); });
    const groups = await Promise.all([90, 92, 94].map(x => createGroundForTile(x, 91, 14)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(finish).toHaveLength(2); // Few at a time
    expect(places.getAvailable()).toBe(2);

    for (let i = 0; i < 3; i++) {
      finish[i](roads);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(groups.every(group => roadsOf(group!))).toBe(true);
  });

  it('are not built at all where bridges are painted', async () => {
    const buildRoads = vi.fn(async () => roads);
    state.roads = buildRoads;
    const raised = await createGroundForTile(40, 41, 14);
    await vi.waitFor(() => expect(roadsOf(raised!)).toBeDefined());
    removeGroundGroup(raised!);
    expect(buildRoads).toHaveBeenCalledOnce();
    expect(state.omitted).toEqual([true]);

    // The picture without bridges is still cached, but must not be used here.
    setRoadDetail('flat');
    const group = await createGroundForTile(40, 41, 14);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(roadsOf(group!)).toBeUndefined();
    expect(buildRoads).toHaveBeenCalledOnce();
    expect(state.omitted).toEqual([true, false]);
  });

  it('are freed with the tile, while their shared material stays', async () => {
    state.roads = async () => roads;
    const group = await createGroundForTile(40, 41, 14);
    await vi.waitFor(() => expect(roadsOf(group!)).toBeDefined());
    const mesh = roadsOf(group!)!;
    const freed: string[] = [];
    mesh.geometry.addEventListener('dispose', () => freed.push('geometry'));
    (mesh.material as THREE.Material).addEventListener('dispose', () => freed.push('material'));
    // three lets go of a mesh with a lasting material only on this event.
    (mesh as unknown as THREE.EventDispatcher<{ dispose: object }>)
      .addEventListener('dispose', () => freed.push('mesh'));

    removeGroundGroup(group!);
    expect(freed.sort()).toEqual(['geometry', 'mesh']);
  });
});
