import { getTileSemaphore, type TilePriority } from '../semaphore.js';
import { showNoGroundNotice } from '../ui.js';
import { getFullPipelineWorkerPool } from '../workers/index.js';

/** What a tile answers when it can't go on until the ground workers have started. */
export const NEEDS_WORKERS = Symbol('needs workers');

/**
 * Create a ground tile when there is a loading place for it. Starting the
 * workers can take long, so a tile that needs them gives its place back
 * meanwhile. One that is stored on the device doesn't need them.
 * Returns null if the workers can't be started.
 */
export async function createWithGroundWorkers<T>(
  create: () => Promise<T | typeof NEEDS_WORKERS>,
  priority: TilePriority
): Promise<T | null> {
  const semaphore = getTileSemaphore();
  const run = (): Promise<T | typeof NEEDS_WORKERS> => (semaphore ? semaphore.run(create, priority) : create());

  let result = await run();
  if (result === NEEDS_WORKERS) {
    const pool = getFullPipelineWorkerPool();
    if (await pool.isWorkerSupported()) {
      result = await run();
    } else if (!pool.isTerminated) { // After a teleport stopped them, this tile isn't wanted any more
      showNoGroundNotice();
    }
  }
  return result === NEEDS_WORKERS ? null : result;
}
