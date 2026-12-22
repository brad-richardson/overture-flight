import { describe, expect, it } from 'vitest';
import { ResolutionScaler } from '../src/resolution-scaler.js';

interface Device {
  /** Screen refreshes a second. */
  hz: number;
  /** Time to draw a frame at full and at reduced resolution, in ms. */
  full: number;
  reduced: number;
}

/** A device that shows each frame at the first screen refresh after it is drawn. */
class Simulation {
  now = 0;
  changes: { at: number; reduced: boolean }[] = [];
  readonly scaler = new ResolutionScaler();

  run(seconds: number, device: Device, jitter = 0): this {
    const refresh = 1000 / device.hz;
    const end = this.now + seconds * 1000;
    for (let i = 0; this.now < end; i++) {
      const cost = this.scaler.reduced ? device.reduced : device.full;
      const took = Math.max(1, Math.ceil(cost / refresh - 1e-9)) * refresh;
      this.now += took;
      const wobble = jitter * Math.sin(i * 2.4);
      if (this.scaler.frame(this.now + wobble)) {
        this.changes.push({ at: this.now / 1000, reduced: this.scaler.reduced });
      }
    }
    return this;
  }

  /** A few seconds of heavy loading, as at startup. */
  hitch(hz: number): this {
    return this.run(4, { hz, full: 70, reduced: 70 });
  }
}

describe('ResolutionScaler', () => {
  for (const hz of [30, 60, 120]) {
    it(`gets back to full resolution on a ${hz} Hz screen`, () => {
      const sim = new Simulation().hitch(hz);
      expect(sim.scaler.reduced).toBe(true);
      sim.run(60, { hz, full: 5, reduced: 4 }, 0.5);
      expect(sim.changes.map(change => change.reduced)).toEqual([true, false]);
      expect(sim.changes[1].at).toBeLessThan(12);
    });

    it(`leaves a fast device alone on a ${hz} Hz screen`, () => {
      expect(new Simulation().run(120, { hz, full: 5, reduced: 4 }, 0.5).changes).toEqual([]);
    });

    it(`keeps a slow device reduced on a ${hz} Hz screen`, () => {
      const sim = new Simulation().run(300, { hz, full: 80, reduced: 45 });
      expect(sim.changes).toHaveLength(1);
      expect(sim.changes[0].at).toBeLessThan(3);
      expect(sim.scaler.reduced).toBe(true);
    });
  }

  it('retries less and less often when only full resolution is too slow', () => {
    const sim = new Simulation().run(600, { hz: 60, full: 45, reduced: 15 });
    // How long it stayed reduced before each new try, in seconds
    const waits = sim.changes.flatMap((change, i) =>
      change.reduced || i === 0 ? [] : [Math.round(change.at - sim.changes[i - 1].at)]
    );
    [3, 6, 12, 24, 48, 96, 120, 120].forEach((wait, i) => {
      expect(Math.abs(waits[i] - wait)).toBeLessThanOrEqual(wait * 0.05 + 1);
    });
    // Each try is given up within a few seconds
    sim.changes.forEach((change, i) => {
      if (change.reduced && i > 0) expect(change.at - sim.changes[i - 1].at).toBeLessThan(3);
    });
  });

  it('does not trust 30 fps on a screen that was just seen going faster', () => {
    const sim = new Simulation().hitch(60).run(2, { hz: 60, full: 30, reduced: 15 });
    expect(sim.scaler.reduced).toBe(true);
    sim.run(5, { hz: 60, full: 30, reduced: 30 });
    expect(sim.scaler.reduced).toBe(true);
  });

  it('recovers when power saving slows the screen during a flight', () => {
    const sim = new Simulation().run(30, { hz: 60, full: 10, reduced: 8 }).hitch(30);
    expect(sim.scaler.reduced).toBe(true);
    sim.run(20, { hz: 30, full: 10, reduced: 8 });
    expect(sim.scaler.reduced).toBe(false);
  });

  it('ignores a single slow second and time in the background', () => {
    const fast = { hz: 60, full: 10, reduced: 8 };
    const sim = new Simulation().run(10, fast).run(1, { hz: 60, full: 60, reduced: 60 }).run(10, fast);
    for (let i = 0; i < 3; i++) {
      sim.now += 45_000;
      sim.run(3, fast);
    }
    expect(sim.changes).toEqual([]);
  });

  it('forgives a few missed frames on a 30 Hz screen', () => {
    const { scaler } = new Simulation().run(10, { hz: 30, full: 10, reduced: 8 });
    expect(scaler.keepsUp(29, 30)).toBe(true);
    expect(scaler.keepsUp(20, 30)).toBe(false);
  });

  it('still expects 30 fps from a faster screen', () => {
    const { scaler } = new Simulation().run(10, { hz: 60, full: 10, reduced: 8 });
    expect(scaler.keepsUp(30, 30)).toBe(true);
    expect(scaler.keepsUp(29, 30)).toBe(false);
  });
});
