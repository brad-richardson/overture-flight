/**
 * Gets shaders ready before anything is drawn with them.
 *
 * A shader that is compiled while drawing freezes the picture until it is done,
 * which can take a second the first time. Afterwards the system has it stored,
 * until the game or the system is updated.
 */

import type * as THREE from 'three';

/** Longest wait, in ms. After that the rest is compiled while drawing. */
const MAX_WAIT = 5000;

interface Compiler {
  compileAsync(scene: THREE.Object3D, camera: THREE.Camera): Promise<unknown>;
}

async function compile(
  renderer: Compiler,
  scene: THREE.Scene,
  camera: THREE.Camera,
  specimens: THREE.Object3D
): Promise<void> {
  scene.add(specimens);
  // three leaves out what the camera doesn't see at the moment. It also calls
  // onAfterRender, though nothing is drawn or uploaded yet. That would make
  // freeVertexArraysOnceDrawn let go of shapes too early.
  const restore: (() => void)[] = [];
  scene.traverse(object => {
    const { frustumCulled, onAfterRender } = object;
    object.frustumCulled = false;
    object.onAfterRender = () => {};
    restore.push(() => Object.assign(object, { frustumCulled, onAfterRender }));
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, MAX_WAIT); });
  try {
    await Promise.race([renderer.compileAsync(scene, camera), timeout]);
  } finally {
    clearTimeout(timer);
    for (const undo of restore) undo();
    // Not disposed, or three would let go of their shaders.
    scene.remove(specimens);
  }
}

/**
 * Compile the shaders of everything in the scene, and of one small object of
 * each kind that arrives later. Never rejects: what fails is compiled while drawing.
 */
export async function prepareShaders(
  renderer: object,
  scene: THREE.Scene,
  camera: THREE.Camera,
  createSpecimens: () => Promise<THREE.Object3D>
): Promise<void> {
  try {
    await compile(renderer as Compiler, scene, camera, await createSpecimens());
  } catch (error) {
    console.warn('Shaders will be compiled while drawing:', error);
  }
}
