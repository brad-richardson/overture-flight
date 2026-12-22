import { showNoGroundNotice } from '../ui.js';
import { getFullPipelineWorkerPool, type FullPipelineWorkerPool } from '../workers/index.js';

/**
 * The workers that paint the ground, once they have started. That can take
 * long, so don't keep a loading place meanwhile. Null if they can't be started,
 * or if a teleport stopped them, and then the tile isn't wanted any more.
 */
export async function getGroundWorkers(): Promise<FullPipelineWorkerPool | null> {
  const pool = getFullPipelineWorkerPool();
  if (await pool.isWorkerSupported()) return pool;
  if (!pool.isTerminated) showNoGroundNotice();
  return null;
}
