import * as THREE from 'three';
import { getPlayerListDisplayName } from './player-list-controller.js';
import type { PlaneState } from './plane.js';
import { geoToWorld, getCamera } from './scene.js';

const LABEL_HEIGHT_METERS = 9; // Clears the tail of the scaled Cessna
export const LABEL_MAX_DISTANCE_METERS = 10_000;

const labels = new Map<string, HTMLElement>();
const point = new THREE.Vector3();

/**
 * Project a world position to CSS pixels, or null when it is behind the camera,
 * off screen, or too far away to label.
 */
export function projectToScreen(
  world: { x: number; y: number; z: number },
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number
): { x: number; y: number } | null {
  point.set(world.x, world.y, world.z).applyMatrix4(camera.matrixWorldInverse);
  // Camera space looks down -Z. Points behind it would project mirrored.
  if (point.z > -camera.near || point.length() > LABEL_MAX_DISTANCE_METERS) return null;

  point.applyMatrix4(camera.projectionMatrix);
  if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1) return null;
  return {
    x: (point.x + 1) / 2 * width,
    y: (1 - point.y) / 2 * height,
  };
}

function getOrCreateLabel(id: string): HTMLElement | null {
  const existing = labels.get(id);
  if (existing) return existing;
  const container = document.getElementById('player-labels');
  if (!container) return null;

  const label = document.createElement('div');
  label.className = 'player-label';
  container.appendChild(label);
  labels.set(id, label);
  return label;
}

/** Position a remote player's name above their plane (call each frame, after the camera moves). */
export function updatePlayerLabel(player: PlaneState): void {
  const camera = getCamera();
  const label = getOrCreateLabel(player.id);
  if (!camera || !label) return;

  const world = geoToWorld(player.lng, player.lat, player.altitude + LABEL_HEIGHT_METERS);
  camera.updateMatrixWorld(); // The renderer only does this later in the frame.
  const position = projectToScreen(world, camera, window.innerWidth, window.innerHeight);
  label.style.display = position ? 'block' : 'none';
  if (!position) return;

  const name = getPlayerListDisplayName(player.id, player.name, false);
  if (label.textContent !== name) label.textContent = name;
  label.style.borderColor = player.color;
  label.style.transform =
    `translate(${position.x.toFixed(1)}px, ${position.y.toFixed(1)}px) translate(-50%, -100%)`;
}

export function removePlayerLabel(id: string): void {
  labels.get(id)?.remove();
  labels.delete(id);
}
