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

/** After this time a tile gives up its place, in milliseconds. A download can go without an answer for ever. */
const PLACE_LIMIT_MS = 30_000;

interface Item {
  kind: TileWork;
  start: () => void;
}

/** Decides when work on a tile may start. Within a kind, first come, first served. */
export class TileQueue {
  private waiting: Item[] = [];
  private readonly running = new Set<Item>();
  /** Kinds that got no answer in time. Nothing waits for them until one of their tiles is done again. */
  private readonly silent = new Set<TileWork>();

  async run<T>(kind: TileWork, work: () => Promise<T>): Promise<T> {
    const item: Item = { kind, start: () => {} };
    await new Promise<void>(resolve => {
      item.start = resolve;
      this.waiting.push(item);
      this.startNext();
    });
    const limit = setTimeout(() => {
      this.silent.add(kind);
      this.leave(item);
    }, PLACE_LIMIT_MS);
    try {
      return await work();
    } finally {
      clearTimeout(limit);
      this.silent.delete(kind);
      this.leave(item);
    }
  }

  /** Free all places, because a teleport ended the work on these tiles. */
  freeAll(): void {
    this.running.clear();
    this.startNext();
  }

  countRunning(kind: TileWork): number {
    return [...this.running].filter(item => item.kind === kind).length;
  }

  private leave(item: Item): void {
    if (this.running.delete(item)) this.startNext();
  }

  private startNext(): void {
    for (const item of [...this.waiting]) {
      const { limit, after = [] } = RULES[item.kind];
      if (this.countRunning(item.kind) >= limit) continue;
      if (after.some(kind => this.countRunning(kind) > 0 && !this.silent.has(kind))) continue;
      this.waiting.splice(this.waiting.indexOf(item), 1);
      this.running.add(item);
      item.start();
    }
  }
}

export const tileQueue = new TileQueue();
