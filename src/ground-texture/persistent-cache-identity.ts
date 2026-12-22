/**
 * Version of the rendered ground-texture pixels and their persisted encoding.
 *
 * Bump this whenever styling, layer composition, rendering, or encoding changes
 * can make an existing persisted ground texture visually stale.
 */
export const GROUND_TEXTURE_RENDER_VERSION = 6;

export interface GroundTextureCacheIdentity {
  baseSource: string;
  transportationSource: string;
  textureSize: number;
  roadFieldSize: number;
  includeNeighbors: boolean;
  includeTransportation: boolean;
  omitBridges: boolean;
  renderVersion: number;
}

/**
 * Build a deployment-stable namespace from only the inputs that affect the
 * rendered ground texture. The length prefix keeps source boundaries explicit.
 */
export function createGroundTextureCacheNamespace(
  identity: GroundTextureCacheIdentity
): string {
  const sourceIdentity = [
    `${identity.baseSource.length}:${identity.baseSource}`,
    `${identity.transportationSource.length}:${identity.transportationSource}`,
  ].join('|');

  return [
    `ground-render-${identity.renderVersion}`,
    `sources-${sourceIdentity}`,
    `size-${identity.textureSize}-${identity.roadFieldSize}`,
    `neighbors-${identity.includeNeighbors ? 1 : 0}`,
    `transportation-${identity.includeTransportation ? 1 : 0}`,
    `bridges-${identity.omitBridges ? 0 : 1}`,
  ].join(':');
}
