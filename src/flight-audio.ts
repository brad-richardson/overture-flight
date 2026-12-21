import {
  computeFlightSound,
  parseAudioPreferences,
  volumeToGain,
  type AudioPreferences,
} from './flight-audio-model.js';
import { isFormControlKey } from './keyboard-target.js';

const STORAGE_KEY = 'overture-flight:audio';
const UPDATE_INTERVAL_MS = 50; // 20 Hz - ramps below smooth out the steps
const RAMP_SECONDS = 0.08;
const MUTE_FADE_MS = 150;
const CRASH_SECONDS = 1.4;

// pointerdown/touchstart do not count as user activation for touch input, so
// listen for the release events as well as clicks and keys.
const GESTURE_EVENTS = ['pointerup', 'touchend', 'click', 'keydown'] as const;

/** Browser dependencies, replaceable in tests. */
export interface FlightAudioEnvironment {
  createContext: () => AudioContext;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  isHidden: () => boolean;
}

interface Synth {
  context: AudioContext;
  mix: AudioNode;
  master: GainNode;
  noise: AudioBuffer;
  engineOscillators: { oscillator: OscillatorNode; ratio: number }[];
  engineFilter: BiquadFilterNode;
  engineGain: GainNode;
  windFilter: BiquadFilterNode;
  windGain: GainNode;
}

function createNoiseBuffer(context: AudioContext, seconds: number): AudioBuffer {
  const length = Math.floor(context.sampleRate * seconds);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) samples[i] = Math.random() * 2 - 1;
  return buffer;
}

function buildSynth(context: AudioContext, masterGain: number): Synth {
  // The limiter keeps the crash from clipping on top of the engine. It sits
  // ahead of the master gain so it cannot flatten the volume control.
  const mix = context.createDynamicsCompressor();
  mix.threshold.value = -12;
  const master = context.createGain();
  master.gain.value = masterGain;
  mix.connect(master);
  master.connect(context.destination);

  // Engine: a blade-pass sawtooth over a sub-octave, muffled by a low-pass.
  const engineGain = context.createGain();
  engineGain.gain.value = 0;
  engineGain.connect(mix);
  const engineFilter = context.createBiquadFilter();
  engineFilter.type = 'lowpass';
  engineFilter.connect(engineGain);
  const engineOscillators = ([
    { type: 'sawtooth', ratio: 1, level: 0.6 },
    { type: 'sawtooth', ratio: 1.01, level: 0.3 }, // slow beating between cylinders
    { type: 'triangle', ratio: 0.5, level: 0.8 },
  ] as const).map(({ type, ratio, level }) => {
    const oscillator = context.createOscillator();
    oscillator.type = type;
    const voice = context.createGain();
    voice.gain.value = level;
    oscillator.connect(voice);
    voice.connect(engineFilter);
    oscillator.start();
    return { oscillator, ratio };
  });

  // Wind: looped noise through a band-pass that rises with airspeed.
  const noise = createNoiseBuffer(context, 2);
  const windSource = context.createBufferSource();
  windSource.buffer = noise;
  windSource.loop = true;
  const windFilter = context.createBiquadFilter();
  windFilter.type = 'bandpass';
  windFilter.Q.value = 0.6;
  const windGain = context.createGain();
  windGain.gain.value = 0;
  windSource.connect(windFilter);
  windFilter.connect(windGain);
  windGain.connect(mix);
  windSource.start();

  return {
    context, mix, master, noise, engineOscillators, engineFilter, engineGain, windFilter, windGain,
  };
}

/**
 * Synthesised flight sound. Nothing is created until a user gesture, and the
 * audio context is suspended whenever the tab is hidden or sound is muted.
 */
export class FlightAudio {
  private preferences: AudioPreferences;
  private synth: Synth | null = null;
  private unavailable = false;
  private lastUpdateTime = Number.NEGATIVE_INFINITY;
  private muteTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly environment: FlightAudioEnvironment) {
    let stored: string | null = null;
    try {
      stored = environment.storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      // Storage can be blocked; sound still works with defaults.
    }
    this.preferences = parseAudioPreferences(stored);
  }

  getPreferences(): AudioPreferences {
    return { ...this.preferences };
  }

  /** Call from a user gesture; browsers refuse to start audio otherwise. */
  handleGesture(): void {
    if (this.preferences.muted || this.environment.isHidden()) return;
    if (!this.synth && !this.unavailable) {
      try {
        this.synth = buildSynth(
          this.environment.createContext(),
          volumeToGain(this.preferences)
        );
      } catch (error) {
        this.unavailable = true;
        console.warn('Sound is unavailable:', error);
        return;
      }
    }
    this.syncPlayback();
  }

  handleVisibilityChange(): void {
    this.syncPlayback();
  }

  setPreferences(change: Partial<AudioPreferences>): void {
    this.preferences = parseAudioPreferences(
      JSON.stringify({ ...this.preferences, ...change })
    );
    try {
      this.environment.storage?.setItem(STORAGE_KEY, JSON.stringify(this.preferences));
    } catch {
      // Not persisted; the setting still applies to this session.
    }

    if (this.synth) {
      const { master, context } = this.synth;
      this.ramp(master.gain, volumeToGain(this.preferences), context.currentTime);
    }
    if (this.muteTimer !== null) clearTimeout(this.muteTimer);
    this.muteTimer = null;
    if (this.preferences.muted) {
      // Fade first so suspending does not click.
      this.muteTimer = setTimeout(() => this.syncPlayback(), MUTE_FADE_MS);
    } else {
      this.syncPlayback();
    }
  }

  /** Follow the plane. Safe to call every frame. */
  update(speed: number, throttleCommand: number, now: number): void {
    if (!this.synth || now - this.lastUpdateTime < UPDATE_INTERVAL_MS) return;
    this.lastUpdateTime = now;

    const { context, engineOscillators, engineFilter, engineGain, windFilter, windGain } = this.synth;
    const levels = computeFlightSound(speed, throttleCommand);
    const time = context.currentTime;
    for (const { oscillator, ratio } of engineOscillators) {
      this.ramp(oscillator.frequency, levels.engineFrequency * ratio, time);
    }
    this.ramp(engineFilter.frequency, levels.engineCutoff, time);
    this.ramp(engineGain.gain, levels.engineGain, time);
    this.ramp(windFilter.frequency, levels.windFrequency, time);
    this.ramp(windGain.gain, levels.windGain, time);
  }

  /** Play the crash and cut the engine until the next update after respawn. */
  crash(): void {
    if (!this.synth || this.synth.context.state !== 'running') return;
    const { context, mix, noise, engineGain, windGain } = this.synth;
    const start = context.currentTime;
    const end = start + CRASH_SECONDS;
    this.ramp(engineGain.gain, 0, start);
    this.ramp(windGain.gain, 0, start);

    // Debris: noise that darkens as it dies away.
    const debris = context.createBufferSource();
    debris.buffer = noise;
    const debrisFilter = context.createBiquadFilter();
    debrisFilter.type = 'lowpass';
    debrisFilter.frequency.setValueAtTime(3_500, start);
    debrisFilter.frequency.exponentialRampToValueAtTime(120, end);
    const debrisGain = context.createGain();
    debrisGain.gain.setValueAtTime(0.5, start);
    debrisGain.gain.exponentialRampToValueAtTime(0.001, end);
    debris.connect(debrisFilter);
    debrisFilter.connect(debrisGain);
    debrisGain.connect(mix);
    debris.start(start);
    debris.stop(end);

    // Impact: a falling low thump.
    const impact = context.createOscillator();
    impact.frequency.setValueAtTime(130, start);
    impact.frequency.exponentialRampToValueAtTime(32, start + 0.4);
    const impactGain = context.createGain();
    impactGain.gain.setValueAtTime(0.5, start);
    impactGain.gain.exponentialRampToValueAtTime(0.001, start + 0.6);
    impact.connect(impactGain);
    impactGain.connect(mix);
    impact.start(start);
    impact.stop(start + 0.6);

    debris.onended = () => {
      for (const node of [debris, debrisFilter, debrisGain, impact, impactGain]) node.disconnect();
    };
  }

  private ramp(param: AudioParam, target: number, time: number): void {
    param.setTargetAtTime(target, time, RAMP_SECONDS);
  }

  /** Run the context only while the pilot can and wants to hear it. */
  private syncPlayback(): void {
    if (!this.synth) return;
    const { context } = this.synth;
    if (context.state === 'closed') return;
    const transition = this.preferences.muted || this.environment.isHidden()
      ? context.suspend()
      : context.resume();
    transition.catch(error => console.warn('Failed to change sound playback:', error));
  }
}

let flightAudio: FlightAudio | null = null;

function initSoundControls(audio: FlightAudio): void {
  const button = document.getElementById('sound-btn');
  const slider = document.getElementById('sound-volume') as HTMLInputElement | null;
  if (!button || !slider) return;

  const renderControls = (): void => {
    const { volume, muted } = audio.getPreferences();
    const label = muted ? 'Unmute sound (M)' : 'Mute sound (M)';
    button.classList.toggle('muted', muted);
    button.title = label;
    button.setAttribute('aria-label', label);
    slider.value = String(Math.round(volume * 100));
  };
  const toggleMute = (): void => {
    const { volume, muted } = audio.getPreferences();
    // Unmuting at zero would look broken, so return to an audible level.
    audio.setPreferences({ muted: !muted, ...(muted && volume === 0 ? { volume: 0.5 } : {}) });
    audio.handleGesture();
    renderControls();
  };

  button.addEventListener('click', toggleMute);
  document.addEventListener('keydown', event => {
    if (event.code !== 'KeyM' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isFormControlKey(event.target, event.code)) return;
    toggleMute();
  });
  slider.addEventListener('input', () => {
    const volume = Number(slider.value) / 100;
    audio.setPreferences({ volume, muted: volume === 0 });
    audio.handleGesture();
    renderControls();
  });
  // Hand the arrow keys back to the plane after a drag.
  slider.addEventListener('pointerup', () => slider.blur());
  renderControls();
}

/** Bind sound to the page. No audio is created until the first gesture. */
export function initFlightAudio(): void {
  if (flightAudio) return;
  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    // Accessing storage throws when cookies are blocked.
  }
  const audio = new FlightAudio({
    createContext: () => new AudioContext(),
    storage,
    isHidden: () => document.hidden,
  });
  flightAudio = audio;

  for (const type of GESTURE_EVENTS) {
    window.addEventListener(type, () => audio.handleGesture(), { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', () => audio.handleVisibilityChange());
  initSoundControls(audio);
}

/** Follow the plane's speed and throttle (call each frame). */
export function updateFlightAudio(speed: number, throttleCommand: number, now: number): void {
  flightAudio?.update(speed, throttleCommand, now);
}

export function playCrashSound(): void {
  flightAudio?.crash();
}
