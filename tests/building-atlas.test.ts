import { describe, expect, it } from 'vitest';
import { createAtlasTexture } from '../src/building-atlas.js';

describe('createAtlasTexture', () => {
  const top = [1, 2, 3, 255, 4, 5, 6, 255];
  const bottom = [7, 8, 9, 255, 10, 11, 12, 255];

  it('stores the rows bottom first, as a flipped canvas upload would', () => {
    const texture = createAtlasTexture([...top, ...bottom], 2);
    expect(Array.from(texture.image.data as Uint8Array)).toEqual([...bottom, ...top]);
    expect(texture.flipY).toBe(false);
  });

  it('keeps its own copy, so losing the source cannot blank the buildings', () => {
    const source = new Uint8ClampedArray([...top, ...bottom]);
    const texture = createAtlasTexture(source, 2);
    source.fill(0);
    expect(Array.from(texture.image.data as Uint8Array)).toEqual([...bottom, ...top]);
    expect(texture.generateMipmaps).toBe(true);
    expect(texture.version).toBeGreaterThan(0);
  });

  it('handles textures that are not square', () => {
    const texture = createAtlasTexture([...top, ...bottom, ...top], 2, 3);
    expect(texture.image).toMatchObject({ width: 2, height: 3 });
    expect(Array.from(texture.image.data as Uint8Array)).toEqual([...top, ...bottom, ...top]);
    const tall = createAtlasTexture([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3], 1, 3);
    expect(Array.from(tall.image.data as Uint8Array)).toEqual([3, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1]);
  });
});
