import * as THREE from 'three';
import type { RenderedGround, TileBounds } from '../workers/types.js';
import { getMetersPerPixel, ROAD_FIELD_CHANNELS } from '../workers/road-field.js';
import type { RoadFieldTexture } from './ground-shading.js';

/** Keeps ground sharp when seen at a slant, which is most of the time in a plane. */
const ANISOTROPY = 8;

const roadFields = new WeakMap<THREE.Texture, RoadFieldTexture>();

function configure(texture: THREE.Texture): void {
  texture.flipY = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = ANISOTROPY;
  texture.needsUpdate = true;
}

/**
 * Wrap the painted ground of a tile as a texture. Its road field comes along,
 * and is freed with it, so caches only have one thing to keep track of.
 */
export function createGroundTexture(
  { bitmap, roads }: Pick<RenderedGround, 'bitmap' | 'roads'>,
  bounds: TileBounds
): THREE.CanvasTexture {
  const texture = new THREE.Texture(bitmap);
  texture.colorSpace = THREE.SRGBColorSpace;
  configure(texture);

  if (roads) {
    const size = Math.sqrt(roads.length / ROAD_FIELD_CHANNELS);
    const field = new THREE.DataTexture(roads, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    configure(field);
    roadFields.set(texture, { texture: field, metersPerPixel: getMetersPerPixel(bounds, size) });
    texture.addEventListener('dispose', () => field.dispose());
  }
  return texture as unknown as THREE.CanvasTexture;
}

/** Roads that belong to a texture from createGroundTexture, if it has any. */
export function getRoadField(texture: THREE.Texture): RoadFieldTexture | null {
  return roadFields.get(texture) ?? null;
}
