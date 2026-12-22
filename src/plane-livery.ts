import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { createAtlasTexture } from './building-atlas.js';

/**
 * Paints the plane so it stands out over any landscape: signal yellow, which no
 * building, park or water uses, with dark navy bands that keep its shape
 * readable over pale roofs.
 *
 * The model's body is two dozen meshes sharing one photo texture. They become
 * one mesh with a small drawn texture, so the new look also draws faster.
 */

const YELLOW = '#ffc20a';
const NAVY = '#14233f';
const WHITE = '#fbfaf5';
const LINE = 'rgba(70,45,0,0.28)';

/** Left half of the texture: the plane from above. Right half: from the side. */
const TEXTURE_WIDTH = 1024;
const TEXTURE_HEIGHT = 512;
const HALF = TEXTURE_WIDTH / 2;

/** Keeps paint readable on the shaded side, which the chase camera often sees. */
const GLOW = 0.22;

const BODY = 'Body_MAT';
/** 'Body_MAT_0.001' in the file; three drops the dot. */
export const PROPELLER_NAME = 'Body_MAT_0001';

function drawLivery(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = TEXTURE_WIDTH;
  canvas.height = TEXTURE_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = YELLOW;
  ctx.fillRect(0, 0, TEXTURE_WIDTH, TEXTURE_HEIGHT);

  // --- From above: x across the span, y from nose (top) to tail (bottom) ---
  const span = (from: number, to: number, color: string): void => {
    ctx.fillStyle = color;
    for (const side of [-1, 1]) {
      const a = HALF / 2 + (side * from * HALF) / 2;
      const b = HALF / 2 + (side * to * HALF) / 2;
      ctx.fillRect(Math.min(a, b), 0, Math.abs(b - a), TEXTURE_HEIGHT * 0.62);
    }
  };
  span(0.6, 0.8, NAVY);
  span(0.57, 0.585, NAVY);
  // Tailplane tips
  ctx.fillStyle = NAVY;
  for (const side of [-1, 1]) {
    const inner = HALF / 2 + (side * 0.24 * HALF) / 2;
    ctx.fillRect(side < 0 ? 0 : inner, TEXTURE_HEIGHT * 0.7, side < 0 ? inner : HALF - inner, TEXTURE_HEIGHT * 0.3);
  }
  // Panel lines along the wing
  ctx.fillStyle = LINE;
  for (const x of [0.15, 0.3, 0.45, 0.9]) {
    for (const side of [-1, 1]) ctx.fillRect(HALF / 2 + (side * x * HALF) / 2, 0, 1.5, TEXTURE_HEIGHT * 0.62);
  }

  // --- From the side: x from nose (left) to tail (right), y from top to bottom ---
  const x = (t: number): number => HALF + t * HALF;
  const y = (t: number): number => t * TEXTURE_HEIGHT;
  // Stripe that sweeps up from the cowling into the fin
  ctx.fillStyle = WHITE;
  ctx.beginPath();
  ctx.moveTo(x(0), y(0.56));
  ctx.bezierCurveTo(x(0.4), y(0.6), x(0.7), y(0.56), x(1), y(0.36));
  ctx.lineTo(x(1), y(0.52));
  ctx.bezierCurveTo(x(0.7), y(0.68), x(0.4), y(0.73), x(0), y(0.7));
  ctx.fill();
  ctx.fillStyle = NAVY;
  ctx.beginPath();
  ctx.moveTo(x(0), y(0.585));
  ctx.bezierCurveTo(x(0.4), y(0.625), x(0.7), y(0.585), x(1), y(0.39));
  ctx.lineTo(x(1), y(0.49));
  ctx.bezierCurveTo(x(0.7), y(0.655), x(0.4), y(0.705), x(0), y(0.675));
  ctx.fill();
  // Fin
  ctx.beginPath();
  ctx.moveTo(x(0.7), y(0));
  ctx.lineTo(x(1), y(0));
  ctx.lineTo(x(1), y(0.16));
  ctx.lineTo(x(0.7), y(0.22));
  ctx.fill();

  const { data } = ctx.getImageData(0, 0, TEXTURE_WIDTH, TEXTURE_HEIGHT);
  const texture = createAtlasTexture(data, TEXTURE_WIDTH, TEXTURE_HEIGHT);
  texture.anisotropy = 4;
  return texture;
}

/**
 * Pick texture coordinates for the painted body: faces that look up or down are
 * painted from above, the rest from the side. Exported for tests.
 */
export function projectLivery(geometry: THREE.BufferGeometry): Float32Array {
  // The model flies towards +z
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const size = new THREE.Vector3().subVectors(max, min);
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const uvs = new Float32Array(position.count * 2);
  // A triangle must not mix the two projections, so each face decides as a whole
  for (let i = 0; i < position.count; i += 3) {
    let up = 0;
    let side = 0;
    for (let k = i; k < i + 3; k++) {
      up += Math.abs(normal.getY(k));
      side += Math.hypot(normal.getX(k), normal.getZ(k));
    }
    const centerX = (position.getX(i) + position.getX(i + 1) + position.getX(i + 2)) / 3;
    // Wings and tailplane only; the fuselage always shows its side stripe
    const fromAbove = up > side || Math.abs(centerX) > size.x * 0.08;
    for (let k = i; k < i + 3; k++) {
      const across = (position.getX(k) - min.x) / size.x;
      const along = (max.z - position.getZ(k)) / size.z;
      const height = (position.getY(k) - min.y) / size.y;
      uvs[k * 2] = fromAbove ? across / 2 : 0.5 + along / 2;
      uvs[k * 2 + 1] = fromAbove ? 1 - along : height;
    }
  }
  return uvs;
}

/** Replace the body meshes of a loaded plane with one painted mesh. */
export function paintPlane(model: THREE.Object3D): void {
  model.updateMatrixWorld(true);
  const toModel = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const parts: THREE.BufferGeometry[] = [];
  const replaced: THREE.Mesh[] = [];

  model.traverse(child => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.name.includes(BODY)) return;
    if (mesh.name.includes(PROPELLER_NAME)) return;
    const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const part = new THREE.BufferGeometry();
    for (const name of ['position', 'normal']) {
      const from = source.getAttribute(name);
      const values = new Float32Array(from.count * 3);
      for (let i = 0; i < from.count; i++) {
        values[i * 3] = from.getX(i);
        values[i * 3 + 1] = from.getY(i);
        values[i * 3 + 2] = from.getZ(i);
      }
      part.setAttribute(name, new THREE.BufferAttribute(values, 3));
    }
    part.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toModel, mesh.matrixWorld));
    parts.push(part);
    replaced.push(mesh);
  });
  if (parts.length === 0) return;

  const merged = BufferGeometryUtils.mergeGeometries(parts, false);
  if (!merged) return;
  merged.setAttribute('uv', new THREE.BufferAttribute(projectLivery(merged), 2));

  const livery = drawLivery();
  const body = new THREE.Mesh(
    BufferGeometryUtils.mergeVertices(merged),
    new THREE.MeshStandardMaterial({
      map: livery,
      emissive: 0xffffff,
      emissiveMap: livery,
      emissiveIntensity: GLOW,
      roughness: 0.55,
      metalness: 0,
    })
  );
  body.name = 'painted-body';
  for (const mesh of replaced) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
  }
  model.add(body);
}
