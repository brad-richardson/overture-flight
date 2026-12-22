import { describe, expect, it } from 'vitest';
import { isFormControlKey } from '../src/keyboard-target.js';

function element(tagName: string, type?: string): EventTarget {
  return { tagName, type } as unknown as EventTarget;
}

describe('form control key ownership', () => {
  it('leaves keys to the plane when nothing editable is focused', () => {
    expect(isFormControlKey(null, 'KeyW')).toBe(false);
    expect(isFormControlKey(element('BODY'), 'KeyW')).toBe(false);
    expect(isFormControlKey(element('BUTTON'), 'ArrowUp')).toBe(false);
    expect(isFormControlKey(element('INPUT', 'checkbox'), 'KeyW')).toBe(false);
  });

  it('keeps every key in text fields and dropdowns', () => {
    for (const target of [element('INPUT', 'text'), element('TEXTAREA'), element('SELECT')]) {
      expect(isFormControlKey(target, 'KeyW')).toBe(true);
      expect(isFormControlKey(target, 'ShiftLeft')).toBe(true);
    }
  });

  it('keeps only the arrow keys on sliders', () => {
    expect(isFormControlKey(element('INPUT', 'range'), 'ArrowLeft')).toBe(true);
    expect(isFormControlKey(element('INPUT', 'range'), 'KeyA')).toBe(false);
  });
});
