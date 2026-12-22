import {
  computeFlightSound,
  DEFAULT_AUDIO_PREFERENCES,
  parseAudioPreferences,
  volumeToGain,
  type AudioPreferences,
} from './flight-audio-model.js';
import { isFormControlKey } from './keyboard-target.js';

// v2: early previews could save "muted" when a tap was meant to start sound.
const STORAGE_KEY = 'overture-flight:audio-v2';
const UPDATE_INTERVAL_MS = 50; // 20 Hz - ramps below smooth out the steps
const RAMP_SECONDS = 0.08;
const MUTE_FADE_MS = 150;
const CRASH_SECONDS = 1.4;

// pointerdown/touchstart do not count as user activation for touch input, so
// listen for the release events as well as clicks and keys. iOS Safari ignores
// the release of a long hold too, so steering alone may never start sound: the
// sound button has to show that and offer a tap that will.
const GESTURE_EVENTS = ['pointerup', 'touchend', 'click', 'keydown'] as const;

/** Browser dependencies, replaceable in tests. */
export interface FlightAudioEnvironment {
  createContext: () => AudioContext;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  isHidden: () => boolean;
}

/** What the pilot actually hears, as opposed to the saved preference. */
export type FlightAudioStatus = 'playing' | 'muted' | 'blocked' | 'unavailable';

interface Synth {
  context: AudioContext;
  mix: AudioNode;
  master: GainNode;
  noise: AudioBuffer;
  /** Every oscillator that follows engine speed, as a multiple of blade-pass. */
  engineOscillators: { oscillator: OscillatorNode; ratio: number }[];
  engineFilter: BiquadFilterNode;
  engineGain: GainNode;
  windFilter: BiquadFilterNode;
  windGain: GainNode;
}

function createNoiseBuffer(context: BaseAudioContext, seconds: number): AudioBuffer {
  const length = Math.floor(context.sampleRate * seconds);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) samples[i] = Math.random() * 2 - 1;
  return buffer;
}

/**
 * One engine cycle (two blade passes). Strong upper harmonics keep the pitch
 * audible on phone speakers, which play almost nothing below 400 Hz; the ear
 * fills in the missing fundamental. The weaker half orders are the uneven
 * firing between cylinders.
 */
function createEngineWave(context: BaseAudioContext): PeriodicWave {
  const partials = 128;
  const real = new Float32Array(partials + 1);
  const imag = new Float32Array(partials + 1);
  for (let k = 1; k <= partials; k++) {
    const order = k / 2;
    const level = (k % 2 === 0 ? 1 : 0.3) / Math.sqrt(order);
    // A little quadratic phase softens the pulse without smearing it into a chirp.
    const phase = 0.004 * k * k;
    real[k] = level * Math.cos(phase);
    imag[k] = level * Math.sin(phase);
  }
  return context.createPeriodicWave(real, imag);
}

function createSaturationCurve(drive: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1_025);
  for (let i = 0; i < curve.length; i++) {
    curve[i] = Math.tanh(drive * (i / 512 - 1)) / Math.tanh(drive);
  }
  return curve;
}

function createFilter(
  context: BaseAudioContext,
  type: BiquadFilterType,
  frequency: number,
  q: number,
  gain = 0
): BiquadFilterNode {
  const filter = context.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  filter.Q.value = q;
  filter.gain.value = gain;
  return filter;
}

function createGain(context: BaseAudioContext, value: number): GainNode {
  const gain = context.createGain();
  gain.gain.value = value;
  return gain;
}

function connectChain(...nodes: AudioNode[]): void {
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
}

function buildSynth(context: AudioContext, masterGain: number): Synth {
  // The limiter keeps the crash from clipping on top of the engine. It sits
  // ahead of the master gain so it cannot flatten the volume control.
  const mix = context.createDynamicsCompressor();
  mix.threshold.value = -12;
  mix.knee.value = 6;
  const master = createGain(context, masterGain);
  connectChain(mix, master, context.destination);

  const noise = createNoiseBuffer(context, 2);
  const noiseSource = context.createBufferSource();
  noiseSource.buffer = noise;
  noiseSource.loop = true;
  noiseSource.start();

  const engineOscillators: Synth['engineOscillators'] = [];
  const addOscillator = (ratio: number, wave: PeriodicWave | null): OscillatorNode => {
    const oscillator = context.createOscillator();
    if (wave) oscillator.setPeriodicWave(wave);
    oscillator.start();
    engineOscillators.push({ oscillator, ratio });
    return oscillator;
  };

  // Engine: two slightly detuned exhaust pulses ring fixed airframe resonances,
  // then saturate together, which fills in the gaps between pulses. A
  // throttle-controlled low-pass takes the edge off.
  const engineGain = createGain(context, 0);
  const engineFilter = createFilter(context, 'lowpass', 1_400, 0.5);
  const saturation = context.createWaveShaper();
  saturation.curve = createSaturationCurve(5);
  const exhaust = createFilter(context, 'highpass', 90, 0.7);
  connectChain(
    exhaust,
    createFilter(context, 'peaking', 520, 1, 6),
    createFilter(context, 'peaking', 1_250, 1.2, 5),
    saturation,
    engineFilter,
    engineGain,
    mix
  );
  const wave = createEngineWave(context);
  // Slow pitch wander, in cents, so a steady cruise does not become a flat drone.
  const wander = createGain(context, 7);
  const wanderSource = context.createOscillator();
  wanderSource.frequency.value = 0.6;
  wanderSource.start();
  wanderSource.connect(wander);
  for (const [ratio, level] of [[0.5, 0.65], [0.5035, 0.25]]) {
    const oscillator = addOscillator(ratio, wave);
    wander.connect(oscillator.detune);
    connectChain(oscillator, createGain(context, level), exhaust);
  }

  // Propeller: air noise chopped once per blade pass.
  const propChop = createGain(context, 0.35);
  const chopDepth = createGain(context, 0.35);
  addOscillator(1, null).connect(chopDepth);
  chopDepth.connect(propChop.gain);
  connectChain(noiseSource, createFilter(context, 'bandpass', 1_000, 0.6), propChop, engineFilter);

  // Wind: noise through a band-pass that rises with airspeed.
  const windFilter = createFilter(context, 'bandpass', 300, 0.6);
  const windGain = createGain(context, 0);
  connectChain(noiseSource, windFilter, windGain, mix);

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
  private readonly rampTargets = new Map<AudioParam, number>();

  /** Called whenever getStatus() may have changed. */
  onStatusChange: () => void = () => {};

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

  /** The browser can refuse, pause, or interrupt sound, so report what it does. */
  getStatus(): FlightAudioStatus {
    if (this.preferences.muted) return 'muted';
    if (this.unavailable) return 'unavailable';
    return this.synth?.context.state === 'running' ? 'playing' : 'blocked';
  }

  /** Sound button: start sound if it is wanted but not playing, otherwise mute. */
  toggle(): void {
    const { volume, muted } = this.preferences;
    if (muted) {
      // Unmuting at zero would look broken, so return to an audible level.
      this.setPreferences({
        muted: false,
        volume: volume === 0 ? DEFAULT_AUDIO_PREFERENCES.volume : volume,
      });
    } else if (this.getStatus() === 'playing') {
      this.setPreferences({ muted: true });
    }
    this.handleGesture();
  }

  /** Call from a user gesture; browsers refuse to start audio otherwise. */
  handleGesture(): void {
    if (this.preferences.muted || this.environment.isHidden()) return;
    if (!this.synth && !this.unavailable) {
      try {
        const context = this.environment.createContext();
        this.synth = buildSynth(context, volumeToGain(this.preferences));
        context.addEventListener('statechange', () => this.onStatusChange());
      } catch (error) {
        this.unavailable = true;
        this.onStatusChange();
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
    this.onStatusChange();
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
    debrisGain.gain.setValueAtTime(2.4, start);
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
    impactGain.gain.setValueAtTime(0.7, start);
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
    // Steady flight repeats the same targets; do not grow the timeline forever.
    if (this.rampTargets.get(param) === target) return;
    this.rampTargets.set(param, target);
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

/** True for gestures the sound toggle handles itself, so they do not count twice. */
export function isSoundToggleEvent(
  event: Pick<Event, 'type' | 'target'> & { code?: string }
): boolean {
  if (event.type === 'keydown') return event.code === 'KeyM';
  const target = event.target as Partial<Element> | null;
  return Boolean(target?.closest?.('#sound-btn'));
}

const BUTTON_LABELS: Record<FlightAudioStatus, string> = {
  playing: 'Mute sound (M)',
  muted: 'Unmute sound (M)',
  blocked: 'Turn on sound (M)',
  unavailable: 'Sound is unavailable',
};

function initSoundControls(audio: FlightAudio): void {
  const button = document.getElementById('sound-btn');
  const slider = document.getElementById('sound-volume') as HTMLInputElement | null;
  if (!button || !slider) return;

  const renderControls = (): void => {
    const status = audio.getStatus();
    button.dataset.status = status;
    button.title = BUTTON_LABELS[status];
    button.setAttribute('aria-label', BUTTON_LABELS[status]);
    slider.value = String(Math.round(audio.getPreferences().volume * 100));
  };

  button.addEventListener('click', () => audio.toggle());
  document.addEventListener('keydown', event => {
    if (event.code !== 'KeyM' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isFormControlKey(event.target, event.code)) return;
    audio.toggle();
  });
  slider.addEventListener('input', () => {
    const volume = Number(slider.value) / 100;
    audio.setPreferences({ volume, muted: volume === 0 });
    audio.handleGesture();
  });
  // Hand the arrow keys back to the plane after a drag.
  slider.addEventListener('pointerup', () => slider.blur());
  audio.onStatusChange = renderControls;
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
    window.addEventListener(type, event => {
      if (!isSoundToggleEvent(event)) audio.handleGesture();
    }, { capture: true, passive: true });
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
