import { describe, expect, it } from 'vitest';
import { FrameStats } from '../src/frame-stats.js';

describe('FrameStats', () => {
  it('reports the average rate and the slowest frame', () => {
    const stats = new FrameStats();
    for (const at of [1000, 1010, 1020, 1070, 1080]) stats.add(at);
    expect(stats.read()).toEqual({ fps: 50, slowest: 50 });
  });

  it('forgets frames older than its span', () => {
    const stats = new FrameStats(100);
    stats.add(0);
    stats.add(90);
    for (let at = 100; at <= 300; at += 10) stats.add(at);
    expect(stats.read()).toEqual({ fps: 100, slowest: 10 });
  });

  it('does not count time in the background as a frame', () => {
    const stats = new FrameStats();
    stats.add(0);
    stats.add(10);
    stats.reset();
    expect(stats.read()).toEqual({ fps: 0, slowest: 0 });
    stats.add(60_000);
    stats.add(60_010);
    expect(stats.read()).toEqual({ fps: 100, slowest: 10 });
  });
});
