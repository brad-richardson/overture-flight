import { describe, expect, it } from 'vitest';
import { pickRandomLocation, RANDOM_LOCATIONS } from '../src/random-location.js';

describe('random location', () => {
  it('has unique places with valid coordinates', () => {
    expect(new Set(RANDOM_LOCATIONS.map(location => location.name)).size)
      .toBe(RANDOM_LOCATIONS.length);
    for (const { lat, lng } of RANDOM_LOCATIONS) {
      expect(Math.abs(lat)).toBeLessThan(85);
      expect(Math.abs(lng)).toBeLessThanOrEqual(180);
    }
  });

  it('covers the whole list, including the ends of the random range', () => {
    expect(pickRandomLocation(null, 0)).toBe(RANDOM_LOCATIONS[0]);
    expect(pickRandomLocation(null, 0.999999)).toBe(RANDOM_LOCATIONS[RANDOM_LOCATIONS.length - 1]);
    expect(pickRandomLocation(null, 1)).toBe(RANDOM_LOCATIONS[RANDOM_LOCATIONS.length - 1]);
  });

  it('never picks the place the plane is already at', () => {
    for (const current of RANDOM_LOCATIONS) {
      for (let value = 0; value < 1; value += 1 / (RANDOM_LOCATIONS.length * 2)) {
        expect(pickRandomLocation(current, value)).not.toBe(current);
      }
    }
  });
});
