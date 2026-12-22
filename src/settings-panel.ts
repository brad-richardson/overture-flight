import {
  CONTROL_SENSITIVITY,
  DEFAULT_SETTINGS,
  parseSettings,
  saveSettings,
  type Settings,
} from './settings.js';

/**
 * Bind the settings dialog. Changes apply immediately and are saved locally,
 * except the part that `needsReload` reports, which gets a note and a button.
 */
export function initSettingsPanel(
  initial: Settings,
  onChange: (settings: Settings) => void,
  needsReload: (settings: Settings) => boolean
): void {
  const openButton = document.getElementById('settings-btn');
  const dialog = document.getElementById('settings-dialog') as HTMLDialogElement | null;
  const closeButton = document.getElementById('settings-close-btn');
  const resetButton = document.getElementById('settings-reset-btn');
  const sensitivity = document.getElementById('settings-sensitivity') as HTMLInputElement | null;
  const sensitivityValue = document.getElementById('settings-sensitivity-value');
  const graphics = document.getElementById('settings-graphics') as HTMLSelectElement | null;
  const reloadNote = document.getElementById('settings-reload');
  const reloadButton = document.getElementById('settings-reload-btn');
  if (!openButton || !dialog || !sensitivity || !sensitivityValue || !graphics) {
    console.warn('Settings elements not found');
    return;
  }

  sensitivity.min = String(CONTROL_SENSITIVITY.MIN * 100);
  sensitivity.max = String(CONTROL_SENSITIVITY.MAX * 100);

  const render = (settings: Settings): void => {
    const percent = Math.round(settings.controlSensitivity * 100);
    sensitivity.value = String(percent);
    sensitivityValue.textContent = `${percent}%`;
    graphics.value = settings.graphicsQuality;
    if (reloadNote) reloadNote.hidden = !needsReload(settings);
  };
  const apply = (settings: Settings): void => {
    saveSettings(settings);
    render(settings);
    onChange(settings);
  };
  const applyControls = (): void => apply(parseSettings({
    controlSensitivity: Number(sensitivity.value) / 100,
    graphicsQuality: graphics.value,
  }));

  sensitivity.addEventListener('input', applyControls);
  graphics.addEventListener('change', applyControls);
  resetButton?.addEventListener('click', () => apply({ ...DEFAULT_SETTINGS }));

  reloadButton?.addEventListener('click', () => window.location.reload());

  // A native modal dialog handles Escape, focus trapping, and focus return.
  openButton.addEventListener('click', () => dialog.showModal());
  closeButton?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close(); // Backdrop
  });

  render(initial);
}
