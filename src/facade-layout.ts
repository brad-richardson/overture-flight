/**
 * Layout of the shared facade texture.
 *
 * Every building uses one texture, so a tile of buildings stays one draw call.
 * It is a grid of cells: one window bay wide, one floor tall. Bays repeat
 * sideways without limit. Floors can't repeat, so each facade style owns a few
 * rows, and taller walls are cut into pieces that each start at the style's
 * first row.
 *
 * NOTE: used by workers, so this must not import Three.js.
 */

export const FACADE_CELL = 32; // pixels
export const FACADE_BAYS = 32;
export const FACADE_ROWS = 64;
export const FACADE_WIDTH = FACADE_CELL * FACADE_BAYS;
export const FACADE_HEIGHT = FACADE_CELL * FACADE_ROWS;

export interface FacadeStyle {
  /** First row, counted from the bottom of the texture. */
  row: number;
  /** How many floors the style has. */
  floors: number;
  /** Typical width of one bay and height of one floor, in meters. */
  bay: number;
  floor: number;
}

export const FACADES = {
  plain: { row: 0, floors: 2, bay: 3.2, floor: 3.2 },
  storefront: { row: 3, floors: 1, bay: 4.5, floor: 4.2 },
  industrial: { row: 5, floors: 2, bay: 4, floor: 4.5 },
  roofTile: { row: 8, floors: 8, bay: 3.2, floor: 3.2 },
  masonry: { row: 16, floors: 8, bay: 3, floor: 3.2 },
  shuttered: { row: 24, floors: 8, bay: 3.1, floor: 3.4 },
  ribbon: { row: 32, floors: 8, bay: 3.6, floor: 3.7 },
  glass: { row: 40, floors: 8, bay: 3, floor: 3.8 },
  arched: { row: 48, floors: 4, bay: 3.8, floor: 4.6 },
  /** Flat roofs. Always stretched over the whole roof, so `floor` is unused. */
  flatRoof: { row: 52, floors: 4, bay: 5, floor: 5 },
  piers: { row: 56, floors: 8, bay: 3, floor: 3.6 },
} as const satisfies Record<string, FacadeStyle>;

export type FacadeName = keyof typeof FACADES;

/** Keeps linear filtering from reaching into the row above or below. */
const INSET = 0.5 / FACADE_HEIGHT;

/** Texture V of a height within a style, given in floors from its first row. */
export function facadeV(style: FacadeStyle, floors: number): number {
  const v = (style.row + floors) / FACADE_ROWS;
  const bottom = style.row / FACADE_ROWS + INSET;
  const top = (style.row + style.floors) / FACADE_ROWS - INSET;
  return Math.min(top, Math.max(bottom, v));
}

/** Whole window bays that fit a wall, so no window is ever cut in half. */
export function wallBays(length: number, style: FacadeStyle): number {
  return Math.max(1, Math.round(length / style.bay));
}

/** Whole floors that fit a wall. */
export function wallFloors(height: number, style: FacadeStyle): number {
  return Math.max(1, Math.round(height / style.floor));
}

/** Texture U of a position along a wall, given in bays. */
export function facadeU(bays: number): number {
  return bays / FACADE_BAYS;
}
