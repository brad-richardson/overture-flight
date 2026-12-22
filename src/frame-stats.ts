/** Frame rate and slowest frame over the last few seconds. Times are in ms. */
export class FrameStats {
  private frames: { at: number; took: number }[] = [];
  private last: number | null = null;

  constructor(private readonly span = 5000) {}

  add(now: number): void {
    if (this.last !== null) this.frames.push({ at: now, took: now - this.last });
    this.last = now;
    while (this.frames.length > 0 && this.frames[0].at <= now - this.span) this.frames.shift();
  }

  /** Start over, so time spent in the background doesn't count as a slow frame. */
  reset(): void {
    this.frames = [];
    this.last = null;
  }

  read(): { fps: number; slowest: number } {
    let total = 0;
    let slowest = 0;
    for (const { took } of this.frames) {
      total += took;
      slowest = Math.max(slowest, took);
    }
    return { fps: total > 0 ? (this.frames.length * 1000) / total : 0, slowest };
  }
}
