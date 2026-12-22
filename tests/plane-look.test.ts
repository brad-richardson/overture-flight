import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { projectLivery } from '../src/plane-livery.js';
import { createPlaneShadow, placePlaneShadow, shadowOpacity } from '../src/plane-shadow.js';

/** A box standing in for the plane: 10 wide, 2 high, 8 long. */
function box(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(10, 2, 8).toNonIndexed();
}

describe('projectLivery', () => {
  it('never mixes the top and side paint within one triangle', () => {
    const uvs = projectLivery(box());
    for (let i = 0; i < uvs.length; i += 6) {
      const us = [uvs[i], uvs[i + 2], uvs[i + 4]];
      expect(us.every(u => u <= 0.5) || us.every(u => u >= 0.5)).toBe(true);
    }
  });

  it('paints the nose, at +z, with the first row of the top view', () => {
    const geometry = box();
    const uvs = projectLivery(geometry);
    const { position, normal } = geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      if (normal.getY(i) !== 1) continue;
      expect(uvs[i * 2 + 1]).toBeCloseTo(position.getZ(i) > 0 ? 1 : 0, 5);
    }
  });
});

describe('plane shadow', () => {
  it('fades with height and is gone high up', () => {
    expect(shadowOpacity(10)).toBeGreaterThan(shadowOpacity(200));
    expect(shadowOpacity(400)).toBe(0);
    expect(shadowOpacity(2000)).toBe(0);
  });

  it('costs nothing to draw once it has faded', () => {
    const shadow = createPlaneShadow();
    placePlaneShadow(shadow, { x: 1, y: 2, z: 3 }, 0, 50, 2);
    expect(shadow.visible).toBe(true);
    expect(shadow.position.y).toBeGreaterThan(2);
    placePlaneShadow(shadow, { x: 1, y: 2, z: 3 }, 0, 1500, 2);
    expect(shadow.visible).toBe(false);
  });
});
