export type GraphicsQuality = 'low' | 'balanced' | 'high';

export interface Settings {
  /** Multiplier on pitch and roll rates, for keyboard and touch alike. */
  controlSensitivity: number;
  graphicsQuality: GraphicsQuality;
}

export interface GraphicsPreset {
  /** Upper bound on the render resolution multiplier. */
  maxPixelRatio: number;
  shadows: boolean;
  /** Load the outer ring of terrain beyond the tiles with buildings. */
  expandedTerrain: boolean;
}

export const CONTROL_SENSITIVITY = { MIN: 0.5, MAX: 2 } as const;

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  controlSensitivity: 1,
  graphicsQuality: 'balanced',
};

/** Automatic resolution scaling still applies on top of every preset. */
export const GRAPHICS_PRESETS: Readonly<Record<GraphicsQuality, GraphicsPreset>> = {
  low: { maxPixelRatio: 1, shadows: false, expandedTerrain: false },
  balanced: { maxPixelRatio: 1.5, shadows: true, expandedTerrain: true },
  high: { maxPixelRatio: 2, shadows: true, expandedTerrain: true },
};

const STORAGE_KEY = 'overture-flight:settings';

function isGraphicsQuality(value: unknown): value is GraphicsQuality {
  return typeof value === 'string' && Object.hasOwn(GRAPHICS_PRESETS, value);
}

/** Validate stored or entered settings, falling back per field. */
export function parseSettings(value: unknown): Settings {
  const settings: Settings = { ...DEFAULT_SETTINGS };
  if (value === null || typeof value !== 'object') return settings;

  const { controlSensitivity, graphicsQuality } = value as Partial<Record<keyof Settings, unknown>>;
  if (typeof controlSensitivity === 'number' && Number.isFinite(controlSensitivity)) {
    settings.controlSensitivity = Math.max(
      CONTROL_SENSITIVITY.MIN,
      Math.min(CONTROL_SENSITIVITY.MAX, controlSensitivity)
    );
  }
  if (isGraphicsQuality(graphicsQuality)) settings.graphicsQuality = graphicsQuality;
  return settings;
}

export function loadSettings(): Settings {
  try {
    return parseSettings(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_SETTINGS }; // Blocked or corrupt storage
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // The settings still apply to this session.
  }
}
