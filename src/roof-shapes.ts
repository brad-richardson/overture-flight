/**
 * Roof shapes from a building footprint.
 *
 * A footprint is measured in its own axes: `u` runs along the ridge and `v`
 * across it, both from the middle of its bounding box. Each roof shape is a set
 * of flat faces, each covering a convex region of that box. Clipping the
 * footprint to every region gives the roof, and cutting each wall where it
 * crosses a region edge gives wall tops that meet the roof exactly, which is
 * what closes gable ends.
 *
 * NOTE: used by workers, so this must not import Three.js.
 */

export interface Point {
  x: number;
  z: number;
}

export type RoofShape =
  | 'flat'
  | 'gabled'
  | 'hipped'
  | 'pyramidal'
  | 'skillion'
  | 'saltbox'
  | 'gambrel'
  | 'mansard'
  | 'round'
  | 'dome'
  | 'onion';

/** A bounding box turned to fit the footprint, with its half sizes. */
export interface FootprintBox {
  cx: number;
  cz: number;
  /** Unit vector along `u`. */
  ux: number;
  uz: number;
  halfU: number;
  halfV: number;
  /** Footprint area divided by box area: 1 for a perfect rectangle. */
  fill: number;
}

/** Points where a*u + b*v + c >= 0. */
interface HalfPlane {
  a: number;
  b: number;
  c: number;
}

/** Relative height a*u + b*v + c, from 0 at the eaves to 1 at the top. */
interface RoofFace {
  within: HalfPlane[];
  a: number;
  b: number;
  c: number;
}

const OVERTURE_SHAPES: Readonly<Record<string, RoofShape>> = {
  flat: 'flat',
  gabled: 'gabled',
  hipped: 'hipped',
  half_hipped: 'hipped',
  pyramidal: 'pyramidal',
  skillion: 'skillion',
  saltbox: 'saltbox',
  gambrel: 'gambrel',
  mansard: 'mansard',
  round: 'round',
  dome: 'dome',
  onion: 'onion',
};

export function parseRoofShape(value: unknown): RoofShape | null {
  return typeof value === 'string' ? OVERTURE_SHAPES[value] ?? null : null;
}

export function signedArea(points: readonly Point[]): number {
  let doubled = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    doubled += points[j].x * points[i].z - points[i].x * points[j].z;
  }
  return doubled / 2;
}

/** Tightest box over the footprint's own edge directions, `u` along its long side. */
export function fitFootprintBox(points: readonly Point[]): FootprintBox {
  // Only long edges matter for direction; this also bounds the work on round shapes.
  const edges = points
    .map((p, i) => {
      const q = points[(i + 1) % points.length];
      return { dx: q.x - p.x, dz: q.z - p.z, length: Math.hypot(q.x - p.x, q.z - p.z) };
    })
    .filter(edge => edge.length > 0.01)
    .sort((a, b) => b.length - a.length)
    .slice(0, 8);

  let best: FootprintBox | null = null;
  let bestArea = Infinity;
  for (const edge of edges) {
    const ux = edge.dx / edge.length;
    const uz = edge.dz / edge.length;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of points) {
      const u = p.x * ux + p.z * uz;
      const v = -p.x * uz + p.z * ux;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area >= bestArea * 0.999) continue;
    bestArea = area;
    const midU = (minU + maxU) / 2;
    const midV = (minV + maxV) / 2;
    const longU = maxU - minU >= maxV - minV;
    best = {
      cx: midU * ux - midV * uz,
      cz: midU * uz + midV * ux,
      ux: longU ? ux : -uz,
      uz: longU ? uz : ux,
      halfU: (longU ? maxU - minU : maxV - minV) / 2,
      halfV: (longU ? maxV - minV : maxU - minU) / 2,
      fill: 0,
    };
  }
  if (!best) return { cx: 0, cz: 0, ux: 1, uz: 0, halfU: 0, halfV: 0, fill: 0 };
  best.fill = bestArea > 0 ? Math.abs(signedArea(points)) / bestArea : 0;
  return best;
}

/** Turn the box so `u` runs the other way, for ridges that cross the long side. */
export function turnBox(box: FootprintBox): FootprintBox {
  return { ...box, ux: -box.uz, uz: box.ux, halfU: box.halfV, halfV: box.halfU };
}

/** Faces for strips running along the ridge, from heights at positions across it. */
function strips(profile: ReadonlyArray<readonly [number, number]>): RoofFace[] {
  const faces: RoofFace[] = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const [v0, h0] = profile[i];
    const [v1, h1] = profile[i + 1];
    const slope = (h1 - h0) / (v1 - v0);
    const within: HalfPlane[] = [];
    if (i > 0) within.push({ a: 0, b: 1, c: -v0 });
    if (i < profile.length - 2) within.push({ a: 0, b: -1, c: v1 });
    faces.push({ within, a: 0, b: slope, c: h0 - slope * v0 });
  }
  return faces;
}

/**
 * Faces rising from all four sides of the box. `runU` and `runV` are how far in
 * from the ends and sides each face reaches full height.
 */
function fourSided(halfU: number, halfV: number, runU: number, runV: number): RoofFace[] {
  const sides = [
    { a: 0, b: -1 / runV, c: halfV / runV },
    { a: 0, b: 1 / runV, c: halfV / runV },
    { a: -1 / runU, b: 0, c: halfU / runU },
    { a: 1 / runU, b: 0, c: halfU / runU },
  ];
  // Each face owns the points where it is the lowest of the four, and below the top.
  const faces: RoofFace[] = sides.map((side, i) => ({
    ...side,
    within: sides
      .filter((_, j) => j !== i)
      .map(other => ({ a: other.a - side.a, b: other.b - side.b, c: other.c - side.c })),
  }));
  if (runV < halfV * 0.999 && runU < halfU * 0.999) {
    for (const face of faces) face.within.push({ a: -face.a, b: -face.b, c: 1 - face.c });
    faces.push({
      a: 0,
      b: 0,
      c: 1,
      within: sides.map(side => ({ a: side.a, b: side.b, c: side.c - 1 })),
    });
  }
  return faces;
}

function facesFor(shape: RoofShape, halfU: number, halfV: number, reversed: boolean): RoofFace[] {
  const flip = reversed ? -1 : 1;
  switch (shape) {
    case 'gabled':
      return strips([[-halfV, 0], [0, 1], [halfV, 0]]);
    case 'saltbox': {
      const ridge = 0.35 * halfV * flip;
      return strips([[-halfV, 0], [ridge, 1], [halfV, 0]]);
    }
    case 'gambrel':
      return strips([[-halfV, 0], [-0.6 * halfV, 0.65], [0, 1], [0.6 * halfV, 0.65], [halfV, 0]]);
    case 'round': {
      const profile: [number, number][] = [];
      for (let i = 0; i <= 6; i++) {
        const angle = Math.PI * (1 - i / 6);
        profile.push([Math.cos(angle) * halfV, Math.sin(angle)]);
      }
      profile[0][1] = 0;
      profile[6][1] = 0;
      return strips(profile);
    }
    case 'skillion':
      return [{ within: [], a: 0, b: (0.5 / halfV) * flip, c: 0.5 }];
    case 'hipped':
      return fourSided(halfU, halfV, halfV, halfV);
    case 'mansard': {
      const run = Math.min(halfV * 0.3, 2.5);
      return fourSided(halfU, halfV, run, run);
    }
    default:
      return [];
  }
}

function clip(points: readonly Point[], plane: HalfPlane): Point[] {
  const out: Point[] = [];
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const from = points[j];
    const to = points[i];
    const df = plane.a * from.x + plane.b * from.z + plane.c;
    const dt = plane.a * to.x + plane.b * to.z + plane.c;
    if (df >= 0 !== dt >= 0) {
      const t = df / (df - dt);
      out.push({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t });
    }
    if (dt >= 0) out.push(to);
  }
  return out;
}

export interface RoofPatch {
  /** Outline in scene coordinates. */
  points: Point[];
  /** Height above the eaves at each point, in meters. */
  heights: number[];
  /** Upward unit normal. */
  normal: [number, number, number];
  /** Direction up the slope in plan, or null when level. */
  upslope: Point | null;
}

export interface PitchedRoof {
  patches: RoofPatch[];
  /** Height above the eaves anywhere on the footprint, in meters. */
  heightAt(point: Point): number;
  /** Fractions along a wall where its top changes slope, between 0 and 1. */
  breaksAlong(from: Point, to: Point): number[];
}

/** Build a pitched roof, or null for shapes that don't use flat faces. */
export function buildPitchedRoof(
  footprint: readonly Point[],
  box: FootprintBox,
  shape: RoofShape,
  roofHeight: number,
  reversed = false
): PitchedRoof | null {
  if (box.halfU < 0.1 || box.halfV < 0.1) return null;
  const faces = facesFor(shape, box.halfU, box.halfV, reversed);
  if (faces.length === 0) return null;

  // Local coordinates reuse Point: x holds u, z holds v.
  const toLocal = (p: Point): Point => ({
    x: (p.x - box.cx) * box.ux + (p.z - box.cz) * box.uz,
    z: -(p.x - box.cx) * box.uz + (p.z - box.cz) * box.ux,
  });
  const toScene = (p: Point): Point => ({
    x: box.cx + p.x * box.ux - p.z * box.uz,
    z: box.cz + p.x * box.uz + p.z * box.ux,
  });
  const localHeight = (p: Point): number => {
    let best = faces[0];
    let bestSlack = -Infinity;
    for (const face of faces) {
      let slack = Infinity;
      for (const h of face.within) slack = Math.min(slack, h.a * p.x + h.b * p.z + h.c);
      if (slack > bestSlack) {
        bestSlack = slack;
        best = face;
      }
    }
    return Math.max(0, best.a * p.x + best.b * p.z + best.c) * roofHeight;
  };

  const local = footprint.map(toLocal);
  const patches: RoofPatch[] = [];
  for (const face of faces) {
    let points: Point[] = local;
    for (const plane of face.within) {
      points = clip(points, plane);
      if (points.length < 3) break;
    }
    if (points.length < 3 || Math.abs(signedArea(points)) < 0.05) continue;

    const slopeU = face.a * roofHeight;
    const slopeV = face.b * roofHeight;
    const slopeX = slopeU * box.ux - slopeV * box.uz;
    const slopeZ = slopeU * box.uz + slopeV * box.ux;
    const slope = Math.hypot(slopeX, slopeZ);
    const scale = 1 / Math.hypot(slope, 1);
    patches.push({
      points: points.map(toScene),
      heights: points.map(p => Math.max(0, face.a * p.x + face.b * p.z + face.c) * roofHeight),
      normal: [-slopeX * scale, scale, -slopeZ * scale],
      upslope: slope > 1e-4 ? { x: slopeX / slope, z: slopeZ / slope } : null,
    });
  }
  if (patches.length === 0) return null;

  return {
    patches,
    heightAt: point => localHeight(toLocal(point)),
    breaksAlong: (from, to) => {
      const a = toLocal(from);
      const b = toLocal(to);
      const breaks: number[] = [];
      for (const face of faces) {
        for (const plane of face.within) {
          const da = plane.a * a.x + plane.b * a.z + plane.c;
          const db = plane.a * b.x + plane.b * b.z + plane.c;
          if (da > 0 === db > 0) continue;
          const t = da / (da - db);
          if (t > 0.001 && t < 0.999) breaks.push(t);
        }
      }
      breaks.sort((x, y) => x - y);
      return breaks.filter((t, i) => {
        if (i > 0 && t - breaks[i - 1] < 0.001) return false;
        // Region edges also cross where another face is lower; those aren't bends.
        const at = (s: number): number =>
          localHeight({ x: a.x + (b.x - a.x) * s, z: a.z + (b.z - a.z) * s });
        const step = 0.0005;
        return Math.abs(at(t - step) + at(t + step) - 2 * at(t)) > 1e-5 * roofHeight;
      });
    },
  };
}

/**
 * Roofs that rise to a point over the middle, whatever the footprint. Each step
 * says how far the footprint has shrunk and how high it has risen, both 0 to 1.
 */
export function radialProfile(shape: RoofShape): ReadonlyArray<readonly [number, number]> | null {
  switch (shape) {
    case 'pyramidal':
      return [[1, 0], [0, 1]];
    case 'onion':
      return [[1, 0], [1.12, 0.16], [1.02, 0.34], [0.62, 0.55], [0.22, 0.74], [0, 1]];
    case 'dome': {
      const steps: [number, number][] = [];
      for (let i = 0; i <= 5; i++) {
        const angle = (i / 5) * (Math.PI / 2);
        steps.push([i === 5 ? 0 : Math.cos(angle), Math.sin(angle)]);
      }
      return steps;
    }
    default:
      return null;
  }
}
