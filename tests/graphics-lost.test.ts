import { describe, expect, it, vi } from 'vitest';
import { onGraphicsLost } from '../src/renderer/renderer-factory.js';

describe('onGraphicsLost', () => {
  it('tells the game, and lets three stop drawing first', () => {
    const calls: unknown[] = [];
    const renderer = {
      onDeviceLost(this: unknown, info: unknown) {
        calls.push(this === renderer, info);
      },
    };
    onGraphicsLost(renderer, () => calls.push('notice'));
    renderer.onDeviceLost('info');
    expect(calls).toEqual([true, 'info', 'notice']);
  });

  it('leaves WebGL alone, which recovers by itself', () => {
    const renderer = {};
    onGraphicsLost(renderer, vi.fn());
    expect(renderer).toEqual({});
  });
});
