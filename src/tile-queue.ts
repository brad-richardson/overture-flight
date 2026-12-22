import { EXPANDED_TERRAIN, TILE_CONCURRENCY } from './constants.js';

export type TileWork = 'ground' | 'buildings' | 'farGround' | 'bridges';

interface Rule {
  /** How many are worked on at a time. */
  limit: number;
  /** Kinds that come first. None of them waits unless others of its kind are being worked on. */
  after?: readonly TileWork[];
}

/**
 * The kinds of tile work. Each has a limit of its own, so that near ground and
 * buildings never wait for anything else that gets no answer.
 */
const RULES: Record<TileWork, Rule> = {
  ground: { limit: 3 },
  buildings: { limit: TILE_CONCURRENCY.ENABLED ? TILE_CONCURRENCY.MAX_CONCURRENT : Infinity },
  bridges: { limit: 2, after: ['ground', 'buildings'] },
  farGround: { limit: EXPANDED_TERRAIN.MAX_CONCURRENT, after: ['ground', 'buildings'] },
};

/** Decides when work on a tile may start. Within a kind, first come, first served. */
export class TileQueue {
  private waiting: Array<{ kind: TileWork; start: () => void }> = [];
  private readonly running = new Map<TileWork, number>();

  async run<T>(kind: TileWork, work: () => Promise<T>): Promise<T> {
    await new Promise<void>(start => {
      this.waiting.push({ kind, start });
      this.startNext();
    });
    try {
      return await work();
    } finally {
      this.running.set(kind, this.countRunning(kind) - 1);
      this.startNext();
    }
  }

  countRunning(kind: TileWork): number {
    return this.running.get(kind) ?? 0;
  }

  private startNext(): void {
    for (const item of [...this.waiting]) {
      const { limit, after = [] } = RULES[item.kind];
      if (this.countRunning(item.kind) >= limit) continue;
      if (after.some(kind => this.countRunning(kind) > 0)) continue;
      this.waiting.splice(this.waiting.indexOf(item), 1);
      this.running.set(item.kind, this.countRunning(item.kind) + 1);
      item.start();
    }
  }
}

export const tileQueue = new TileQueue();
