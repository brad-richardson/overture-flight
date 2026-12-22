import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  origin: { lng: 0, lat: 0 },
  createBuildingGeometry: vi.fn(),
  loadBuildingTile: vi.fn(),
  loadBuildingTileSource: vi.fn(),
}));

vi.mock('../src/scene.js', async () => {
  const THREE = await import('three');
  const scene = new THREE.Scene();
  return {
    getScene: () => scene,
    getCamera: () => null,
    getRendererType: () => 'webgpu',
    getSceneOriginForWorker: () => ({ ...mocks.origin }),
    geoToWorld: (lng: number, lat: number, alt: number) => ({ x: lng, y: alt, z: -lat }),
    refreshSunShadow: () => {},
  };
});

vi.mock('../src/tile-manager.js', () => ({
  loadBuildingTile: mocks.loadBuildingTile,
  loadBuildingTileSource: mocks.loadBuildingTileSource,
  lngLatToTile: () => [8192, 8191],
  getTileZoom: () => 14,
  tileToWorldBounds: () => ({ minX: 0, maxX: 100, minZ: 0, maxZ: 100 }),
}));

vi.mock('../src/workers/index.js', () => ({
  getBuildingGeometryWorkerPool: () => ({
    isWorkerSupported: async () => true,
    createBuildingGeometry: mocks.createBuildingGeometry,
  }),
}));

vi.mock('../src/constants.js', async (original) => {
  const constants = await original<typeof import('../src/constants.js')>();
  return { ...constants, FAR_BUILDINGS: { ...constants.FAR_BUILDINGS, TILE_RADIUS: 2 } };
});

// Painting the facades needs a canvas
vi.mock('../src/building-atlas.js', () => ({ getBuildingAtlas: () => null }));

import { packColliders } from '../src/building-colliders.js';
import { createBuildingsForTile, invalidateBuildingLoads, removeBuildingsGroup } from '../src/buildings.js';
import { clearBuildingColliders, findBuildingInSight } from '../src/collision.js';
import { clearFarBuildings, updateFarBuildings } from '../src/far-buildings.js';
import { findFeaturesAtLocation, setFeaturePickerEnabled } from '../src/feature-picker.js';
import { setRoadDetail } from '../src/road-detail.js';
import { getScene } from '../src/scene.js';

const HOUSE = [[0.01, 0.01], [0.02, 0.01], [0.02, 0.02], [0.01, 0.02], [0.01, 0.01]];

function builtTile() {
  return {
    geometry: {
      positions: new Float32Array(9),
      normals: new Int8Array(12),
      colors: new Uint8Array(12),
      uvs: new Float32Array(6),
      indices: new Uint32Array([0, 1, 2]),
      bounds: { min: [10, 0, 10], max: [20, 30, 20], center: [15, 15, 15], radius: 17 },
    },
    colliders: packColliders([{
      minX: 10, minY: 0, minZ: 10, maxX: 20, maxY: 30, maxZ: 20,
      outerRing: [10, 10, 20, 10, 20, 20, 10, 20, 10, 10], holes: [],
    }]),
  };
}

function later<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

const createTile = () => createBuildingsForTile(8192, 8191, 14, { lng: 0, lat: 0 });
const roofSeenFromAbove = () => findBuildingInSight({ x: 15, y: 100, z: 15 }, { x: 15, y: 0, z: 15 });
const idsAtClick = () => findFeaturesAtLocation(0.015, 0.015).map(f => f.properties.id);

describe('loading the buildings of a tile', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.origin = { lng: 0, lat: 0 };
    mocks.loadBuildingTileSource.mockImplementation(async () => ({ x: 8192, y: 8191, z: 14, data: new ArrayBuffer(8) }));
    mocks.createBuildingGeometry.mockImplementation(async () => builtTile());
    mocks.loadBuildingTile.mockImplementation(async () => [
      { type: 'Polygon', coordinates: [HOUSE], properties: { id: 'house' }, layer: 'building' },
    ]);
    getScene()!.clear();
    clearBuildingColliders();
    invalidateBuildingLoads();
    setFeaturePickerEnabled(true);
  });

  it('adds what can be hit and clicked, and removing the tile takes it away', async () => {
    const group = await createTile();
    expect(getScene()!.children).toEqual([group]);
    expect(roofSeenFromAbove()?.y).toBeCloseTo(30);
    await vi.waitFor(() => expect(idsAtClick()).toEqual(['house']));

    removeBuildingsGroup(group!);
    expect(roofSeenFromAbove()).toBeNull();
    expect(idsAtClick()).toEqual([]);
  });

  it.each([true, false])('leaves bridge masonry to the 3D bridges, if there are any: %s', async raised => {
    setRoadDetail(raised ? 'raised' : 'flat');
    await createTile();
    expect(mocks.createBuildingGeometry).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ omitBridgeMasonry: raised })
    );
  });

  it('gives the mesh the size that the worker measured', async () => {
    const mesh = (await createTile())!.children[0] as import('three').Mesh;
    expect(mesh.geometry.boundingSphere).toMatchObject({ center: { x: 15, y: 15, z: 15 }, radius: 17 });
  });

  it.each([
    ['a teleport', () => invalidateBuildingLoads()],
    ['a new origin', () => { mocks.origin = { lng: 5, lat: 5 }; }],
  ])('leaves nothing behind after %s while the worker builds', async (_name, change) => {
    const work = later<ReturnType<typeof builtTile>>();
    mocks.createBuildingGeometry.mockReturnValueOnce(work.promise);
    const tile = createTile();
    await vi.waitFor(() => expect(mocks.createBuildingGeometry).toHaveBeenCalled());
    change();
    work.resolve(builtTile());

    expect(await tile).toBeNull();
    expect(getScene()!.children).toEqual([]);
    expect(roofSeenFromAbove()).toBeNull();
    expect(mocks.loadBuildingTile).not.toHaveBeenCalled();
  });

  it('gives the worker nothing to do after a teleport during the download', async () => {
    const download = later<{ x: number; y: number; z: number; data: ArrayBuffer }>();
    mocks.loadBuildingTileSource.mockReturnValueOnce(download.promise);
    const tile = createTile();
    invalidateBuildingLoads();
    download.resolve({ x: 8192, y: 8191, z: 14, data: new ArrayBuffer(8) });

    expect(await tile).toBeNull();
    expect(mocks.createBuildingGeometry).not.toHaveBeenCalled();
  });
});

describe('loading distant buildings', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getScene()!.clear();
    mocks.loadBuildingTileSource.mockImplementation(async () => ({ x: 8193, y: 8191, z: 14, data: new ArrayBuffer(8) }));
  });

  it('asks only for the skyline, without anything to hit', async () => {
    mocks.createBuildingGeometry.mockImplementation(async () => builtTile());
    updateFarBuildings(0, 0, 0, () => false);
    await vi.waitFor(() => expect(getScene()!.children).toHaveLength(1));
    expect(mocks.createBuildingGeometry).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ skylineOnly: true, skipColliders: true })
    );
    clearFarBuildings();
    expect(getScene()!.children).toEqual([]);
  });

  it('leaves nothing behind after a teleport while the worker builds', async () => {
    const work = later<ReturnType<typeof builtTile>>();
    mocks.createBuildingGeometry.mockReturnValueOnce(work.promise);
    updateFarBuildings(0, 0, 0, () => false);
    await vi.waitFor(() => expect(mocks.createBuildingGeometry).toHaveBeenCalled());
    clearFarBuildings();
    work.resolve(builtTile());
    await new Promise(resolve => setTimeout(resolve));
    expect(getScene()!.children).toEqual([]);
  });
});
