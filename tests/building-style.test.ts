import { describe, expect, it } from 'vitest';
import { FACADES, facadeU, facadeV, wallBays, wallFloors } from '../src/facade-layout.js';
import {
  estimateHeight,
  getBuildingStyle,
  isBridgeMasonry,
  isLikelyPitched,
  parseHexColor,
  regionAt,
  type Footprint,
} from '../src/building-style.js';

const HOUSE: Footprint = { lng: 11.25, lat: 43.77, area: 140, fill: 0.98, aspect: 1.4, hasHoles: false };

function building(id: string, properties: Record<string, unknown> = {}) {
  return {
    type: 'Polygon',
    coordinates: [[[11.25, 43.77], [11.2501, 43.77], [11.2501, 43.7701], [11.25, 43.77]]],
    layer: 'building',
    properties: { id, ...properties },
  };
}

describe('regionAt', () => {
  it.each([
    ['northAmerica', -73.98, 40.75],
    ['southernEurope', 11.25, 43.77],
    ['northernEurope', -0.13, 51.5],
    ['eastAsia', 139.7, 35.7],
    ['middleEast', 55.27, 25.2],
    ['other', 151.2, -33.9],
  ])('%s', (region, lng, lat) => {
    expect(regionAt(lng, lat)).toBe(region);
  });
});

describe('isLikelyPitched', () => {
  it('keeps deep, narrow city row houses flat but pitches detached houses', () => {
    const row = { area: 110, fill: 0.95, aspect: 2.6, hasHoles: false };
    const detached = { area: 140, fill: 0.9, aspect: 1.3, hasHoles: false };
    expect(isLikelyPitched('northAmerica', 'default', '', 9, row)).toBe(false);
    expect(isLikelyPitched('northAmerica', 'default', '', 9, detached)).toBe(true);
  });

  it('never pitches buildings with courtyards or tall blocks', () => {
    expect(isLikelyPitched('southernEurope', 'default', '', 12, { ...HOUSE, hasHoles: true })).toBe(false);
    expect(isLikelyPitched('southernEurope', 'default', '', 40, HOUSE)).toBe(false);
  });
});

describe('estimateHeight', () => {
  it('is taller for a Florentine palazzo than for a garage', () => {
    expect(estimateHeight('southernEurope', 'default', '', 400, 0)).toBeGreaterThan(10);
    expect(estimateHeight('southernEurope', 'default', 'garage', 30, 1)).toBeLessThan(4.5);
  });

  it('varies between neighbours', () => {
    const heights = [0, 0.5, 1].map(roll => estimateHeight('eastAsia', 'default', '', 100, roll));
    expect(new Set(heights).size).toBe(3);
  });
});

describe('getBuildingStyle', () => {
  it('is the same every time for the same building', () => {
    expect(getBuildingStyle(building('a'), HOUSE, 12)).toEqual(getBuildingStyle(building('a'), HOUSE, 12));
  });

  it('uses mapped roof shape, colors and material', () => {
    const style = getBuildingStyle(
      building('b', { roof_shape: 'dome', roof_height: 6, facade_material: 'glass', facade_color: '#fff' }),
      HOUSE,
      60
    );
    expect(style.roofShape).toBe('dome');
    expect(style.roofHeight).toBe(6);
    expect(style.facade).toBe('glass');
    expect(style.wallColor).toBeGreaterThan(0xf0f0f0);
  });

  it('never leaves a mapped black tower pure black', () => {
    const { wallColor } = getBuildingStyle(building('c', { facade_color: '#000000' }), HOUSE, 60);
    expect(wallColor & 255).toBeGreaterThan(40);
  });

  it('gives a mapped flat roof priority over the regional guess', () => {
    expect(getBuildingStyle(building('d', { roof_shape: 'flat' }), HOUSE, 12).roofShape).toBe('flat');
    expect(getBuildingStyle(building('d'), HOUSE, 12).roofShape).not.toBe('flat');
  });
});

describe('parseHexColor', () => {
  it('reads short and long hex and rejects the rest', () => {
    expect(parseHexColor('#abc')).toBe(0xaabbcc);
    expect(parseHexColor('#A0744E')).toBe(0xa0744e);
    expect(parseHexColor('brown')).toBeNull();
  });
});

describe('facade layout', () => {
  it('fits whole bays and floors, at least one of each', () => {
    expect(wallBays(10, FACADES.masonry)).toBe(3);
    expect(wallBays(0.5, FACADES.masonry)).toBe(1);
    expect(wallFloors(20, FACADES.masonry)).toBe(6);
    expect(facadeU(32)).toBe(1);
  });

  it('gives every style its own rows', () => {
    const styles = Object.values(FACADES).sort((a, b) => a.row - b.row);
    for (let i = 1; i < styles.length; i++) {
      expect(styles[i].row).toBeGreaterThanOrEqual(styles[i - 1].row + styles[i - 1].floors);
    }
    for (const style of styles) {
      expect(facadeV(style, 0)).toBeGreaterThan(style.row / 64);
      expect(facadeV(style, 99)).toBeLessThan((style.row + style.floors) / 64);
    }
  });
});

describe('isBridgeMasonry', () => {
  it('leaves out what stands under a bridge, but keeps its towers', () => {
    expect(isBridgeMasonry({ class: 'bridge_structure', height: 25 })).toBe(true);
    expect(isBridgeMasonry({ class: 'bridge_structure' })).toBe(true);
    expect(isBridgeMasonry({ class: 'bridge_structure', height: 82.9 })).toBe(false);
    expect(isBridgeMasonry({ class: 'bridge_structure', has_parts: true })).toBe(false);
    expect(isBridgeMasonry({ class: 'office', height: 25 })).toBe(false);
  });
});
