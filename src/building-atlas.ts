import * as THREE from 'three';
import { FACADE_HEIGHT, FACADE_WIDTH } from './facade-layout.js';
import { flipRows, paintFacades, type FacadePainting } from './facade-painting.js';

/** The texture that all buildings share. */
let atlasTexture: THREE.Texture | null = null;

/**
 * Wrap canvas pixels (top row first) in a texture that owns its data.
 *
 * The atlas is uploaded once, when the first buildings render. iOS can discard
 * a canvas's contents before then, and a blank atlas turns every building black.
 */
export function createAtlasTexture(
  pixels: ArrayLike<number>,
  width: number,
  height: number = width
): THREE.DataTexture {
  return wrapPixels(flipRows(pixels, width, height), width, height);
}

function wrapPixels(data: Uint8Array<ArrayBuffer>, width: number, height: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, width, height);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true; // Off by default for data textures
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Turn a painting into the texture of all buildings. A worker may have made it ahead of time. */
export function setBuildingAtlas({ pixels, mips }: FacadePainting): THREE.Texture {
  const texture = wrapPixels(pixels, FACADE_WIDTH, FACADE_HEIGHT);
  texture.mipmaps = mips;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  atlasTexture = texture;
  return texture;
}

export function getBuildingAtlas(): THREE.Texture {
  if (atlasTexture) return atlasTexture;
  const canvas = document.createElement('canvas');
  canvas.width = FACADE_WIDTH;
  canvas.height = FACADE_HEIGHT;
  return setBuildingAtlas(paintFacades(canvas.getContext('2d', { willReadFrequently: true })!));
}
