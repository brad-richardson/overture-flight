/**
 * The "Loading…" note. It is part of index.html, so that it is there before
 * any code has loaded, and goes once there is something to look at.
 */

/** Longest wait for the ground once the plane is on screen, in ms */
const MAX_WAIT = 5000;

const missing = new Set(['picture', 'ground']);

export function hideLoadingNotice(): void {
  document.getElementById('loading-notice')?.remove();
}

function arrived(part: string): void {
  if (missing.delete(part) && missing.size === 0) hideLoadingNotice();
}

/** The first picture has been drawn. */
export function onFirstPicture(): void {
  arrived('picture');
  if (missing.size > 0) setTimeout(hideLoadingNotice, MAX_WAIT);
}

/** A tile of ground has been put in place. */
export function onGroundLoaded(): void {
  arrived('ground');
}
