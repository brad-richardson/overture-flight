import { getGroundHeight } from './collision.js';
import type { PlaneState } from './plane.js';

let crashMessageTimeout: ReturnType<typeof setTimeout> | null = null;
let autopilotIndicator: HTMLDivElement | null = null;

/**
 * Update HUD display with current plane state
 */
export function updateHUD(planeState: PlaneState): void {
  // Speed (convert m/s to km/h)
  const speedKmh = Math.round(planeState.speed * 3.6);
  const speedEl = document.getElementById('speed-value');
  if (speedEl) {
    speedEl.textContent = `${speedKmh} km/h`;
  }

  // Altitude
  const altitude = Math.round(planeState.altitude);
  const altEl = document.getElementById('altitude-value');
  if (altEl) {
    altEl.textContent = `${altitude} m`;
  }

  // Ground level (terrain height)
  const groundHeight = Math.round(getGroundHeight(planeState.lng, planeState.lat));
  const groundEl = document.getElementById('ground-value');
  if (groundEl) {
    groundEl.textContent = `${groundHeight} m`;
  }

  // Heading
  const heading = Math.round(planeState.heading);
  const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const dirIndex = Math.round(heading / 45) % 8;
  const headingEl = document.getElementById('heading-value');
  if (headingEl) {
    headingEl.textContent = `${heading}° ${directions[dirIndex]}`;
  }
}

/**
 * Show crash message briefly
 */
export function showCrashMessage(): void {
  const msg = document.getElementById('crash-message');
  if (!msg) return;

  msg.style.display = 'block';

  if (crashMessageTimeout) {
    clearTimeout(crashMessageTimeout);
  }

  crashMessageTimeout = setTimeout(() => {
    msg.style.display = 'none';
  }, 1500);
}

const mentioned = new Set<string>();

/** Said once, or it would come back with every new tile. */
function showOnce(problem: string): void {
  if (mentioned.has(problem) || document.getElementById('reload-notice')) return;
  mentioned.add(problem);
  showReloadNotice(problem);
}

export const showNoBuildingsNotice = (): void => showOnce('The buildings can\'t load.');
export const showNoGroundNotice = (): void => showOnce('The ground can\'t load.');

export function showGraphicsLostNotice(): void {
  document.getElementById('reload-notice')?.remove();
  showReloadNotice('The graphics stopped working.');
}

/** Say that something stopped for good, which only loading the page again can fix. */
function showReloadNotice(problem: string): void {
  const notice = document.createElement('div');
  notice.id = 'reload-notice';
  notice.setAttribute('role', 'alert');
  notice.append(problem);

  const addButton = (label: string, action: () => void): void => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', action);
    notice.append(button);
  };
  addButton('Reload', () => location.reload());
  addButton('Close', () => notice.remove());
  document.body.append(notice);
}

/**
 * Initialize autopilot indicator
 */
function initAutopilotIndicator(): void {
  if (autopilotIndicator) return;

  autopilotIndicator = document.createElement('div');
  autopilotIndicator.id = 'autopilot-indicator';
  autopilotIndicator.style.cssText = `
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    background: rgba(34, 197, 94, 0.85);
    color: white;
    padding: 8px 16px;
    border-radius: 20px;
    font-size: 14px;
    font-weight: 500;
    z-index: 1000;
    display: none;
    pointer-events: none;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2);
  `;
  autopilotIndicator.textContent = '✈ AUTOPILOT';
  document.body.appendChild(autopilotIndicator);
}

/**
 * Update autopilot indicator visibility
 */
export function updateAutopilotIndicator(isActive: boolean): void {
  if (!autopilotIndicator) {
    initAutopilotIndicator();
  }
  if (autopilotIndicator) {
    autopilotIndicator.style.display = isActive ? 'block' : 'none';
  }
}
