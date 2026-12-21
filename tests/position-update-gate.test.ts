import { describe, expect, it } from 'vitest';
import type { PositionData } from '../src/multiplayer-protocol.js';
import { PositionUpdateGate } from '../src/position-update-gate.js';

const position: PositionData = {
  lat: 43.77, lng: 11.25, altitude: 400, heading: 50, pitch: 0, roll: 0, speed: 40,
};

function createGate(): PositionUpdateGate {
  return new PositionUpdateGate({ updateInterval: 50, keepaliveInterval: 1_000 });
}

describe('position update gate', () => {
  it('sends the first position immediately', () => {
    expect(createGate().shouldSend(position, 0)).toBe(true);
  });

  it('throttles changed positions to the update interval', () => {
    const gate = createGate();
    gate.markSent(position, 0);
    const moved = { ...position, lat: 43.78 };
    expect(gate.shouldSend(moved, 49)).toBe(false);
    expect(gate.shouldSend(moved, 50)).toBe(true);
  });

  it('skips an unchanged position until the keepalive is due', () => {
    const gate = createGate();
    gate.markSent(position, 0);
    expect(gate.shouldSend({ ...position }, 999)).toBe(false);
    expect(gate.shouldSend({ ...position }, 1_000)).toBe(true);
  });

  it('notices a change in any field', () => {
    const gate = createGate();
    gate.markSent(position, 0);
    for (const field of Object.keys(position) as (keyof PositionData)[]) {
      expect(gate.shouldSend({ ...position, [field]: position[field] + 0.001 }, 100)).toBe(true);
    }
  });

  it('resends an unchanged position after a reset, still respecting the rate', () => {
    const gate = createGate();
    gate.markSent(position, 0);
    gate.reset();
    expect(gate.shouldSend(position, 10)).toBe(false);
    expect(gate.shouldSend(position, 50)).toBe(true);
  });
});
