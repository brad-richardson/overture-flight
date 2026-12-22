/** How much a tile straight ahead is favoured over one the same distance behind, in tiles. */
const AHEAD_BONUS = 0.35;

/** Lower loads first: near tiles before far ones, tiles ahead before those behind. */
export function tileLoadScore(dx: number, dy: number, heading: number): number {
  const rad = (heading * Math.PI) / 180;
  const distance = Math.hypot(dx, dy);
  // Tile rows grow southward, so heading north is -y.
  const ahead = dx * Math.sin(rad) - dy * Math.cos(rad);
  return distance - ahead * AHEAD_BONUS;
}

export function orderTilesAhead<T extends { dx: number; dy: number }>(
  tiles: T[],
  heading: number
): T[] {
  return [...tiles].sort(
    (a, b) => tileLoadScore(a.dx, a.dy, heading) - tileLoadScore(b.dx, b.dy, heading)
  );
}
