import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { LABEL_MAX_DISTANCE_METERS, projectToScreen } from '../src/player-labels.js';

function createCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 2, 1, 100_000);
  camera.position.set(100, 50, 0);
  camera.lookAt(100, 50, -10);
  camera.updateMatrixWorld();
  return camera;
}

const project = (x: number, y: number, z: number) =>
  projectToScreen({ x, y, z }, createCamera(), 800, 400);

describe('player label projection', () => {
  it('centres a point straight ahead', () => {
    const position = project(100, 50, -500);
    expect(position?.x).toBeCloseTo(400);
    expect(position?.y).toBeCloseTo(200);
  });

  it('uses CSS axes: right is +x and up is -y', () => {
    const position = project(150, 90, -500)!;
    expect(position.x).toBeGreaterThan(400);
    expect(position.y).toBeLessThan(200);
  });

  it('hides planes behind the camera, off screen, or too far away', () => {
    expect(project(100, 50, 500)).toBeNull();
    expect(project(5_000, 50, -500)).toBeNull();
    expect(project(100, 50, -(LABEL_MAX_DISTANCE_METERS + 1))).toBeNull();
  });
});
