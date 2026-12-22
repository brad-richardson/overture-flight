import { afterEach, describe, expect, it } from 'vitest';
import {
  getPlaneState,
  resetPlane,
  setControlSensitivity,
  setMobileInput,
  updatePlane,
} from '../src/plane.js';

const NO_THROTTLE = { up: false, down: false };

function rollAfterOneTick(sensitivity: number): number {
  resetPlane();
  setControlSensitivity(sensitivity);
  setMobileInput({ x: 1, y: 0 }, NO_THROTTLE);
  updatePlane(0.1);
  return getPlaneState().roll;
}

describe('control sensitivity', () => {
  afterEach(() => {
    setControlSensitivity(1);
    setMobileInput({ x: 0, y: 0 }, NO_THROTTLE);
    resetPlane();
  });

  it('scales how fast input turns the plane', () => {
    const normal = rollAfterOneTick(1);
    expect(normal).toBeGreaterThan(0);
    expect(rollAfterOneTick(2)).toBeCloseTo(normal * 2);
    expect(rollAfterOneTick(0.5)).toBeCloseTo(normal / 2);
  });

  it('does not raise the maximum bank angle', () => {
    setControlSensitivity(2);
    setMobileInput({ x: 1, y: 0 }, NO_THROTTLE);
    for (let i = 0; i < 50; i++) updatePlane(0.1);
    expect(getPlaneState().roll).toBe(60);
  });
});
