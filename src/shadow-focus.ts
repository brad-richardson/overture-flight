/** Where the sun's shadow map should be centred, in scene metres. */
export interface ShadowFocus {
  x: number;
  z: number;
}

/**
 * Centre the shadow map a little ahead of the plane, because the chase camera
 * looks forward and shadows behind it are never seen. Heading is in degrees.
 */
export function shadowFocusAhead(
  x: number,
  z: number,
  heading: number,
  lead: number
): ShadowFocus {
  const rad = (heading * Math.PI) / 180;
  return { x: x + Math.sin(rad) * lead, z: z - Math.cos(rad) * lead };
}

/** True once the plane has moved or turned enough to need a new shadow map. */
export function shadowNeedsRefresh(
  current: ShadowFocus | null,
  wanted: ShadowFocus,
  tolerance: number
): boolean {
  if (!current) return true;
  return Math.hypot(wanted.x - current.x, wanted.z - current.z) > tolerance;
}
