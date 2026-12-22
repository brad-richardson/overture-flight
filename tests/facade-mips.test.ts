import { describe, expect, it } from 'vitest';
import { FACADES, FACADE_CELL, FACADE_HEIGHT, FACADE_WIDTH } from '../src/facade-layout.js';
import { buildFacadeMips, type MipLevel } from '../src/facade-mips.js';

/** White walls with a dark window in every cell of one style, and a grey style above it. */
function drawWindows(): Uint8Array {
  const data = new Uint8Array(FACADE_WIDTH * FACADE_HEIGHT * 4).fill(255);
  const { masonry, shuttered } = FACADES;
  for (let y = 0; y < FACADE_HEIGHT; y++) {
    const row = Math.floor(y / FACADE_CELL);
    for (let x = 0; x < FACADE_WIDTH; x++) {
      const inWindow = x % FACADE_CELL >= 9 && x % FACADE_CELL < 23 && y % FACADE_CELL >= 7 && y % FACADE_CELL < 25;
      const masonryWindow = row >= masonry.row && row < masonry.row + masonry.floors && inWindow;
      const grey = row >= shuttered.row && row < shuttered.row + shuttered.floors;
      if (masonryWindow) data.fill(70, (y * FACADE_WIDTH + x) * 4, (y * FACADE_WIDTH + x) * 4 + 3);
      else if (grey) data.fill(120, (y * FACADE_WIDTH + x) * 4, (y * FACADE_WIDTH + x) * 4 + 3);
    }
  }
  return data;
}

const linear = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);

/** Brightest minus darkest, and the average light, over one style. */
function measure({ data, width }: MipLevel, style: { row: number; floors: number }) {
  const cell = width / (FACADE_WIDTH / FACADE_CELL);
  let min = 255, max = 0, sum = 0, count = 0;
  for (let i = style.row * cell * width; i < (style.row + style.floors) * cell * width; i++) {
    min = Math.min(min, data[i * 4]);
    max = Math.max(max, data[i * 4]);
    sum += linear(data[i * 4]);
    count++;
  }
  return { contrast: max - min, light: sum / count };
}

describe('buildFacadeMips', () => {
  const source = drawWindows();
  const levels = buildFacadeMips(source, FACADE_WIDTH, FACADE_HEIGHT);

  it('halves the size down to one texel per window', () => {
    expect(levels.map(level => level.width)).toEqual([1024, 512, 256, 128, 64, 32]);
    for (const { data, width, height } of levels) {
      expect(height).toBe(width * 2);
      expect(data.length).toBe(width * height * 4);
    }
  });

  it('leaves the full-size texture alone, so close walls look the same', () => {
    expect(levels[0].data).toBe(source);
  });

  it('fades windows out before they are too small to draw', () => {
    const contrast = levels.map(level => measure(level, FACADES.masonry).contrast);
    expect(contrast[1]).toBeGreaterThan(170);
    expect(contrast[2]).toBeGreaterThan(130);
    expect(contrast[3]).toBeGreaterThan(30);
    expect(contrast[4]).toBeLessThan(8);
    expect(contrast[5]).toBe(0);
  });

  it('keeps the average brightness of a wall at every distance', () => {
    const { light } = measure(levels[0], FACADES.masonry);
    for (const level of levels) expect(measure(level, FACADES.masonry).light).toBeCloseTo(light, 2);
  });

  it('never mixes one style into the next', () => {
    for (const level of levels) {
      const { contrast } = measure(level, FACADES.shuttered);
      expect(contrast).toBe(0);
    }
  });
});
