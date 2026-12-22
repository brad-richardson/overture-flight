import { describe, expect, it } from 'vitest';
import {
  getSurface,
  getWaterColor,
  getWaterLineWidth,
  isPaintedInfrastructure,
  varyColor,
  selectPainted,
} from '../src/workers/ground-surfaces.js';

const channels = (color: number): [number, number, number] =>
  [(color >> 16) & 255, (color >> 8) & 255, color & 255];
const linear = (value: number): number =>
  value <= 10 ? value / 3295 : ((value / 255 + 0.055) / 1.055) ** 2.4;

describe('ground surfaces', () => {
  it('prefers the class and falls back to the subtype', () => {
    expect(getSurface('land_use', { subtype: 'managed', class: 'grass' }))
      .toEqual(getSurface('land_use', { class: 'grass' }));
    expect(getSurface('land_use', { subtype: 'park', class: 'something_new' }))
      .toEqual(getSurface('land_use', { class: 'park' }));
  });

  it('matches whole names, so lookalikes keep their own meaning', () => {
    for (const name of ['parking', 'gravel', 'evergreen', 'constructor']) {
      expect(getSurface('land_use', { class: name })).toBeNull();
    }
  });

  it('covers every satellite land cover type', () => {
    for (const subtype of ['forest', 'grass', 'shrub', 'crop', 'barren', 'wetland', 'mangrove', 'moss', 'snow', 'urban']) {
      expect(getSurface('land_cover', { subtype })?.rank).toBe(0);
    }
  });

  it('keeps pavement and skips street furniture', () => {
    expect(isPaintedInfrastructure({ subtype: 'transit', class: 'parking' })).toBe(true);
    expect(isPaintedInfrastructure({ subtype: 'pier', class: 'pier' })).toBe(true);
    expect(isPaintedInfrastructure({ subtype: 'pedestrian', class: 'bench' })).toBe(false);
    expect(isPaintedInfrastructure({})).toBe(false);
  });

  it('gives a drain the width of a drain, not of a canal', () => {
    const drain = getWaterLineWidth({ subtype: 'canal', class: 'drain' })!;
    expect(drain).toBeLessThan(getWaterLineWidth({ subtype: 'canal', class: 'canal' })!);
    expect(getWaterLineWidth({ subtype: 'physical', class: 'waterfall' })).toBeNull();
  });

  it('varies fields a little, and always the same way', () => {
    const color = 0xb5ad6d;
    expect(varyColor(color, 'field-1')).toBe(varyColor(color, 'field-1'));
    expect(varyColor(color, 'field-1')).not.toBe(varyColor(color, 'field-2'));
    const original = channels(color);
    channels(varyColor(color, 'field-1')).forEach((value, i) =>
      expect(Math.abs(value - original[i])).toBeLessThan(30));
  });

  // The terrain shader finds water by how blue it is.
  it('paints water clearly bluer than anything on land', () => {
    const blueness = (color: number): number => {
      const [r, , b] = channels(color);
      return linear(b) - linear(r);
    };
    for (const name of ['ocean', 'river', 'lake', 'swimming_pool']) {
      expect(blueness(getWaterColor({ class: name }))).toBeGreaterThan(0.17);
    }
    const land = ['residential', 'industrial', 'park', 'forest', 'beach', 'glacier', 'plaza', 'greenhouse_horticulture'];
    for (const name of land) {
      expect(blueness(getSurface('land_use', { class: name })!.color)).toBeLessThan(0.07);
    }
    expect(blueness(getSurface('land_cover', { subtype: 'snow' })!.color)).toBeLessThan(0.07);
    for (const name of ['parking', 'apron', 'pier']) {
      expect(blueness(getSurface('infrastructure', { class: name })!.color)).toBeLessThan(0.07);
    }
  });
});

describe('selectPainted', () => {
  const feature = (layer: string, subtype: string, type: string) =>
    ({ layer, properties: { subtype, class: type } });
  const deck = feature('infrastructure', 'bridge', 'bridge');
  const support = feature('infrastructure', 'bridge', 'bridge_support');
  const others = [feature('infrastructure', 'pier', 'pier'), feature('water', 'river', 'river')];

  it('never paints bridge supports, and bridge outlines only without 3D bridges', () => {
    expect(selectPainted([deck, support, ...others], false)).toEqual([deck, ...others]);
    expect(selectPainted([deck, support, ...others], true)).toEqual(others);
  });
});
