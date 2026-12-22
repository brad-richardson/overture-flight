import * as THREE from 'three';

/**
 * A soft shadow under the plane, to show how high it is. The real shadow map is
 * redrawn too rarely for something that moves, so this is one flat quad.
 */

const TEXTURE_SIZE = 64;
/** Meters the quad covers, for a plane at scale 1. */
const QUAD_SIZE = 16;
const STRENGTH = 0.5;
/** Above this height over the ground (meters) the shadow is gone. */
const FADE_HEIGHT = 400;
/** Lift off the terrain, whose drawn surface is coarser than its height data. */
const CLEARANCE = 1.5;

/** Distance from a point to a line segment. */
function toSegment(x: number, z: number, x0: number, z0: number, x1: number, z1: number): number {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const t = Math.min(1, Math.max(0, ((x - x0) * dx + (z - z0) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(x - x0 - dx * t, z - z0 - dz * t);
}

/** Blurred outline of the plane from above, as the alpha of a black texture. */
function createTexture(): THREE.DataTexture {
  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4);
  for (let row = 0; row < TEXTURE_SIZE; row++) {
    for (let col = 0; col < TEXTURE_SIZE; col++) {
      const x = ((col + 0.5) / TEXTURE_SIZE - 0.5) * QUAD_SIZE;
      const z = ((row + 0.5) / TEXTURE_SIZE - 0.5) * QUAD_SIZE;
      const edge = Math.min(
        toSegment(x, z, -5, -1, 5, -1) - 0.75, // wing
        toSegment(x, z, 0, -3.2, 0, 4) - 0.5, // fuselage
        toSegment(x, z, -1.6, 4, 1.6, 4) - 0.45 // tailplane
      );
      const cover = Math.min(1, Math.max(0, 0.5 - edge / 1.6));
      data[(row * TEXTURE_SIZE + col) * 4 + 3] = Math.round(255 * cover * cover * (3 - 2 * cover));
    }
  }
  const texture = new THREE.DataTexture(data, TEXTURE_SIZE, TEXTURE_SIZE);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** How dark the shadow is at a height above the ground, from 0 to 1. */
export function shadowOpacity(height: number): number {
  const near = 1 - Math.min(1, Math.max(0, height / FADE_HEIGHT));
  return STRENGTH * near;
}

export function createPlaneShadow(): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
  const geometry = new THREE.PlaneGeometry(QUAD_SIZE, QUAD_SIZE);
  // Laid flat, the bottom edge is at +z, where the plane's nose is. That edge
  // shows the texture's first row, so the nose is drawn first.
  geometry.rotateX(-Math.PI / 2);

  const shadow = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      map: createTexture(),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    })
  );
  shadow.name = 'plane-shadow';
  shadow.visible = false;
  return shadow;
}

/** Put the shadow on the ground. `height` is the plane's height above it. */
export function placePlaneShadow(
  shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>,
  ground: { x: number; y: number; z: number },
  heading: number,
  height: number,
  planeScale: number
): void {
  const opacity = shadowOpacity(height);
  shadow.visible = opacity > 0.01;
  if (!shadow.visible) return;
  shadow.material.opacity = opacity;
  shadow.position.set(ground.x, ground.y + CLEARANCE, ground.z);
  shadow.rotation.y = heading;
  shadow.scale.setScalar(planeScale * (1 + height / 600));
}
