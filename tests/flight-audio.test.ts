import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlightAudio, isSoundToggleEvent } from '../src/flight-audio.js';
import {
  computeFlightSound,
  DEFAULT_AUDIO_PREFERENCES,
  MAX_MASTER_GAIN,
  parseAudioPreferences,
  volumeToGain,
} from '../src/flight-audio-model.js';

function fakeParam() {
  return {
    value: 0,
    setTargetAtTime: vi.fn(),
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
}

function fakeNode() {
  return {
    gain: fakeParam(),
    frequency: fakeParam(),
    Q: fakeParam(),
    detune: fakeParam(),
    threshold: fakeParam(),
    knee: fakeParam(),
    setPeriodicWave: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

function fakeContext() {
  let onStateChange = () => {};
  const setState = (state: string) => {
    context.state = state;
    onStateChange();
  };
  const context = {
    state: 'suspended',
    addEventListener: vi.fn((_type: string, listener: () => void) => { onStateChange = listener; }),
    setState,
    currentTime: 0,
    sampleRate: 100,
    destination: {},
    createGain: vi.fn(fakeNode),
    createOscillator: vi.fn(fakeNode),
    createBiquadFilter: vi.fn(fakeNode),
    createDynamicsCompressor: vi.fn(fakeNode),
    createWaveShaper: vi.fn(fakeNode),
    createPeriodicWave: vi.fn(() => ({})),
    createBufferSource: vi.fn(fakeNode),
    createBuffer: vi.fn((_channels: number, length: number) => ({
      getChannelData: () => new Float32Array(length),
    })),
    resume: vi.fn(async () => { setState('running'); }),
    suspend: vi.fn(async () => { setState('suspended'); }),
  };
  return context;
}

function setup(stored: string | null = null) {
  const context = fakeContext();
  const createContext = vi.fn(() => context as unknown as AudioContext);
  const storage = { getItem: vi.fn(() => stored), setItem: vi.fn() };
  const page = { hidden: false };
  const audio = new FlightAudio({ createContext, storage, isHidden: () => page.hidden });
  return { audio, context, createContext, storage, page };
}

describe('flight sound mapping', () => {
  it('raises engine pitch, brightness, and loudness with throttle', () => {
    const idle = computeFlightSound(15, 0);
    const full = computeFlightSound(150, 0);
    expect(full.engineFrequency).toBeGreaterThan(idle.engineFrequency);
    expect(full.engineCutoff).toBeGreaterThan(idle.engineCutoff);
    expect(full.engineGain).toBeGreaterThan(idle.engineGain);
  });

  it('responds to the throttle command before the speed changes', () => {
    const steady = computeFlightSound(80, 0).engineFrequency;
    expect(computeFlightSound(80, 1).engineFrequency).toBeGreaterThan(steady);
    expect(computeFlightSound(80, -1).engineFrequency).toBeLessThan(steady);
  });

  it('makes wind follow airspeed only, with the square of speed', () => {
    expect(computeFlightSound(0, 0).windGain).toBe(0);
    expect(computeFlightSound(150, 0).windGain)
      .toBeCloseTo(computeFlightSound(75, 0).windGain * 4);
    expect(computeFlightSound(75, 1).windGain).toBe(computeFlightSound(75, 0).windGain);
  });

  it('leaves the engine bright enough for a phone speaker at any throttle', () => {
    // Phone speakers play almost nothing below about 400 Hz.
    for (const speed of [0, 15, 80, 150]) {
      expect(computeFlightSound(speed, 0).engineCutoff).toBeGreaterThan(1_000);
    }
  });

  it('stays finite and bounded outside the flight envelope', () => {
    for (const speed of [-10, 10_000, Number.NaN]) {
      for (const level of Object.values(computeFlightSound(speed, 1))) {
        expect(Number.isFinite(level)).toBe(true);
      }
    }
    expect(computeFlightSound(10_000, 1)).toEqual(computeFlightSound(150, 1));
  });
});

describe('audio preferences', () => {
  it('uses defaults for missing or corrupt storage', () => {
    for (const stored of [null, '', '{', 'null', '[]', '{"volume":"loud","muted":1}']) {
      expect(parseAudioPreferences(stored)).toEqual(DEFAULT_AUDIO_PREFERENCES);
    }
  });

  it('restores and clamps stored values', () => {
    expect(parseAudioPreferences('{"volume":0.25,"muted":true}'))
      .toEqual({ volume: 0.25, muted: true });
    expect(parseAudioPreferences('{"volume":7}').volume).toBe(1);
  });

  it('is silent when muted regardless of volume', () => {
    expect(volumeToGain({ volume: 1, muted: true })).toBe(0);
    expect(volumeToGain({ volume: 1, muted: false })).toBe(MAX_MASTER_GAIN);
    expect(volumeToGain({ volume: 0.5, muted: false })).toBeCloseTo(MAX_MASTER_GAIN / 4);
  });
});

describe('flight audio lifecycle', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('creates no audio context until a gesture', () => {
    const { audio, context, createContext } = setup();
    audio.update(80, 0, 0);
    audio.crash();
    audio.handleVisibilityChange();
    expect(createContext).not.toHaveBeenCalled();

    audio.handleGesture();
    audio.handleGesture();
    expect(createContext).toHaveBeenCalledOnce();
    expect(context.resume).toHaveBeenCalled();
  });

  it('suspends while the tab is hidden and resumes when it returns', () => {
    const { audio, context, page } = setup();
    audio.handleGesture();
    page.hidden = true;
    audio.handleVisibilityChange();
    expect(context.state).toBe('suspended');
    page.hidden = false;
    audio.handleVisibilityChange();
    expect(context.state).toBe('running');
  });

  it('fades out, suspends, and stays silent while muted', () => {
    const { audio, context, page } = setup();
    audio.handleGesture();
    audio.setPreferences({ muted: true });
    expect(context.state).toBe('running');
    vi.runAllTimers();
    expect(context.state).toBe('suspended');

    audio.handleGesture();
    page.hidden = true;
    audio.handleVisibilityChange();
    page.hidden = false;
    audio.handleVisibilityChange();
    expect(context.state).toBe('suspended');

    audio.setPreferences({ muted: false });
    expect(context.state).toBe('running');
  });

  it('keeps playing when unmuted before the mute fade finishes', () => {
    const { audio, context } = setup();
    audio.handleGesture();
    audio.setPreferences({ muted: true });
    audio.setPreferences({ muted: false });
    vi.runAllTimers();
    expect(context.state).toBe('running');
  });

  it('does not create audio when it was left muted last visit', () => {
    const { audio, createContext } = setup('{"volume":0.3,"muted":true}');
    audio.handleGesture();
    expect(createContext).not.toHaveBeenCalled();
    expect(audio.getPreferences()).toEqual({ volume: 0.3, muted: true });
  });

  it('remembers volume and mute', () => {
    const { audio, storage } = setup();
    audio.setPreferences({ volume: 0.8 });
    audio.setPreferences({ muted: true });
    expect(storage.setItem).toHaveBeenLastCalledWith(
      'overture-flight:audio-v2',
      '{"volume":0.8,"muted":true}'
    );
  });

  it('survives browsers without usable audio or storage', () => {
    const createContext = vi.fn(() => { throw new Error('no audio device'); });
    const blocked = () => { throw new Error('blocked'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const audio = new FlightAudio({
      createContext,
      storage: { getItem: blocked, setItem: blocked },
      isHidden: () => false,
    });
    audio.handleGesture();
    audio.handleGesture();
    audio.setPreferences({ volume: 0.1 });
    audio.crash();
    expect(createContext).toHaveBeenCalledOnce();
    expect(audio.getPreferences().volume).toBe(0.1);
    expect(audio.getStatus()).toBe('unavailable');
    warn.mockRestore();
  });

  it('does not pile up automation while the plane flies steadily', () => {
    const { audio, context } = setup();
    audio.handleGesture();
    const rampCount = () => [
      ...context.createGain.mock.results.map(result => result.value.gain),
      ...context.createOscillator.mock.results.map(result => result.value.frequency),
      ...context.createBiquadFilter.mock.results.map(result => result.value.frequency),
    ].reduce((count, param) => count + param.setTargetAtTime.mock.calls.length, 0);
    audio.update(80, 0, 0);
    const settled = rampCount();
    expect(settled).toBeGreaterThan(0);
    audio.update(80, 0, 1_000);
    expect(rampCount()).toBe(settled);
    audio.update(90, 0, 2_000);
    expect(rampCount()).toBeGreaterThan(settled);
  });
});

describe('sound button', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does not claim to be playing before a gesture', () => {
    expect(setup().audio.getStatus()).toBe('blocked');
    expect(setup('{"volume":0.3,"muted":true}').audio.getStatus()).toBe('muted');
  });

  it('starts sound, rather than muting, when the browser held it back', () => {
    const { audio, context } = setup();
    // iOS Safari: releasing a long joystick hold is not a user activation.
    context.resume.mockImplementationOnce(() => {
      context.setState('interrupted');
      return new Promise<void>(() => {});
    });
    audio.handleGesture();
    expect(audio.getStatus()).toBe('blocked');

    audio.toggle();
    vi.runAllTimers();
    expect(audio.getStatus()).toBe('playing');
    expect(audio.getPreferences().muted).toBe(false);
  });

  it('starts sound when it is the first thing tapped', () => {
    const { audio } = setup();
    audio.toggle();
    vi.runAllTimers();
    expect(audio.getStatus()).toBe('playing');
  });

  it('mutes when playing and unmutes at an audible volume', () => {
    const { audio } = setup();
    audio.handleGesture();
    audio.setPreferences({ volume: 0 });
    audio.toggle();
    expect(audio.getStatus()).toBe('muted');
    audio.toggle();
    expect(audio.getStatus()).toBe('playing');
    expect(audio.getPreferences()).toEqual(DEFAULT_AUDIO_PREFERENCES);
  });

  it('reports interruptions and recoveries', () => {
    const { audio, context } = setup();
    const statuses: string[] = [];
    audio.onStatusChange = () => statuses.push(audio.getStatus());
    audio.handleGesture();
    context.setState('interrupted');
    context.setState('running');
    expect(statuses).toEqual(['playing', 'blocked', 'playing']);
  });

  it('leaves its own taps and the M key to the toggle', () => {
    const inside = { closest: () => ({}) } as unknown as EventTarget;
    const outside = { closest: () => null } as unknown as EventTarget;
    expect(isSoundToggleEvent({ type: 'pointerup', target: inside })).toBe(true);
    expect(isSoundToggleEvent({ type: 'pointerup', target: outside })).toBe(false);
    expect(isSoundToggleEvent({ type: 'click', target: null })).toBe(false);
    expect(isSoundToggleEvent({ type: 'keydown', code: 'KeyM', target: outside })).toBe(true);
    expect(isSoundToggleEvent({ type: 'keydown', code: 'KeyW', target: outside })).toBe(false);
  });
});
