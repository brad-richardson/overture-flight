/** Below this many frames a second, the game is hard to fly. */
const REDUCE_BELOW_FPS = 25;
/** Fast enough to try full resolution again, on a screen that goes this fast. */
const RESTORE_FROM_FPS = 40;
/** Slower screens only have to show nearly every frame they can. */
const RESTORE_FROM_SHARE = 0.9;
/** Missing this few frames is no reason to hold back other work. */
const KEEPS_UP_SHARE = 0.8;

/** No screen we expect is slower than 30 Hz, so longer frames are the device's doing. */
const SLOWEST_SCREEN_MS = 1000 / 30;
/** Longer gaps mean the page was in the background. */
const PAUSE_MS = 1000;

const SLOW_SECONDS_TO_REDUCE = 2;
const FIRST_WAIT = 3;
const LONGEST_WAIT = 120;
/** Slowing down within this many seconds of a restore means it was a mistake. */
const PROBATION = 15;
/** How many seconds of frames tell us how fast the screen is. */
const SCREEN_MEMORY = 10;

/**
 * Decides when to draw at a lower resolution, and when to go back.
 *
 * Browsers don't say how often the screen refreshes, and a phone saving power may
 * drop to 30 Hz. So "fast enough" is judged against the shortest frames seen
 * lately. That can mistake a slow phone for a slow screen, so if full resolution
 * proves too much again, each new try waits twice as long as the last.
 */
export class ResolutionScaler {
  /** True while the game should draw at the lower resolution. */
  reduced = false;

  private last: number | null = null;
  private frames: number[] = [];
  private elapsed = 0;
  private screens: number[] = [];
  private slowSeconds = 0;
  private fastSeconds = 0;
  private wait = FIRST_WAIT;
  private sinceRestore = Infinity;

  /** Call once a frame with its time in ms. Returns true when `reduced` has changed. */
  frame(now: number): boolean {
    const took = this.last === null ? 0 : now - this.last;
    this.last = now;
    if (took <= 0) return false;
    if (took > PAUSE_MS) {
      this.startSecond();
      return false;
    }
    this.frames.push(took);
    this.elapsed += took;
    if (this.elapsed < 1000) return false;

    const fps = (this.frames.length * 1000) / this.elapsed;
    // Near the shortest frame, but not the shortest: one can come early after a hitch
    const shortest = this.frames.sort((a, b) => a - b)[Math.floor(this.frames.length / 10)];
    this.screens.push(Math.min(shortest, SLOWEST_SCREEN_MS));
    if (this.screens.length > SCREEN_MEMORY) this.screens.shift();
    this.startSecond();
    return this.judge(fps);
  }

  /** Whether `fps` is at least `wanted`, or close to all a slower screen can show. */
  keepsUp(fps: number, wanted: number): boolean {
    return fps >= Math.min(wanted, this.screenFps() * KEEPS_UP_SHARE);
  }

  /** The most frames this screen can show a second, as far as recent frames tell. */
  private screenFps(): number {
    return this.screens.length > 0 ? 1000 / Math.min(...this.screens) : Infinity;
  }

  private startSecond(): void {
    this.frames = [];
    this.elapsed = 0;
  }

  private judge(fps: number): boolean {
    this.sinceRestore++;
    if (!this.reduced) {
      this.slowSeconds = fps < REDUCE_BELOW_FPS ? this.slowSeconds + 1 : 0;
      if (this.slowSeconds < SLOW_SECONDS_TO_REDUCE) return false;
      this.wait = this.sinceRestore <= PROBATION ? Math.min(this.wait * 2, LONGEST_WAIT) : FIRST_WAIT;
      this.reduced = true;
      this.fastSeconds = 0;
      return true;
    }

    const enough = Math.min(RESTORE_FROM_FPS, this.screenFps() * RESTORE_FROM_SHARE);
    this.fastSeconds = fps >= enough ? this.fastSeconds + 1 : 0;
    if (this.fastSeconds < this.wait) return false;
    this.reduced = false;
    this.slowSeconds = 0;
    this.sinceRestore = 0;
    return true;
  }
}
