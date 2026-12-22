/**
 * How roads are shown near the plane: all painted on the ground, bridges in 3D,
 * or streets raised off the ground too.
 *
 * Bridges need roads from neighboring tiles, so 'flat' also downloads less.
 */
export type RoadDetail = 'flat' | 'bridges' | 'raised';

const isRoadDetail = (value: string | null): value is RoadDetail =>
  value === 'flat' || value === 'bridges' || value === 'raised';

/** `?roads=` in the address wins over the quality setting. */
export function chooseRoadDetail(fromQuality: RoadDetail, urlValue: string | null): RoadDetail {
  return isRoadDetail(urlValue) ? urlValue : fromQuality;
}

const urlValue = typeof window === 'undefined'
  ? null
  : new URLSearchParams(window.location.search).get('roads');

let detail = chooseRoadDetail('raised', urlValue);

/**
 * Set the detail that the graphics quality asks for, for tiles that load from now on.
 * Returns true if loaded tiles don't fit in any more: a bridge can't end where the
 * next tile only has a painted one.
 */
export function setRoadDetail(fromQuality: RoadDetail): boolean {
  const had3dBridges = has3dBridges();
  detail = chooseRoadDetail(fromQuality, urlValue);
  return has3dBridges() !== had3dBridges;
}

export const has3dBridges = (): boolean => detail !== 'flat';
export const hasRaisedStreets = (): boolean => detail === 'raised';
