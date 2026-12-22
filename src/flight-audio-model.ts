import { FLIGHT } from './constants.js';

/** Target synth parameters for one moment of flight. */
export interface FlightSoundLevels {
  /** Propeller blade-pass frequency in Hz. */
  engineFrequency: number;
  /** Engine low-pass cutoff in Hz; opens up under load. */
  engineCutoff: number;
  engineGain: number;
  /** Wind band-pass centre in Hz. */
  windFrequency: number;
  windGain: number;
}

export interface AudioPreferences {
  /** Slider position from 0 to 1. */
  volume: number;
  muted: boolean;
}

export const DEFAULT_AUDIO_PREFERENCES: Readonly<AudioPreferences> = {
  volume: 0.7,
  muted: false,
};

/** Extra engine load heard while the pilot is actively moving the throttle. */
const THROTTLE_COMMAND_LOAD = 0.15;

/** Headroom so a crash at full volume and full speed stays below clipping. */
export const MAX_MASTER_GAIN = 0.8;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/**
 * Map flight state to sound. The physics has no separate throttle lever: the
 * throttle keys set the speed directly, so the speed range is the lever position
 * and the held key adds the immediate surge or drop.
 */
export function computeFlightSound(speed: number, throttleCommand: number): FlightSoundLevels {
  const lever = clamp01((speed - FLIGHT.MIN_SPEED) / (FLIGHT.MAX_SPEED - FLIGHT.MIN_SPEED));
  const load = clamp01(lever + Math.sign(throttleCommand) * THROTTLE_COMMAND_LOAD);
  const airspeed = clamp01(speed / FLIGHT.MAX_SPEED);

  return {
    engineFrequency: lerp(48, 108, load),
    engineCutoff: lerp(1_400, 3_000, load),
    engineGain: lerp(0.14, 0.34, load),
    windFrequency: lerp(300, 1_500, airspeed),
    // Dynamic pressure grows with the square of airspeed.
    windGain: 0.4 * airspeed * airspeed,
  };
}

/** Loudness is roughly logarithmic, so square the linear slider position. */
export function volumeToGain({ volume, muted }: AudioPreferences): number {
  if (muted) return 0;
  const level = clamp01(volume);
  return MAX_MASTER_GAIN * level * level;
}

/** Read stored preferences, falling back per field when they are missing or corrupt. */
export function parseAudioPreferences(stored: string | null): AudioPreferences {
  const preferences: AudioPreferences = { ...DEFAULT_AUDIO_PREFERENCES };
  if (!stored) return preferences;
  try {
    const value = JSON.parse(stored) as Partial<Record<keyof AudioPreferences, unknown>> | null;
    if (typeof value?.volume === 'number' && Number.isFinite(value.volume)) {
      preferences.volume = clamp01(value.volume);
    }
    if (typeof value?.muted === 'boolean') preferences.muted = value.muted;
  } catch {
    // Corrupt storage: keep the defaults.
  }
  return preferences;
}
