import { describe, expect, it } from 'vitest';
import {
  CONTROL_SENSITIVITY, DEFAULT_SETTINGS, GRAPHICS_PRESETS, parseSettings, wantsAntialias,
} from '../src/settings.js';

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

describe('edge smoothing', () => {
  it('is off for low quality and on above it', () => {
    expect(wantsAntialias('low', null)).toBe(false);
    expect(wantsAntialias('balanced', null)).toBe(true);
    expect(wantsAntialias('high', null)).toBe(true);
  });

  it('follows the URL when it says 0 or 1', () => {
    expect(wantsAntialias('low', '1')).toBe(true);
    expect(wantsAntialias('high', '0')).toBe(false);
    expect(wantsAntialias('high', 'yes')).toBe(true);
  });
});

describe('raised streets', () => {
  it('need edge smoothing, or their edges would crawl', () => {
    for (const preset of Object.values(GRAPHICS_PRESETS)) {
      expect(preset.raisedStreets && !preset.antialias).toBe(false);
    }
    expect(GRAPHICS_PRESETS[DEFAULT_SETTINGS.graphicsQuality].raisedStreets).toBe(true);
  });
});
