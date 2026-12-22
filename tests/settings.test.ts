import { describe, expect, it } from 'vitest';
import { CONTROL_SENSITIVITY, DEFAULT_SETTINGS, parseSettings } from '../src/settings.js';

describe('settings validation', () => {
  it('uses defaults for anything unusable', () => {
    for (const value of [null, undefined, 'high', 3, [], {}]) {
      expect(parseSettings(value)).toEqual(DEFAULT_SETTINGS);
    }
    expect(parseSettings({ controlSensitivity: 'fast', graphicsQuality: 'toString' }))
      .toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ controlSensitivity: Number.NaN })).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid fields when another is invalid', () => {
    expect(parseSettings({ controlSensitivity: 1.5, graphicsQuality: 'ultra' }))
      .toEqual({ ...DEFAULT_SETTINGS, controlSensitivity: 1.5 });
  });

  it('clamps sensitivity to the supported range', () => {
    expect(parseSettings({ controlSensitivity: 0 }).controlSensitivity)
      .toBe(CONTROL_SENSITIVITY.MIN);
    expect(parseSettings({ controlSensitivity: 99 }).controlSensitivity)
      .toBe(CONTROL_SENSITIVITY.MAX);
  });
});
