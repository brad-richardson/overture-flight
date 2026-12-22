import { describe, expect, it } from 'vitest';
import {
  buildPitchedRoof,
  fitFootprintBox,
  parseRoofShape,
  signedArea,
  type Point,
  type RoofShape,
} from '../src/roof-shapes.js';

/** A 20 x 10 rectangle, turned and moved so nothing lines up with the axes. */
function footprint(angle = 0.4, length = 20, width = 10): Point[] {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const u = (a * length) / 2;
    const v = (b * width) / 2;
    return { x: 100 + u * cos - v * sin, z: -40 + u * sin + v * cos };
  });
}

const FACED: RoofShape[] = ['gabled', 'hipped', 'skillion', 'saltbox', 'gambrel', 'mansard', 'round'];

describe('fitFootprintBox', () => {
  it('follows a rotated footprint with its long side along the ridge', () => {
    const box = fitFootprintBox(footprint());
    expect(box.halfU).toBeCloseTo(10, 5);
    expect(box.halfV).toBeCloseTo(5, 5);
    expect(box.fill).toBeCloseTo(1, 5);
    expect(Math.abs(box.ux * Math.cos(0.4) + box.uz * Math.sin(0.4))).toBeCloseTo(1, 5);
  });
});

describe('buildPitchedRoof', () => {
  it.each(FACED)('%s covers the whole footprint and reaches exactly the roof height', shape => {
    const points = footprint();
    const roof = buildPitchedRoof(points, fitFootprintBox(points), shape, 4)!;
    const covered = roof.patches.reduce((sum, patch) => sum + Math.abs(signedArea(patch.points)), 0);
    expect(covered).toBeCloseTo(200, 3);
    const heights = roof.patches.flatMap(patch => patch.heights);
    expect(Math.max(...heights)).toBeCloseTo(4, 5);
    expect(Math.min(...heights)).toBeCloseTo(0, 5);
  });

  it.each(FACED)('%s gives wall tops that meet the roof at every corner', shape => {
    // An L shape, so walls end in the middle of roof faces too
    const cos = Math.cos(0.4), sin = Math.sin(0.4);
    const points = [[0, 0], [20, 0], [20, 6], [12, 6], [12, 10], [0, 10]]
      .map(([u, v]) => ({ x: u * cos - v * sin, z: u * sin + v * cos }));
    const roof = buildPitchedRoof(points, fitFootprintBox(points), shape, 4)!;
    for (const patch of roof.patches) {
      patch.points.forEach((p, i) => expect(roof.heightAt(p)).toBeCloseTo(patch.heights[i], 4));
    }
  });

  it('breaks the gable-end walls at the ridge and leaves the long walls whole', () => {
    const points = footprint();
    const roof = buildPitchedRoof(points, fitFootprintBox(points), 'gabled', 4)!;
    expect(roof.breaksAlong(points[0], points[1])).toEqual([]);
    const breaks = roof.breaksAlong(points[1], points[2]);
    expect(breaks).toHaveLength(1);
    expect(breaks[0]).toBeCloseTo(0.5, 5);
  });

  it('keeps every hipped wall level', () => {
    const points = footprint();
    const roof = buildPitchedRoof(points, fitFootprintBox(points), 'hipped', 4)!;
    points.forEach((p, i) => {
      expect(roof.heightAt(p)).toBeCloseTo(0, 5);
      expect(roof.breaksAlong(p, points[(i + 1) % 4])).toEqual([]);
    });
  });
});

describe('parseRoofShape', () => {
  it('reads Overture values and ignores unknown ones', () => {
    expect(parseRoofShape('half_hipped')).toBe('hipped');
    expect(parseRoofShape('spherical')).toBeNull();
    expect(parseRoofShape(undefined)).toBeNull();
  });
});
