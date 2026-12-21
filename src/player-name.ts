import { MULTIPLAYER_LIMITS, sanitizePlayerName } from './multiplayer-protocol.js';

const STORAGE_KEY = 'overture-flight:player-name';

export function loadPlayerName(): string {
  try {
    return sanitizePlayerName(localStorage.getItem(STORAGE_KEY) ?? '');
  } catch {
    return ''; // Storage can be blocked; the player just starts unnamed.
  }
}

function savePlayerName(name: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, name);
  } catch {
    // The name still applies to this session.
  }
}

/** Bind the name field. The change is applied on Enter or when the field loses focus. */
export function initPlayerNameInput(
  initialName: string,
  onChange: (name: string) => void
): void {
  const input = document.getElementById('player-name-input') as HTMLInputElement | null;
  if (!input) return;

  let currentName = initialName;
  input.maxLength = MULTIPLAYER_LIMITS.MAX_NAME_LENGTH;
  input.value = currentName;

  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') input.value = currentName;
    // Leaving the field applies the name and hands the keyboard back to the plane.
    // Enter can also confirm an IME composition, which must not end editing.
    if ((event.key === 'Enter' && !event.isComposing) || event.key === 'Escape') input.blur();
  });
  input.addEventListener('blur', () => {
    const name = sanitizePlayerName(input.value);
    input.value = name;
    if (name === currentName) return;
    currentName = name;
    savePlayerName(name);
    onChange(name);
  });
}
