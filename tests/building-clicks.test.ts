import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('../src/scene.js', () => ({}));
vi.mock('../src/tile-manager.js', () => ({}));

import { packColliders } from '../src/building-colliders.js';
import { clearBuildingColliders, registerBuildingColliders } from '../src/collision.js';
import { findClickedPoint } from '../src/feature-picker.js';

const square = (x: number, z: number, size: number): number[] => [
  x, z, x + size, z, x + size, z + size, x, z + size,
];

function addBuilding(tile: string, x: number, z: number, size: number, height: number, holes: number[][] = []): void {
  registerBuildingColliders(tile, packColliders([{
    minX: x, maxX: x + size, minY: 0, maxY: height, minZ: z, maxZ: z + size, outerRing: square(x, z, size), holes,
  }]));
}

function click(from: [number, number, number], to: [number, number, number], scene = new THREE.Scene()): number[] | null {
  const origin = new THREE.Vector3(...from);
  const direction = new THREE.Vector3(...to).sub(origin).normalize();
  const point = findClickedPoint(new THREE.Raycaster(origin, direction), scene, 100_000);
  // Rounded, and without minus zero
  return point && point.toArray().map(value => Math.round(value * 100) / 100 + 0);
}

function sceneWithGround(): THREE.Scene {
  const scene = new THREE.Scene();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(10_000, 10_000).rotateX(-Math.PI / 2));
  ground.updateMatrixWorld();
  scene.add(ground);
  return scene;
}

describe('clicking a building', () => {
  afterEach(clearBuildingColliders);

  it('hits the roof from above and a wall from the side', () => {
    addBuilding('a', 0, 0, 20, 50);
    expect(click([10, 500, 10], [10, 0, 10])).toEqual([10, 50, 10]);
    expect(click([-300, 25, 10], [0, 25, 10])).toEqual([0, 25, 10]);
  });

  it('hits the nearest of several, in whatever tile', () => {
    addBuilding('far', 100, 0, 20, 50);
    addBuilding('near', 0, 0, 20, 50);
    expect(click([-300, 25, 10], [0, 25, 10])).toEqual([0, 25, 10]);
    expect(click([300, 25, 10], [0, 25, 10])).toEqual([120, 25, 10]);
  });

  it('sees past a building to the ground, over it, beside it or into its courtyard', () => {
    addBuilding('a', 0, 0, 30, 50, [square(10, 10, 10)]);
    expect(click([15, 500, 15], [15, 0, 15], sceneWithGround())).toEqual([15, 0, 15]);
    expect(click([5, 500, 15], [5, 0, 15], sceneWithGround())).toEqual([5, 50, 15]);
    expect(click([-300, 80, 15], [300, 60, 15])).toBeNull();
    expect(click([-300, 25, 60], [300, 25, 60])).toBeNull();
  });

  it('hits the far wall of a courtyard, the roof behind a low wall, and the underside', () => {
    addBuilding('a', 0, 0, 30, 50, [square(10, 10, 10)]);
    expect(click([12, 60, 15], [28, 20, 15])).toEqual([20, 40, 15]);
    expect(click([-10, 60, 5], [20, 45, 5])).toEqual([10, 50, 5]);
    expect(click([5, -100, 5], [5, 100, 5])).toEqual([5, 0, 5]);
  });

  it('prefers whatever stands in front of the building', () => {
    addBuilding('a', 0, 0, 20, 50);
    const scene = new THREE.Scene();
    const tree = new THREE.Mesh(new THREE.BoxGeometry(2, 60, 2));
    tree.position.set(-50, 20, 10);
    tree.updateMatrixWorld();
    scene.add(tree);
    expect(click([-300, 25, 10], [0, 25, 10], scene)).toEqual([-51, 25, 10]);
  });
});
