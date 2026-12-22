/** Input types that accept typed characters rather than acting like a button. */
const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'radio', 'range', 'reset', 'submit']);

/**
 * True when a key press belongs to the focused form control rather than the
 * plane: every key while typing or in a dropdown, only the arrows on a slider.
 */
export function isFormControlKey(target: EventTarget | null, code: string): boolean {
  const element = target as Partial<HTMLInputElement> | null;
  switch (element?.tagName) {
    case 'TEXTAREA':
    case 'SELECT':
      return true;
    case 'INPUT':
      if (element.type === 'range') return code.startsWith('Arrow');
      return !NON_TEXT_INPUT_TYPES.has(element.type ?? 'text');
    default:
      return false;
  }
}
