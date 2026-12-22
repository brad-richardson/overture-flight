import type * as THREE from 'three';
import { getCamera, getRendererType } from './scene.js';

/**
 * Let go of a mesh's vertex arrays once the GPU has its own copy, for a mesh
 * that never changes. three keeps them otherwise, so every tile counts twice.
 *
 * Nothing can read the shape in JavaScript afterwards, so such a mesh needs its
 * own way to be clicked, and its bounds are worked out here if it has none.
 *
 * Only for WebGPU: when a browser takes away a WebGL context and gives it back,
 * three uploads the arrays again. After losing a WebGPU device it stops drawing
 * for good, so there they would be of no use.
 */
export function freeVertexArraysOnceDrawn(mesh: THREE.Mesh): void {
  if (getRendererType() !== 'webgpu') return;
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  mesh.onAfterRender = (_renderer, _scene, camera) => {
    // The shadow map may be drawn first, and only uploads the positions. Letting
    // go of the rest at that point would turn the mesh black.
    if (camera !== getCamera()) return;
    mesh.onAfterRender = () => {};
    const { attributes, index } = mesh.geometry;
    for (const attribute of [...Object.values(attributes), index]) {
      if (!attribute || !('array' in attribute)) continue;
      // three still looks at the type of array when it builds a shader
      (attribute as THREE.BufferAttribute).array = attribute.array.slice(0, 0);
    }
  };
}
